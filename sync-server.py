#!/usr/bin/env python3
"""Fallback LAN sync server for RecallDeck (shares state.json with RecallDeck.app)."""

import http.server
import json
import os
import socket
import sys
from pathlib import Path

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8792
ROOT = Path(__file__).resolve().parent
WEB_DIR = ROOT / "web"
STATE_FILE = Path.home() / "Library" / "Application Support" / "RecallDeck" / "state.json"


def merge_progress(deck, prog_a, prog_b):
    if not prog_a and not prog_b:
        return None
    if not prog_a:
        return prog_b
    if not prog_b:
        return prog_a

    reset_a = prog_a.get("resetAt") or 0
    reset_b = prog_b.get("resetAt") or 0
    studied_a = prog_a.get("lastStudiedAt") or 0
    studied_b = prog_b.get("lastStudiedAt") or 0

    if reset_a > studied_b and reset_a >= reset_b:
        return prog_a
    if reset_b > studied_a and reset_b > reset_a:
        return prog_b

    m_a = set(prog_a.get("masteredIds") or [])
    m_b = set(prog_b.get("masteredIds") or [])
    rev_a = prog_a.get("lastReviewedAt") or {}
    rev_b = prog_b.get("lastReviewedAt") or {}
    miss_a = prog_a.get("missedCounts") or {}
    miss_b = prog_b.get("missedCounts") or {}
    pass_a = prog_a.get("passCounts") or {}
    pass_b = prog_b.get("passCounts") or {}

    merged_mastered = []
    merged_rev = {}
    merged_miss = {}
    merged_pass = {}

    for c in deck.get("cards", []):
        cid = c["id"]
        k = str(cid)
        t_a = rev_a.get(k) or rev_a.get(cid) or 0
        t_b = rev_b.get(k) or rev_b.get(cid) or 0

        if t_a > t_b:
            is_m = cid in m_a
        elif t_b > t_a:
            is_m = cid in m_b
        else:
            is_m = (cid in m_a) or (cid in m_b)

        if is_m:
            merged_mastered.append(cid)
        max_t = max(t_a, t_b)
        if max_t > 0:
            merged_rev[k] = max_t
        max_m = max(miss_a.get(k, miss_a.get(cid, 0)), miss_b.get(k, miss_b.get(cid, 0)))
        if max_m > 0:
            merged_miss[k] = max_m
        max_p = max(pass_a.get(k, pass_a.get(cid, 0)), pass_b.get(k, pass_b.get(cid, 0)))
        if max_p > 0:
            merged_pass[k] = max_p

    newer = prog_b if studied_b > studied_a else prog_a
    valid_ids = {c["id"] for c in deck.get("cards", [])}
    m_set = set(merged_mastered)
    queue = [i for i in (newer.get("quizQueue") or []) if i in valid_ids]
    if not newer.get("isRetestSession"):
        queue = [i for i in queue if i not in m_set]

    return {
        "masteredIds": merged_mastered,
        "missedCounts": merged_miss,
        "passCounts": merged_pass,
        "lastReviewedAt": merged_rev,
        "currentSetId": newer.get("currentSetId") or 1,
        "phase": newer.get("phase") or "learn",
        "quizQueue": queue,
        "quizSessionTotal": newer.get("quizSessionTotal") or 0,
        "quizSessionPassed": newer.get("quizSessionPassed") or 0,
        "isRetestSession": bool(newer.get("isRetestSession")),
        "hideAllDefs": bool(newer.get("hideAllDefs")),
        "lastStudiedAt": max(studied_a, studied_b) or None,
        "resetAt": max(reset_a, reset_b) or None,
    }


def merge_app_data(local_data, remote_data):
    if not remote_data or not isinstance(remote_data.get("decks"), list):
        return local_data
    if not local_data or not isinstance(local_data.get("decks"), list):
        return remote_data

    deleted = {}
    del_a = local_data.get("deletedDeckIds") or {}
    del_b = remote_data.get("deletedDeckIds") or {}
    for k in set(del_a.keys()) | set(del_b.keys()):
        deleted[k] = max(del_a.get(k) or 0, del_b.get(k) or 0)

    deck_map = {}
    for d in local_data["decks"]:
        deck_map[d["id"]] = d
    for d in remote_data["decks"]:
        ex = deck_map.get(d["id"])
        if not ex:
            deck_map[d["id"]] = d
        else:
            t_ex = max(ex.get("updatedAt") or 0, ex.get("createdAt") or 0)
            t_in = max(d.get("updatedAt") or 0, d.get("createdAt") or 0)
            if t_in > t_ex:
                deck_map[d["id"]] = d

    merged_decks = []
    for d in deck_map.values():
        del_t = deleted.get(d["id"]) or 0
        deck_t = max(d.get("updatedAt") or 0, d.get("createdAt") or 0)
        if del_t > deck_t:
            continue
        merged_decks.append(d)

    if not merged_decks and local_data["decks"]:
        merged_decks.append(local_data["decks"][0])

    merged_prog = {}
    p_a = local_data.get("progressByDeck") or {}
    p_b = remote_data.get("progressByDeck") or {}
    for d in merged_decks:
        mp = merge_progress(d, p_a.get(d["id"]), p_b.get(d["id"]))
        if mp:
            merged_prog[d["id"]] = mp

    remote_newer = (remote_data.get("savedAt") or 0) > (local_data.get("savedAt") or 0)
    pref_active = remote_data.get("activeDeckId") if remote_newer else local_data.get("activeDeckId")
    if not any(d["id"] == pref_active for d in merged_decks):
        pref_active = merged_decks[0]["id"] if merged_decks else None

    import time
    return {
        "version": 2,
        "theme": (remote_data.get("theme") if remote_newer else local_data.get("theme")) or "light",
        "activeDeckId": pref_active,
        "decks": merged_decks,
        "progressByDeck": merged_prog,
        "deletedDeckIds": deleted,
        "lanServerUrl": local_data.get("lanServerUrl") or remote_data.get("lanServerUrl") or "",
        "savedAt": int(time.time() * 1000),
    }


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(WEB_DIR), **kwargs)

    def end_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(204)
        self.end_headers()

    def do_GET(self):
        if self.path.split("?")[0] == "/api/ping":
            payload = json.dumps({"ok": True, "app": "RecallDeck-Py", "port": PORT}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            return
        super().do_GET()

    def do_POST(self):
        if self.path.split("?")[0] != "/api/sync":
            self.send_error(404)
            return
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length)
        incoming = json.loads(body.decode("utf-8"))
        remote_data = incoming.get("appData") if isinstance(incoming, dict) and "appData" in incoming else incoming

        local_data = None
        if STATE_FILE.exists():
            try:
                local_data = json.loads(STATE_FILE.read_text("utf-8"))
            except Exception:
                local_data = None

        merged = merge_app_data(local_data, remote_data)
        STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = STATE_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(merged, ensure_ascii=False), "utf-8")
        os.replace(tmp, STATE_FILE)

        resp = json.dumps({"ok": True, "merged": merged}, ensure_ascii=False).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(resp)))
        self.end_headers()
        self.wfile.write(resp)


if __name__ == "__main__":
    httpd = http.server.ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    httpd.serve_forever()
