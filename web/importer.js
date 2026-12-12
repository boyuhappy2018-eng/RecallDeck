// Smart multi-format importer, .docx extractor, auto scoring-point generator,
// and stratified random set builder for RecallDeck.

(function () {
  function shuffle(arr) {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  // Split text outside parentheses/brackets
  function splitOutsideParens(str, regex) {
    const parts = [];
    let cur = '';
    let depth = 0;
    let i = 0;
    while (i < str.length) {
      const ch = str[i];
      if (ch === '(' || ch === '（' || ch === '[') depth++;
      else if (ch === ')' || ch === '）' || ch === ']') depth = Math.max(0, depth - 1);

      if (depth === 0) {
        const slice = str.slice(i);
        const m = slice.match(regex);
        if (m && m.index === 0) {
          if (cur.trim()) parts.push(cur.trim());
          cur = '';
          i += m[0].length;
          continue;
        }
      }
      cur += ch;
      i++;
    }
    if (cur.trim()) parts.push(cur.trim());
    return parts;
  }

  function cleanPoint(p) {
    return p
      .replace(/^[\s•·\-–—*]+/, '')
      .replace(/\s+/g, ' ')
      .replace(/[,;，；:：]+$/, '')
      .trim();
  }

  // Automatically extract 1-4 meaningful exam scoring points from a raw definition
  function extractScoringPoints(def) {
    const text = String(def || '').trim();
    if (!text) return [];

    // If user wrote bullet lines or explicit semicolons/newlines
    const explicitLines = text
      .split(/\r?\n/)
      .map(s => cleanPoint(s))
      .filter(Boolean);
    if (explicitLines.length >= 2 && explicitLines.length <= 5) {
      return explicitLines;
    }

    // Step 1: Protect common abbreviations so period-splitting doesn't break them
    const protectedText = text
      .replace(/\b(e\.g\.|i\.e\.|etc\.|vs\.|Dr\.|Mr\.|Mrs\.|U\.S\.|U\.K\.)/gi, m => m.replace(/\./g, '__DOT__'));

    // Step 2: Split by sentence boundary (. ! ? 。 ！ ？) or semicolon (; ；)
    let segments = splitOutsideParens(protectedText, /(?:[;；]\s*|[.!?。！？]+(?:\s+|$))/)
      .map(s => cleanPoint(s.replace(/__DOT__/g, '.')))
      .filter(s => s.length >= 4);

    // Step 3: If only 1 long segment, split cleanly by logical clause markers
    if (segments.length === 1 && segments[0].length > 75) {
      const clauseSplit = splitOutsideParens(
        segments[0],
        /(?:,\s+(?=(?:ceteris paribus|so that|in order to|whereas|while|meaning|which|such that|because|over a|over some|during a|if all|and there is|and involves|and their)\b)|(?:\s+(?=in order to\b|so that\b|such that\b|relative to\b))|[，、](?=\s*(?:同时|并且|因此|从而|其中|前提|其他条件)))/i
      )
        .map(cleanPoint)
        .filter(s => s.length >= 6);

      if (clauseSplit.length >= 2) {
        segments = clauseSplit;
      }
    }

    // Step 4: Merge overly short trailing fragments (< 14 chars unless formula/ceteris paribus)
    const merged = [];
    for (const seg of segments) {
      const isKeyShort = /ceteris paribus|=|≠|>|<|PPC|GDP|MSB|MSC/i.test(seg);
      if (merged.length > 0 && seg.length < 16 && !isKeyShort) {
        merged[merged.length - 1] += '; ' + seg;
      } else {
        merged.push(seg);
      }
    }

    // Cap at 4 points so checklists stay crisp and scannable
    if (merged.length > 4) {
      const head = merged.slice(0, 3);
      head.push(merged.slice(3).join('; '));
      return head;
    }

    return merged.length > 0 ? merged : [text];
  }

  // RFC-4180 CSV/TSV parser
  function parseDelimited(text, delimiter) {
    const rows = [];
    let row = [];
    let field = '';
    let inQuotes = false;

    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inQuotes) {
        if (ch === '"') {
          if (text[i + 1] === '"') {
            field += '"';
            i++;
          } else {
            inQuotes = false;
          }
        } else {
          field += ch;
        }
      } else {
        if (ch === '"') {
          inQuotes = true;
        } else if (ch === delimiter) {
          row.push(field.trim());
          field = '';
        } else if (ch === '\r') {
          if (text[i + 1] === '\n') i++;
          row.push(field.trim());
          rows.push(row);
          row = [];
          field = '';
        } else if (ch === '\n') {
          row.push(field.trim());
          rows.push(row);
          row = [];
          field = '';
        } else {
          field += ch;
        }
      }
    }
    if (field.length > 0 || row.length > 0) {
      row.push(field.trim());
      rows.push(row);
    }
    return rows.filter(r => r.some(cell => cell.length > 0));
  }

  function stripLeadingIndex(s) {
    return s.replace(/^\s*(?:\d+[.)、]\s*|[•·\-*]\s*)/, '').trim();
  }

  function stripMarkdownBold(s) {
    return s.replace(/^\*\*(.+?)\*\*$/, '$1').replace(/^__(.+?)__$/, '$1').trim();
  }

  function detectUnitHeading(line) {
    const t = line.trim();
    if (!t || t.length > 60) return null;
    // Matches: "## Unit 1.3", "Unit 1.3: Demand", "Chapter 2", "1.3 Demand", "=== 1.1 ===", "第 2 章"
    const m1 = t.match(/^(?:#{1,4}\s*)?(?:unit|chapter|section|topic|module|part)\s*([0-9]+(?:\.[0-9]+)*|[A-Z])\b/i);
    if (m1) return m1[1];
    const m2 = t.match(/^(?:#{1,4}\s*)?(\d+\.\d+(?:\.\d+)?)\s+[^\t:：\-–—]{2,45}$/);
    if (m2) return m2[1];
    const m3 = t.match(/^(?:#{1,4}\s*)?(第[一二三四五六七八九十0-9]+[章节单元])/);
    if (m3) return m3[1];
    return null;
  }

  function extractInlineUnit(term) {
    const m = term.match(/^\[([^\]]{1,20})\]\s*(.+)$/);
    if (m) return { unit: m[1].trim(), term: m[2].trim() };
    return { unit: '', term };
  }

  function parseExplicitPoints(raw) {
    if (!raw) return null;
    const pts = String(raw)
      .split(/\s*[|｜]\s*|\s*;;\s*/)
      .map(cleanPoint)
      .filter(Boolean);
    return pts.length > 0 ? pts : null;
  }

  function isHeaderRow(term, def) {
    const a = term.toLowerCase();
    const b = def.toLowerCase();
    const termHeaders = ['term', 'word', 'vocab', 'vocabulary', 'concept', 'question', 'front', '词条', '单词', '术语', '概念', '问题'];
    const defHeaders = ['def', 'definition', 'meaning', 'answer', 'back', 'explanation', '定义', '释义', '解释', '答案'];
    return termHeaders.includes(a) && defHeaders.includes(b);
  }

  // Main smart text parser: accepts CSV, TSV, Markdown table, Term:Def lines, or 2-line blocks
  function parseTextToCards(rawText, options = {}) {
    const text = String(rawText || '').replace(/^\uFEFF/, '').trim();
    if (!text) return [];

    // 0. Check if it's JSON array or RecallDeck JSON
    if (text.startsWith('{') || text.startsWith('[')) {
      try {
        const parsed = JSON.parse(text);
        const list = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed.cards)
            ? parsed.cards
            : null;
        if (list && list.length > 0 && (list[0].term || list[0].word || list[0].front)) {
          return list
            .map(item => {
              const term = String(item.term || item.word || item.front || '').trim();
              const def = String(item.def || item.definition || item.back || item.meaning || '').trim();
              if (!term || !def) return null;
              const unit = String(item.unit || item.category || item.tag || '').trim();
              const points = Array.isArray(item.points) && item.points.length
                ? item.points.map(String)
                : extractScoringPoints(def);
              return { term, def, unit, points };
            })
            .filter(Boolean);
        }
      } catch (e) {
        // Fall through to plain text parsers
      }
    }

    const lines = text.split(/\r?\n/);
    const nonEmptyLines = lines.map(l => l.trim()).filter(Boolean);
    if (nonEmptyLines.length === 0) return [];

    // 1. Check Markdown Table (| Term | Definition |)
    const pipeLines = nonEmptyLines.filter(l => l.startsWith('|') && l.endsWith('|'));
    if (pipeLines.length >= 2 && pipeLines.length >= nonEmptyLines.length * 0.6) {
      const cards = [];
      let currentUnit = '';
      for (const line of nonEmptyLines) {
        if (!line.startsWith('|')) {
          const u = detectUnitHeading(line);
          if (u) currentUnit = u;
          continue;
        }
        const cells = line.slice(1, -1).split('|').map(c => c.trim());
        if (cells.every(c => /^:?-{2,}:?$/.test(c))) continue; // separator row
        if (cells.length >= 2) {
          let term = stripMarkdownBold(cells[0]);
          const def = cells[1];
          const unit = (cells[2] || currentUnit || '').trim();
          const pts = parseExplicitPoints(cells[3]);
          if (isHeaderRow(term, def)) continue;
          if (term && def) {
            cards.push({ term, def, unit, points: pts || extractScoringPoints(def) });
          }
        }
      }
      if (cards.length > 0) return cards;
    }

    // 2. Check Tab-Separated (Excel / Sheets / Quizlet / Notion copy-paste)
    const tabLines = nonEmptyLines.filter(l => l.includes('\t'));
    if (tabLines.length >= Math.max(1, nonEmptyLines.length * 0.5)) {
      const rows = parseDelimited(text, '\t');
      const cards = [];
      let currentUnit = '';
      for (const r of rows) {
        if (r.length === 1) {
          const u = detectUnitHeading(r[0]);
          if (u) currentUnit = u;
          continue;
        }
        let term = stripMarkdownBold(stripLeadingIndex(r[0]));
        let def = r[1] || '';
        let unit = (r[2] || '').trim();
        let pts = parseExplicitPoints(r[3]);
        // Support 3-column [Unit, Term, Def] if col 0 looks like short unit code (e.g. "1.3")
        if (r.length >= 3 && /^(?:unit\s*)?\d+(?:\.\d+)*$/i.test(r[0]) && r[2].length > r[1].length) {
          unit = r[0].replace(/^unit\s*/i, '').trim();
          term = stripMarkdownBold(stripLeadingIndex(r[1]));
          def = r[2];
          pts = parseExplicitPoints(r[3]);
        }
        if (isHeaderRow(term, def)) continue;
        const extracted = extractInlineUnit(term);
        term = extracted.term;
        unit = extracted.unit || unit || currentUnit;
        if (term && def) {
          cards.push({ term, def, unit, points: pts || extractScoringPoints(def) });
        }
      }
      if (cards.length > 0) return cards;
    }

    // 3. Check explicit CSV file (or strong CSV pattern)
    if (options.format === 'csv') {
      const rows = parseDelimited(text, ',');
      const cards = [];
      for (const r of rows) {
        if (r.length < 2) continue;
        let term = stripMarkdownBold(stripLeadingIndex(r[0]));
        let def = r[1];
        let unit = (r[2] || '').trim();
        let pts = parseExplicitPoints(r[3]);
        if (r.length >= 3 && /^(?:unit\s*)?\d+(?:\.\d+)*$/i.test(r[0]) && r[2].length > r[1].length) {
          unit = r[0].replace(/^unit\s*/i, '').trim();
          term = stripMarkdownBold(stripLeadingIndex(r[1]));
          def = r[2];
          pts = parseExplicitPoints(r[3]);
        }
        if (isHeaderRow(term, def)) continue;
        const extracted = extractInlineUnit(term);
        term = extracted.term;
        unit = extracted.unit || unit;
        if (term && def) {
          cards.push({ term, def, unit, points: pts || extractScoringPoints(def) });
        }
      }
      if (cards.length > 0) return cards;
    }

    // 4. Line-by-line separator parsing: "Term: Def", "Term：Def", "Term — Def", "Term - Def", "Term = Def"
    const sepRegex = /^(.{1,90}?)(?:\s*[:：]\s+|\s+[—–-]\s+|\s*=\s+)(.+)$/;
    const sepMatches = nonEmptyLines.filter(l => !detectUnitHeading(l) && sepRegex.test(l));

    if (sepMatches.length >= Math.max(1, nonEmptyLines.length * 0.45)) {
      const cards = [];
      let currentUnit = '';
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        const unitHeading = detectUnitHeading(line);
        if (unitHeading && !sepRegex.test(line)) {
          currentUnit = unitHeading;
          continue;
        }
        const m = line.match(sepRegex);
        if (m) {
          let rawTerm = stripMarkdownBold(stripLeadingIndex(m[1]));
          let rawDef = m[2].trim();
          // Optional inline scoring points via " || "
          let explicitPts = null;
          if (rawDef.includes('||')) {
            const [d, p] = rawDef.split('||');
            rawDef = d.trim();
            explicitPts = parseExplicitPoints(p);
          }
          const extracted = extractInlineUnit(rawTerm);
          if (isHeaderRow(extracted.term, rawDef)) continue;
          if (extracted.term && rawDef) {
            cards.push({
              term: extracted.term,
              def: rawDef,
              unit: extracted.unit || currentUnit,
              points: explicitPts || extractScoringPoints(rawDef)
            });
          }
        } else if (cards.length > 0) {
          // Continuation line of previous definition
          cards[cards.length - 1].def += '\n' + line;
          cards[cards.length - 1].points = extractScoringPoints(cards[cards.length - 1].def);
        }
      }
      if (cards.length > 0) return cards;
    }

    // 5. Multi-line block mode: Blank-line separated blocks (Line 1 = Term, Rest = Def)
    const blocks = text.split(/\r?\n\s*\r?\n+/).map(b => b.trim()).filter(Boolean);
    if (blocks.length >= 2) {
      const cards = [];
      let currentUnit = '';
      for (const block of blocks) {
        const bLines = block.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
        if (bLines.length === 1) {
          const u = detectUnitHeading(bLines[0]);
          if (u) {
            currentUnit = u;
            continue;
          }
          const m = bLines[0].match(sepRegex);
          if (m) {
            const extracted = extractInlineUnit(stripMarkdownBold(stripLeadingIndex(m[1])));
            cards.push({
              term: extracted.term,
              def: m[2].trim(),
              unit: extracted.unit || currentUnit,
              points: extractScoringPoints(m[2].trim())
            });
          }
          continue;
        }
        let first = bLines[0];
        const maybeUnit = detectUnitHeading(first);
        if (maybeUnit && bLines.length >= 3) {
          currentUnit = maybeUnit;
          first = bLines[1];
          bLines.splice(0, 1);
        }
        const extracted = extractInlineUnit(stripMarkdownBold(stripLeadingIndex(first)));
        const def = bLines.slice(1).join(' ').trim();
        if (extracted.term && def) {
          cards.push({
            term: extracted.term,
            def,
            unit: extracted.unit || currentUnit,
            points: extractScoringPoints(def)
          });
        }
      }
      if (cards.length > 0) return cards;
    }

    // 6. Alternating lines fallback (Line 1 Term, Line 2 Def, Line 3 Term, Line 4 Def...)
    if (nonEmptyLines.length >= 2) {
      const cards = [];
      let currentUnit = '';
      for (let i = 0; i < nonEmptyLines.length; i++) {
        const u = detectUnitHeading(nonEmptyLines[i]);
        if (u) {
          currentUnit = u;
          continue;
        }
        if (i + 1 < nonEmptyLines.length) {
          const extracted = extractInlineUnit(stripMarkdownBold(stripLeadingIndex(nonEmptyLines[i])));
          const def = nonEmptyLines[i + 1];
          if (extracted.term && def) {
            cards.push({
              term: extracted.term,
              def,
              unit: extracted.unit || currentUnit,
              points: extractScoringPoints(def)
            });
          }
          i++;
        }
      }
      if (cards.length > 0) return cards;
    }

    return [];
  }

  // Zero-dependency .docx extractor using native DecompressionStream('deflate-raw')
  async function extractTextFromDocx(arrayBuffer) {
    const bytes = new Uint8Array(arrayBuffer);
    const view = new DataView(arrayBuffer);

    // Find End of Central Directory (EOCD) signature 0x06054b50
    let eocdOffset = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65558); i--) {
      if (view.getUint32(i, true) === 0x06054b50) {
        eocdOffset = i;
        break;
      }
    }
    if (eocdOffset < 0) throw new Error('无效的 .docx 文件（非 ZIP 格式）');

    const cdOffset = view.getUint32(eocdOffset + 16, true);
    const cdEntries = view.getUint16(eocdOffset + 10, true);

    let offset = cdOffset;
    let docXmlBytes = null;
    const decoder = new TextDecoder('utf-8');

    for (let e = 0; e < cdEntries; e++) {
      if (view.getUint32(offset, true) !== 0x02014b50) break;
      const method = view.getUint16(offset + 10, true);
      const compSize = view.getUint32(offset + 20, true);
      const nameLen = view.getUint16(offset + 28, true);
      const extraLen = view.getUint16(offset + 30, true);
      const commentLen = view.getUint16(offset + 32, true);
      const localHeaderOffset = view.getUint32(offset + 42, true);

      const fileName = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLen));
      offset += 46 + nameLen + extraLen + commentLen;

      if (fileName === 'word/document.xml') {
        const lhNameLen = view.getUint16(localHeaderOffset + 26, true);
        const lhExtraLen = view.getUint16(localHeaderOffset + 28, true);
        const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
        const compressed = bytes.subarray(dataStart, dataStart + compSize);

        if (method === 0) {
          docXmlBytes = compressed;
        } else if (method === 8) {
          if (typeof DecompressionStream === 'undefined') {
            throw new Error('当前浏览器不支持直接解压 .docx，请将文档内容复制粘贴到文本框导入');
          }
          const ds = new DecompressionStream('deflate-raw');
          const stream = new Blob([compressed]).stream().pipeThrough(ds);
          const buf = await new Response(stream).arrayBuffer();
          docXmlBytes = new Uint8Array(buf);
        }
        break;
      }
    }

    if (!docXmlBytes) throw new Error('在 .docx 中未找到正文内容 (word/document.xml)');
    const xmlStr = decoder.decode(docXmlBytes);
    const xmlDoc = new DOMParser().parseFromString(xmlStr, 'application/xml');

    const outLines = [];
    const body = xmlDoc.getElementsByTagName('w:body')[0];
    if (!body) throw new Error('无法解析 .docx 正文结构');

    function getNodeText(el) {
      const tNodes = el.getElementsByTagName('w:t');
      let s = '';
      for (let i = 0; i < tNodes.length; i++) {
        s += tNodes[i].textContent || '';
      }
      return s.trim();
    }

    for (let i = 0; i < body.childNodes.length; i++) {
      const node = body.childNodes[i];
      if (node.nodeName === 'w:p') {
        const txt = getNodeText(node);
        if (txt) outLines.push(txt);
      } else if (node.nodeName === 'w:tbl') {
        const rows = node.getElementsByTagName('w:tr');
        for (let r = 0; r < rows.length; r++) {
          const cells = rows[r].getElementsByTagName('w:tc');
          const cellTexts = [];
          for (let c = 0; c < cells.length; c++) {
            const pNodes = cells[c].getElementsByTagName('w:p');
            const pTexts = [];
            for (let p = 0; p < pNodes.length; p++) {
              const pt = getNodeText(pNodes[p]);
              if (pt) pTexts.push(pt);
            }
            cellTexts.push(pTexts.join(' ').trim());
          }
          const cleaned = cellTexts.filter(Boolean);
          if (cleaned.length >= 2) {
            outLines.push(cleaned.join('\t'));
          } else if (cleaned.length === 1) {
            outLines.push(cleaned[0]);
          }
        }
      }
    }

    return outLines.join('\n');
  }

  // Stratified random shuffling into balanced sets!
  // Preserves card IDs if cards already have them, or assigns 1..N.
  function buildStratifiedSets(cards, cardsPerSet = 8) {
    const cleanTarget = Math.max(1, Math.min(50, Number(cardsPerSet) || 8));
    const total = cards.length;
    if (total === 0) return [];

    // Compute balanced number of sets (avoid awkward 1-2 card leftover sets when total > cleanTarget)
    let numSets = Math.max(1, Math.round(total / cleanTarget));
    if (total > cleanTarget && total / numSets > cleanTarget + 3) {
      numSets = Math.ceil(total / cleanTarget);
    }

    // Group by unit
    const unitGroups = new Map();
    for (const c of cards) {
      const key = (c.unit || '').trim() || '__NONE__';
      if (!unitGroups.has(key)) unitGroups.set(key, []);
      unitGroups.get(key).push({ ...c });
    }

    // Shuffle within each unit group, sort units by name (natural order) for consistent round-robin spread
    const sortedKeys = Array.from(unitGroups.keys()).sort((a, b) =>
      a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
    );

    const interleaved = [];
    for (const k of sortedKeys) {
      const shuffledBucket = shuffle(unitGroups.get(k));
      interleaved.push(...shuffledBucket);
    }

    // Distribute round-robin across sets so every set gets an even mix of all units AND equal size!
    const buckets = Array.from({ length: numSets }, () => []);
    interleaved.forEach((card, idx) => {
      buckets[idx % numSets].push(card);
    });

    // Shuffle card order inside each set and assign setId + stable numeric id if missing
    const result = [];
    let nextId = 1;
    const usedIds = new Set(cards.map(c => c.id).filter(x => x != null));

    buckets.forEach((bucket, setIdx) => {
      const setId = setIdx + 1;
      const shuffledSet = shuffle(bucket);
      for (const c of shuffledSet) {
        let id = c.id;
        if (id == null) {
          while (usedIds.has(nextId)) nextId++;
          id = nextId++;
          usedIds.add(id);
        }
        result.push({
          id,
          setId,
          unit: (c.unit || '').trim(),
          term: c.term.trim(),
          def: c.def.trim(),
          points: Array.isArray(c.points) && c.points.length > 0
            ? c.points.map(p => String(p).trim()).filter(Boolean)
            : extractScoringPoints(c.def)
        });
      }
    });

    return result;
  }

  // Dynamically compute set metadata & unit breakdown subtitle from actual cards
  function computeSetsMeta(cards) {
    const map = new Map();
    for (const c of cards) {
      const sid = c.setId || 1;
      if (!map.has(sid)) map.set(sid, []);
      map.get(sid).push(c);
    }
    const setIds = Array.from(map.keys()).sort((a, b) => a - b);
    return setIds.map(sid => {
      const list = map.get(sid);
      const unitCounts = new Map();
      let hasAnyUnit = false;
      for (const c of list) {
        const u = (c.unit || '').trim();
        if (u) {
          hasAnyUnit = true;
          unitCounts.set(u, (unitCounts.get(u) || 0) + 1);
        }
      }
      let subtitle = `随机均分 · 共 ${list.length} 词`;
      if (hasAnyUnit) {
        const parts = Array.from(unitCounts.entries())
          .sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }))
          .map(([u, cnt]) => `${u}(${cnt})`);
        subtitle = `章节均分：${parts.join(' · ')}`;
      }
      return {
        id: sid,
        title: `Set ${sid}`,
        subtitle,
        count: list.length
      };
    });
  }

  window.RecallImporter = {
    shuffle,
    extractScoringPoints,
    parseTextToCards,
    extractTextFromDocx,
    buildStratifiedSets,
    computeSetsMeta
  };
})();
