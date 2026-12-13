// RecallDeck — Core App Controller (Clean Minimalist Light-First Edition)

(function () {
  const APP_VERSION = '1.2.1';
  const GITHUB_REPO = 'boyuhappy2018-eng/RecallDeck';
  const PAGES_VERSION_URL = `https://${GITHUB_REPO.split('/')[0]}.github.io/${GITHUB_REPO.split('/')[1]}/version.json`;
  const { shuffle, extractScoringPoints, parseTextToCards, extractTextFromDocx, buildStratifiedSets, computeSetsMeta } = window.RecallImporter;

  const SPEAKER_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>';
  const MOON_SVG = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
  const SUN_SVG = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>';

  let appData = {
    version: 2,
    theme: 'light',
    activeDeckId: null,
    decks: [],
    progressByDeck: {},
    deletedDeckIds: {},
    lanServerUrl: ''
  };

  const ui = {
    view: 'active',
    isFlipped: false,
    checkedPoints: new Set(),
    recallText: '',
    revealedIds: new Set(),
    filterUnit: 'all',
    searchQuery: '',
    parsedImportCards: []
  };

  function escHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2000);
  }

  function applyTheme() {
    const resolved = appData.theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', resolved);
    const btn = document.getElementById('btn-toggle-theme');
    if (btn) btn.innerHTML = resolved === 'dark' ? SUN_SVG : MOON_SVG;
  }

  function speakText(text) {
    if (!('speechSynthesis' in window)) {
      showToast('当前环境不支持语音朗读');
      return;
    }
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      const hasCJK = /[\u4e00-\u9fff]/.test(text);
      utter.lang = hasCJK ? 'zh-CN' : 'en-US';
      utter.rate = 0.96;
      window.speechSynthesis.speak(utter);
    } catch (e) {
      showToast('朗读启动失败');
    }
  }

  function getActiveDeck() {
    let deck = appData.decks.find(d => d.id === appData.activeDeckId);
    if (!deck && appData.decks.length > 0) {
      deck = appData.decks[0];
      appData.activeDeckId = deck.id;
    }
    return deck;
  }

  function ensureDeckProgress(deck) {
    if (!deck) return null;
    if (!appData.progressByDeck[deck.id]) {
      appData.progressByDeck[deck.id] = {
        masteredIds: [],
        missedCounts: {},
        passCounts: {},
        lastReviewedAt: {},
        currentSetId: 1,
        phase: 'learn',
        quizQueue: [],
        quizSessionTotal: 0,
        quizSessionPassed: 0,
        isRetestSession: false,
        hideAllDefs: false,
        lastStudiedAt: null
      };
    }
    const p = appData.progressByDeck[deck.id];
    const validIds = new Set(deck.cards.map(c => c.id));
    p.masteredIds = (p.masteredIds || []).filter(id => validIds.has(id));
    p.quizQueue = (p.quizQueue || []).filter(id => validIds.has(id));
    if (!p.missedCounts) p.missedCounts = {};
    if (!p.passCounts) p.passCounts = {};
    if (!p.lastReviewedAt) p.lastReviewedAt = {};

    const sets = computeSetsMeta(deck.cards);
    if (sets.length > 0 && !sets.some(s => s.id === p.currentSetId)) {
      p.currentSetId = sets[0].id;
    }
    return p;
  }

  function getMasteredSet(prog) {
    return new Set(prog.masteredIds || []);
  }

  function getSetCards(deck, sid) {
    return deck.cards.filter(c => (c.setId || 1) === sid);
  }

  let lanSyncTimer = null;
  let lanSyncBusy = false;

  function getClientLanUrl() {
    if (window.RecallStorage.hasNativeBridge()) return '';
    return appData.lanServerUrl || window.RecallSync.getDefaultLanOrigin();
  }

  async function runClientLanSync(isManual = false) {
    if (window.RecallStorage.hasNativeBridge() || lanSyncBusy) return;
    const url = getClientLanUrl();
    if (!url) {
      if (isManual) showToast('请先填写 Mac 上显示的局域网地址');
      return;
    }
    lanSyncBusy = true;
    const statusEl = document.getElementById('lan-client-status');
    if (statusEl) {
      statusEl.textContent = '同步中...';
      statusEl.className = 'pill pill-primary';
    }
    try {
      const merged = await window.RecallSync.syncWithMac(url, appData);
      appData = merged;
      appData.lanServerUrl = url;
      window.RecallStorage.saveAll(appData);
      applyTheme();
      updateStorageBadge();
      renderAll();
      if (statusEl) {
        statusEl.textContent = '已与电脑同步 ✓';
        statusEl.className = 'pill pill-success';
      }
      if (isManual) showToast('已与电脑双向同步记忆 ✓');
    } catch (err) {
      if (statusEl) {
        statusEl.textContent = '未连接电脑';
        statusEl.className = 'pill pill-slate';
      }
      if (isManual) showToast(err.message || '同步失败');
    } finally {
      lanSyncBusy = false;
    }
  }

  function scheduleClientLanSync() {
    if (window.RecallStorage.hasNativeBridge()) return;
    const url = getClientLanUrl();
    if (!url) return;
    if (lanSyncTimer) clearTimeout(lanSyncTimer);
    lanSyncTimer = setTimeout(() => runClientLanSync(false), 900);
  }

  // Native Mac bridge hook: called by Swift HTTP server when iPhone hits POST /api/sync
  window.__handleIncomingLanSync = function (jsonStr) {
    try {
      const parsed = JSON.parse(jsonStr);
      const remoteData = parsed && parsed.appData ? parsed.appData : parsed;
      const merged = window.RecallSync.mergeAppData(appData, remoteData);
      appData = merged;
      window.RecallStorage.saveAll(appData);
      applyTheme();
      updateStorageBadge();
      renderAll();
      showToast('已接收手机端记忆并合并同步 ✓');
      return JSON.stringify({ ok: true, merged: appData });
    } catch (e) {
      return JSON.stringify({ ok: false, error: e.message || 'Merge failed' });
    }
  };

  function persist(silent = false, skipLan = false) {
    const res = window.RecallStorage.saveAll(appData);
    updateStorageBadge();
    if (!res.ok && !silent) {
      showToast('写入存储受限，建议导出备份');
    }
    if (!skipLan) {
      scheduleClientLanSync();
    }
  }

  function updateStorageBadge() {
    const st = window.RecallStorage.getStatus();
    const badge = document.getElementById('storage-badge');
    const warn = document.getElementById('storage-warning');
    const detail = document.getElementById('storage-warning-detail');

    if (st.backend === 'native') {
      badge.textContent = '本地永久记忆';
      badge.className = 'storage-pill ok';
      warn.classList.add('hidden');
    } else if (st.isSafe) {
      badge.textContent = st.isStandalone ? 'App 离线记忆' : '已自动记忆';
      badge.className = 'storage-pill ok';
      warn.classList.add('hidden');
    } else {
      badge.textContent = '临时预览模式';
      badge.className = 'storage-pill warn';
      warn.classList.remove('hidden');
      if (st.isFile) {
        detail.textContent = '你正在以本地 file:// 方式直接打开 HTML，Safari 会限制记忆保存。请改用桌面版 RecallDeck.app，或通过网址在 Safari 中「添加到主屏幕」以永久保留所有背词进度。';
      } else {
        detail.textContent = '当前环境禁止了本地数据库写入，退出后进度可能会丢失。建议用 Safari 独立窗口或 RecallDeck.app 打开，并随时点击「备份/同步」。';
      }
    }
  }

  function renderRecallComparison(draft, def) {
    const defTokens = new Set(
      String(def || '')
        .toLowerCase()
        .replace(/[^a-z0-9\u4e00-\u9fff\s]/g, ' ')
        .split(/\s+/)
        .filter(w => w.length >= 3)
    );
    const words = draft.split(/(\s+)/);
    let hits = 0;
    const html = words.map(tok => {
      const clean = tok.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]/g, '');
      if (clean.length >= 3 && defTokens.has(clean)) {
        hits++;
        return `<span class="kw-hit">${escHtml(tok)}</span>`;
      }
      return escHtml(tok);
    }).join('');
    return { html, hits };
  }

  function scrollTopSmooth() {
    if (window.scrollY > 90) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  function openSetForLearn(sid) {
    const deck = getActiveDeck();
    const prog = ensureDeckProgress(deck);
    ui.view = 'active';
    prog.currentSetId = sid;
    prog.phase = 'learn';
    ui.revealedIds = new Set();
    ui.isFlipped = false;
    persist();
    renderAll();
    scrollTopSmooth();
  }

  function startSetQuiz(sid, forceRestart = false, includeMastered = false) {
    const deck = getActiveDeck();
    const prog = ensureDeckProgress(deck);
    const sc = getSetCards(deck, sid);
    const mSet = getMasteredSet(prog);

    ui.view = 'active';
    const switchingSet = prog.currentSetId !== sid;
    prog.currentSetId = sid;
    prog.phase = 'quiz';

    const hasValidQueue = !switchingSet && !forceRestart && prog.quizQueue && prog.quizQueue.length > 0;
    if (!hasValidQueue) {
      const unmastered = sc.filter(c => !mSet.has(c.id)).map(c => c.id);
      const shouldRetestAll = includeMastered || unmastered.length === 0;
      const ids = shouldRetestAll ? sc.map(c => c.id) : unmastered;
      prog.quizQueue = shuffle(ids);
      prog.isRetestSession = shouldRetestAll && unmastered.length === 0;
      prog.quizSessionTotal = prog.quizQueue.length;
      prog.quizSessionPassed = 0;
    }

    ui.isFlipped = false;
    ui.checkedPoints = new Set();
    ui.recallText = '';
    persist();
    renderAll();
    scrollTopSmooth();
  }

  function renderHeader() {
    const deck = getActiveDeck();
    const prog = ensureDeckProgress(deck);
    const sets = computeSetsMeta(deck.cards);
    const total = deck.cards.length;
    const done = prog.masteredIds.length;
    const pct = total ? Math.round((done / total) * 100) : 0;

    document.getElementById('brand-count').textContent = total;
    document.getElementById('deck-title').textContent = deck.name;
    document.getElementById('deck-sub').textContent = `${sets.length} 组均分 · 先背一遍再翻卡测验`;

    document.getElementById('global-bar').style.width = pct + '%';
    document.getElementById('global-text').textContent = `${done} / ${total} (${pct}%)`;

    ['active', 'sets', 'all'].forEach(v => {
      const isAct = ui.view === v;
      document.getElementById('tab-' + v).classList.toggle('active', isAct);
      document.getElementById('mtab-' + v).classList.toggle('active', isAct);
      document.getElementById('view-' + v).classList.toggle('hidden', !isAct);
    });
  }

  function renderSetControls() {
    const deck = getActiveDeck();
    const prog = ensureDeckProgress(deck);
    const sets = computeSetsMeta(deck.cards);
    const mSet = getMasteredSet(prog);
    const curSet = sets.find(x => x.id === prog.currentSetId) || sets[0];

    if (!curSet) {
      document.getElementById('set-pill').textContent = '空词库';
      document.getElementById('set-title').textContent = '暂无词条';
      document.getElementById('set-sub').textContent = '点击右上角「+ 导入词库」添加词条';
      document.getElementById('set-select').innerHTML = '';
      return;
    }

    document.getElementById('set-pill').textContent = `Set ${curSet.id} / ${sets.length}`;
    document.getElementById('set-title').textContent = `${deck.name} · Set ${curSet.id}`;
    document.getElementById('set-sub').textContent = curSet.subtitle;

    const sel = document.getElementById('set-select');
    sel.innerHTML = sets.map(x => {
      const sc = getSetCards(deck, x.id);
      const done = sc.filter(c => mSet.has(c.id)).length;
      const mark = done === sc.length && sc.length > 0 ? '✓ ' : '';
      return `<option value="${x.id}" ${x.id === curSet.id ? 'selected' : ''}>${mark}Set ${x.id} (${done}/${sc.length})</option>`;
    }).join('');

    const bLearn = document.getElementById('btn-phase-learn');
    const bQuiz = document.getElementById('btn-phase-quiz');
    bLearn.className = 'seg-btn' + (prog.phase === 'learn' ? ' active' : '');
    bQuiz.className = 'seg-btn' + (prog.phase === 'quiz' ? ' active' : '');
  }

  function renderLearnPhase() {
    const deck = getActiveDeck();
    const prog = ensureDeckProgress(deck);
    const stage = document.getElementById('active-stage');
    const sc = getSetCards(deck, prog.currentSetId);
    const mSet = getMasteredSet(prog);
    const doneCnt = sc.filter(c => mSet.has(c.id)).length;

    if (sc.length === 0) {
      stage.innerHTML = `
        <div class="complete-card">
          <h3 style="margin:0;">当前词库还没有词条</h3>
          <button id="btn-empty-import" type="button" class="btn btn-primary">+ 导入词条</button>
        </div>`;
      document.getElementById('btn-empty-import').addEventListener('click', openImportModal);
      return;
    }

    const cardsHtml = sc.map((c, idx) => {
      const isMastered = mSet.has(c.id);
      const isMasked = prog.hideAllDefs && !ui.revealedIds.has(c.id);
      const retries = prog.missedCounts[c.id] || 0;
      return `
        <article class="study-card ${isMastered ? 'mastered' : ''}">
          <div class="study-card-head">
            <div class="study-card-title-row">
              <span style="font-size:12px;font-weight:700;color:var(--text-muted);">${idx + 1}.</span>
              <h3 class="term-heading">${escHtml(c.term)}</h3>
              <button type="button" class="tts-btn" data-speak-id="${c.id}" title="朗读词条" aria-label="朗读词条">${SPEAKER_SVG}</button>
              ${c.unit ? `<span class="pill pill-slate">Unit ${escHtml(c.unit)}</span>` : ''}
              ${isMastered ? '<span class="pill pill-success">✓ 已掌握</span>' : ''}
              ${retries > 0 ? `<span class="pill pill-danger">重练 ${retries} 次</span>` : ''}
            </div>
            <div style="display:flex;align-items:center;gap:6px;">
              ${prog.hideAllDefs ? `
                <button type="button" data-reveal-id="${c.id}" class="btn btn-sm btn-ghost">
                  ${isMasked ? '偷看答案' : '重新遮住'}
                </button>
              ` : ''}
              <button type="button" data-edit-id="${c.id}" class="btn btn-sm btn-ghost">编辑</button>
            </div>
          </div>

          <div class="mask-hint-wrap" data-blur-tap="${c.id}">
            <div class="def-box">
              <p class="def-text ${isMasked ? 'is-masked' : ''}">${escHtml(c.def)}</p>
            </div>

            <div style="margin-top:10px;" class="${isMasked ? 'is-masked' : ''}">
              <div class="points-label">得分点 (${c.points.length})</div>
              <div class="points-grid">
                ${c.points.map((pt, i) => `
                  <div class="point-chip"><strong>${i + 1}.</strong>${escHtml(pt)}</div>
                `).join('')}
              </div>
            </div>

            ${isMasked ? `
              <div class="mask-tap-badge">
                <span class="mask-tap-pill">点击查看原文与得分点</span>
              </div>
            ` : ''}
          </div>
        </article>
      `;
    }).join('');

    const hasOngoingQuiz = prog.quizQueue && prog.quizQueue.length > 0 && prog.quizQueue.length < sc.length;

    stage.innerHTML = `
      <div class="fade-in">
        <div class="learn-banner">
          <div>
            <div class="learn-banner-kicker">Step 1 · 先背一遍（共 ${sc.length} 词）</div>
            <p class="learn-banner-desc">先通读定义与得分点，点「遮住答案自查」可同时遮住原文与要点，记熟后开始翻卡测验。</p>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button id="btn-toggle-blur" type="button" class="btn btn-sm btn-ghost">
              ${prog.hideAllDefs ? '显示全部答案' : '遮住答案自查'}
            </button>
            <button id="btn-start-quiz-top" type="button" class="btn btn-primary">
              ${hasOngoingQuiz ? `继续上次测验 (剩 ${prog.quizQueue.length} 张) →` : '开始翻卡测验 →'}
            </button>
          </div>
        </div>

        <div class="stack-list">${cardsHtml}</div>

        <div class="card-box" style="margin-top:16px;padding:22px;text-align:center;">
          <p style="margin:0 0 12px;font-size:13.5px;font-weight:600;color:var(--text-secondary);">
            Set ${prog.currentSetId} 的 ${sc.length} 个词条都看熟了吗？接下来会打乱顺序逐张抽背
          </p>
          <button id="btn-start-quiz-bottom" type="button" class="btn btn-lg btn-primary">
            ${doneCnt === sc.length ? '重新打乱测验本组 →' : hasOngoingQuiz ? `继续翻卡测验 (剩 ${prog.quizQueue.length} 张) →` : '我背好了，开始翻卡测验 →'}
          </button>
        </div>
      </div>
    `;

    document.getElementById('btn-toggle-blur').addEventListener('click', () => {
      prog.hideAllDefs = !prog.hideAllDefs;
      ui.revealedIds = new Set();
      persist();
      renderLearnPhase();
    });

    const startFn = () => startSetQuiz(prog.currentSetId, false, doneCnt === sc.length);
    document.getElementById('btn-start-quiz-top').addEventListener('click', startFn);
    document.getElementById('btn-start-quiz-bottom').addEventListener('click', startFn);

    stage.querySelectorAll('button[data-reveal-id]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = Number(btn.getAttribute('data-reveal-id'));
        if (ui.revealedIds.has(id)) ui.revealedIds.delete(id);
        else ui.revealedIds.add(id);
        renderLearnPhase();
      });
    });

    stage.querySelectorAll('[data-blur-tap]').forEach(el => {
      el.addEventListener('click', () => {
        if (!prog.hideAllDefs) return;
        const id = Number(el.getAttribute('data-blur-tap'));
        if (!ui.revealedIds.has(id)) {
          ui.revealedIds.add(id);
          renderLearnPhase();
        }
      });
    });

    stage.querySelectorAll('button[data-speak-id]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const id = Number(btn.getAttribute('data-speak-id'));
        const card = deck.cards.find(c => c.id === id);
        if (card) speakText(card.term);
      });
    });

    stage.querySelectorAll('button[data-edit-id]').forEach(btn => {
      btn.addEventListener('click', () => {
        openCardModal(Number(btn.getAttribute('data-edit-id')));
      });
    });
  }

  function renderQuizPhase() {
    const deck = getActiveDeck();
    const prog = ensureDeckProgress(deck);
    const sets = computeSetsMeta(deck.cards);
    const curSet = sets.find(x => x.id === prog.currentSetId) || sets[0];
    const sc = getSetCards(deck, prog.currentSetId);
    const mSet = getMasteredSet(prog);
    const done = sc.filter(c => mSet.has(c.id)).length;
    const stage = document.getElementById('active-stage');

    if (!prog.quizQueue || prog.quizQueue.length === 0) {
      const nextSet = sets.find(x => x.id === (curSet ? curSet.id + 1 : 2));
      const retries = sc.reduce((acc, c) => acc + (prog.missedCounts[c.id] || 0), 0);
      stage.innerHTML = `
        <div class="fade-in complete-card">
          <div class="complete-icon">✓</div>
          <div>
            <div style="font-size:12px;font-weight:700;color:var(--success);">Set ${curSet.id} 已完成</div>
            <h2 style="margin:4px 0 6px;font-size:21px;font-weight:700;">本组 ${sc.length} 个词条全部过关</h2>
            <p style="margin:0;font-size:13px;color:var(--text-muted);">${escHtml(curSet.subtitle)} · 本组累计重练 ${retries} 次 · 进度已自动保存</p>
          </div>
          <div style="display:flex;flex-wrap:wrap;justify-content:center;gap:10px;margin-top:6px;">
            ${nextSet ? `
              <button id="btn-next-set" type="button" class="btn btn-lg btn-primary">
                进入下一组：Set ${nextSet.id} →
              </button>
            ` : `
              <span class="pill pill-success" style="padding:7px 14px;font-size:13px;">本词库全部 ${sets.length} 组 ${deck.cards.length} 词已通关</span>
            `}
            <button id="btn-retest-set" type="button" class="btn btn-lg btn-ghost">再刷一遍本组</button>
            <button id="btn-back-learn-done" type="button" class="btn btn-lg btn-primary-soft">回看本组原文</button>
          </div>
        </div>
      `;
      const btnNext = document.getElementById('btn-next-set');
      if (btnNext) btnNext.addEventListener('click', () => openSetForLearn(nextSet.id));
      document.getElementById('btn-retest-set').addEventListener('click', () => startSetQuiz(curSet.id, true, true));
      document.getElementById('btn-back-learn-done').addEventListener('click', () => openSetForLearn(curSet.id));
      return;
    }

    const card = deck.cards.find(c => c.id === prog.quizQueue[0]);
    if (!card) {
      prog.quizQueue.shift();
      persist(true);
      renderQuizPhase();
      return;
    }

    const retryCount = prog.missedCounts[card.id] || 0;
    const barTotal = prog.isRetestSession ? Math.max(1, prog.quizSessionTotal) : Math.max(1, sc.length);
    const barDone = prog.isRetestSession ? Math.min(barTotal, prog.quizSessionPassed) : done;
    const pct = Math.round((barDone / barTotal) * 100);
    const progressLabel = prog.isRetestSession
      ? `本轮复测 ${barDone} / ${barTotal} (${pct}%)`
      : `已掌握 ${done} / ${sc.length} (${pct}%)`;

    const progressHeader = `
      <div class="quiz-progress-head">
        <div class="quiz-progress-row">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <strong style="color:var(--text);">Step 2 · 翻卡测验 · 剩余 ${prog.quizQueue.length} 张</strong>
            ${retryCount > 0 ? `<span class="pill pill-danger">重练 ${retryCount} 次</span>` : ''}
          </div>
          <div style="display:flex;align-items:center;gap:10px;">
            <span style="font-weight:600;color:var(--text-secondary);">${progressLabel}</span>
            <button id="btn-reshuffle-queue" type="button" class="text-link-btn" title="重新打乱当前剩余队列">洗牌</button>
          </div>
        </div>
        <div class="bar-slim"><div class="bar-slim-fill" style="width:${pct}%"></div></div>
      </div>
    `;

    if (!ui.isFlipped) {
      const canSkip = prog.quizQueue.length > 1;
      stage.innerHTML = `
        <div class="fade-in">
          ${progressHeader}
          <div class="flashcard">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                ${card.unit ? `<span class="pill pill-slate">Unit ${escHtml(card.unit)}</span>` : ''}
                <span class="pill pill-primary">${card.points.length} 个得分点</span>
              </div>
              <button id="btn-back-learn" type="button" class="text-link-btn">← 返回先背一遍</button>
            </div>

            <div class="flashcard-front-center">
              <div class="flashcard-kicker">DEFINE THIS TERM</div>
              <div style="display:inline-flex;align-items:center;gap:8px;justify-content:center;flex-wrap:wrap;">
                <h2 class="flashcard-term">${escHtml(card.term)}</h2>
                <button id="btn-speak-term" type="button" class="tts-btn" title="朗读词条 (快捷键 S)">${SPEAKER_SVG}</button>
              </div>
              <p class="flashcard-hint">回忆或默写定义，确认能覆盖全部 ${card.points.length} 个得分点</p>
            </div>

            <div>
              <label for="recall-box" style="display:block;font-size:12px;font-weight:600;color:var(--text-muted);margin-bottom:6px;">默写草稿（可选，翻卡后自动标出命中词）：</label>
              <textarea id="recall-box" rows="2" class="textarea-input" placeholder="输入关键词或定义（也可直接点下方翻卡）...">${escHtml(ui.recallText)}</textarea>
            </div>

            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
              <button id="btn-skip" type="button" class="btn btn-ghost" ${canSkip ? '' : 'disabled'}>
                ${canSkip ? '先跳过 →' : '最后 1 张'}
              </button>
              <button id="btn-flip" type="button" class="btn btn-lg btn-primary" style="flex:1;min-width:200px;">
                翻卡核对原文与得分点
              </button>
            </div>
          </div>

          <div class="kbd-bar">
            快捷键：<kbd>Space</kbd> 翻卡 · <kbd>1</kbd> 漏点重练 · <kbd>2</kbd> 全踩中掌握 · <kbd>→</kbd> 跳过 · <kbd>S</kbd> 朗读
          </div>
        </div>
      `;

      document.getElementById('recall-box').addEventListener('input', e => { ui.recallText = e.target.value; });
      document.getElementById('btn-flip').addEventListener('click', flipCard);
      document.getElementById('btn-skip').addEventListener('click', skipCard);
      document.getElementById('btn-back-learn').addEventListener('click', () => openSetForLearn(prog.currentSetId));
      document.getElementById('btn-speak-term').addEventListener('click', () => speakText(card.term));
    } else {
      const hit = ui.checkedPoints.size;
      const totalPts = card.points.length;
      const allHit = hit === totalPts;
      const pillCls = allHit ? 'pill-success' : hit > 0 ? 'pill-primary' : 'pill-slate';
      const pillTxt = allHit ? `已踩中 ${hit}/${totalPts} · 满分` : `已勾选 ${hit}/${totalPts}`;

      let recallBlock = '';
      if (ui.recallText.trim()) {
        const cmp = renderRecallComparison(ui.recallText.trim(), card.def);
        recallBlock = `
          <div class="recall-compare">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <span style="font-weight:600;color:var(--text-muted);">你的默写草稿</span>
              <span class="pill pill-primary">命中 ${cmp.hits} 个关键词</span>
            </div>
            <div style="color:var(--text);line-height:1.5;">${cmp.html}</div>
          </div>
        `;
      }

      stage.innerHTML = `
        <div class="fade-in">
          ${progressHeader}
          <div class="flashcard">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding-bottom:12px;border-bottom:1px solid var(--border);flex-wrap:wrap;">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <h2 style="margin:0;font-size:20px;font-weight:700;">${escHtml(card.term)}</h2>
                <button id="btn-speak-term" type="button" class="tts-btn" title="朗读词条">${SPEAKER_SVG}</button>
                ${card.unit ? `<span class="pill pill-slate">Unit ${escHtml(card.unit)}</span>` : ''}
              </div>
              <div style="display:flex;align-items:center;gap:6px;">
                <button id="btn-edit-current" type="button" class="btn btn-sm btn-ghost">编辑</button>
                <button id="btn-unflip" type="button" class="btn btn-sm btn-ghost">返回正面</button>
              </div>
            </div>

            ${recallBlock}

            <div class="def-box">
              <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">
                <span style="font-size:11.5px;font-weight:700;color:var(--text-muted);">标准原文</span>
                <button id="btn-speak-def" type="button" class="text-link-btn" style="display:inline-flex;align-items:center;gap:4px;">朗读定义</button>
              </div>
              <p class="def-text">${escHtml(card.def)}</p>
            </div>

            <div>
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;flex-wrap:wrap;">
                <span style="font-size:12px;font-weight:600;color:var(--text-secondary);">得分点自查（勾选你答到的点）</span>
                <span id="live-score" class="pill ${pillCls}">${pillTxt}</span>
              </div>
              <div class="stack-list" style="gap:8px;">
                ${card.points.map((pt, idx) => `
                  <label class="point-check-row ${ui.checkedPoints.has(idx) ? 'checked' : ''}">
                    <input type="checkbox" data-pt="${idx}" ${ui.checkedPoints.has(idx) ? 'checked' : ''} />
                    <span class="point-check-text"><strong>${idx + 1}.</strong> ${escHtml(pt)}</span>
                  </label>
                `).join('')}
              </div>
            </div>

            <div class="quiz-action-grid">
              <button id="btn-retry" type="button" class="btn btn-lg btn-danger-soft">
                有漏点 · 加入本组重练
              </button>
              <button id="btn-pass" type="button" class="btn btn-lg btn-success">
                全踩中 · 掌握这张 ✓
              </button>
            </div>
          </div>

          <div class="kbd-bar">
            快捷键：<kbd>1</kbd> 漏点重练 · <kbd>2</kbd> 全踩中掌握 · <kbd>Space</kbd> 返回正面 · <kbd>S</kbd> 朗读
          </div>
        </div>
      `;

      document.getElementById('btn-unflip').addEventListener('click', flipCard);
      document.getElementById('btn-retry').addEventListener('click', markRetry);
      document.getElementById('btn-pass').addEventListener('click', markPass);
      document.getElementById('btn-speak-term').addEventListener('click', () => speakText(card.term));
      document.getElementById('btn-speak-def').addEventListener('click', () => speakText(card.def));
      document.getElementById('btn-edit-current').addEventListener('click', () => openCardModal(card.id));

      stage.querySelectorAll('input[data-pt]').forEach(cb => {
        cb.addEventListener('change', e => {
          const idx = Number(e.target.getAttribute('data-pt'));
          const row = e.target.closest('.point-check-row');
          if (e.target.checked) {
            ui.checkedPoints.add(idx);
            row.classList.add('checked');
          } else {
            ui.checkedPoints.delete(idx);
            row.classList.remove('checked');
          }
          const h = ui.checkedPoints.size;
          const t = card.points.length;
          const el = document.getElementById('live-score');
          el.className = 'pill ' + (h === t ? 'pill-success' : h > 0 ? 'pill-primary' : 'pill-slate');
          el.textContent = h === t ? `已踩中 ${h}/${t} · 满分` : `已勾选 ${h}/${t}`;
        });
      });
    }

    const reshuffleQ = document.getElementById('btn-reshuffle-queue');
    if (reshuffleQ) {
      reshuffleQ.addEventListener('click', () => {
        prog.quizQueue = shuffle(prog.quizQueue);
        ui.isFlipped = false;
        ui.checkedPoints = new Set();
        ui.recallText = '';
        persist();
        showToast('已重新洗牌本组剩余卡片');
        renderQuizPhase();
      });
    }
  }

  function flipCard() {
    const deck = getActiveDeck();
    const prog = ensureDeckProgress(deck);
    if (prog.phase !== 'quiz' || !prog.quizQueue.length) return;
    if (document.activeElement && document.activeElement.tagName === 'BUTTON') {
      document.activeElement.blur();
    }
    ui.isFlipped = !ui.isFlipped;
    renderQuizPhase();
    scrollTopSmooth();
  }

  function skipCard() {
    const deck = getActiveDeck();
    const prog = ensureDeckProgress(deck);
    if (prog.phase !== 'quiz' || prog.quizQueue.length <= 1) return;
    prog.quizQueue.push(prog.quizQueue.shift());
    ui.isFlipped = false;
    ui.checkedPoints = new Set();
    ui.recallText = '';
    persist();
    renderQuizPhase();
  }

  function markPass() {
    const deck = getActiveDeck();
    const prog = ensureDeckProgress(deck);
    if (prog.phase !== 'quiz' || !prog.quizQueue.length) return;
    const id = prog.quizQueue.shift();
    const mSet = getMasteredSet(prog);
    mSet.add(id);
    prog.masteredIds = Array.from(mSet);
    prog.passCounts[id] = (prog.passCounts[id] || 0) + 1;
    prog.lastReviewedAt[id] = Date.now();
    prog.lastStudiedAt = Date.now();
    if (prog.isRetestSession) {
      prog.quizSessionPassed = Math.min(prog.quizSessionTotal, (prog.quizSessionPassed || 0) + 1);
    }
    ui.isFlipped = false;
    ui.checkedPoints = new Set();
    ui.recallText = '';
    persist();
    showToast('已掌握并自动记忆 ✓');
    renderAll();
    scrollTopSmooth();
  }

  function markRetry() {
    const deck = getActiveDeck();
    const prog = ensureDeckProgress(deck);
    if (prog.phase !== 'quiz' || !prog.quizQueue.length) return;
    const id = prog.quizQueue.shift();
    const mSet = getMasteredSet(prog);
    mSet.delete(id);
    prog.masteredIds = Array.from(mSet);
    prog.missedCounts[id] = (prog.missedCounts[id] || 0) + 1;
    prog.lastReviewedAt[id] = Date.now();
    prog.lastStudiedAt = Date.now();
    prog.quizQueue.push(id);
    ui.isFlipped = false;
    ui.checkedPoints = new Set();
    ui.recallText = '';
    persist();
    showToast('已加入队尾重练');
    renderAll();
    scrollTopSmooth();
  }

  function renderSetsView() {
    const deck = getActiveDeck();
    const prog = ensureDeckProgress(deck);
    const sets = computeSetsMeta(deck.cards);
    const mSet = getMasteredSet(prog);

    document.getElementById('sets-heading').textContent = `${sets.length} 组均分计划（共 ${deck.cards.length} 词）`;
    document.getElementById('sets-desc').textContent = '系统随机打散并均匀覆盖各章节。每组先背一遍，背熟后再进入翻卡测验。所有进度实时保存。';
    document.getElementById('reshuffle-size').value = String(deck.cardsPerSet || 8);

    const grid = document.getElementById('sets-grid');
    grid.innerHTML = sets.map(s => {
      const sc = getSetCards(deck, s.id);
      const done = sc.filter(c => mSet.has(c.id)).length;
      const pct = sc.length ? Math.round((done / sc.length) * 100) : 0;
      const complete = done === sc.length && sc.length > 0;
      return `
        <div class="set-card ${s.id === prog.currentSetId ? 'current' : ''}">
          <div style="display:flex;flex-direction:column;gap:6px;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
              <span class="pill pill-primary">Set ${s.id} · ${sc.length} 词</span>
              <span style="font-size:12px;font-weight:700;color:${complete ? 'var(--success)' : 'var(--text-muted)'};">
                ${complete ? '✓ 已通关' : `${done} / ${sc.length}`}
              </span>
            </div>
            <div style="font-size:15px;font-weight:700;">${escHtml(s.title)}</div>
            <div style="font-size:12px;color:var(--text-muted);">${escHtml(s.subtitle)}</div>
          </div>

          <div style="display:flex;flex-direction:column;gap:10px;">
            <div class="bar-slim">
              <div class="bar-slim-fill" style="width:${pct}%;background:${complete ? 'var(--success)' : 'var(--primary)'};"></div>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
              <button type="button" data-learn-set="${s.id}" class="btn btn-sm btn-ghost">先背一遍</button>
              <button type="button" data-quiz-set="${s.id}" class="btn btn-sm btn-primary">翻卡测验</button>
            </div>
          </div>
        </div>
      `;
    }).join('');

    grid.querySelectorAll('button[data-learn-set]').forEach(btn => {
      btn.addEventListener('click', () => openSetForLearn(Number(btn.getAttribute('data-learn-set'))));
    });
    grid.querySelectorAll('button[data-quiz-set]').forEach(btn => {
      btn.addEventListener('click', () => {
        const sid = Number(btn.getAttribute('data-quiz-set'));
        const sc = getSetCards(deck, sid);
        const done = sc.filter(c => mSet.has(c.id)).length;
        startSetQuiz(sid, false, done === sc.length);
      });
    });
  }

  function renderAllView() {
    const deck = getActiveDeck();
    const prog = ensureDeckProgress(deck);
    const mSet = getMasteredSet(prog);

    const units = Array.from(new Set(deck.cards.map(c => (c.unit || '').trim()).filter(Boolean)))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

    const validFilters = new Set(['all', 'todo', 'missed', ...units]);
    if (!validFilters.has(ui.filterUnit)) ui.filterUnit = 'all';

    const missedTotal = deck.cards.filter(c => (prog.missedCounts[c.id] || 0) > 0).length;
    const todoTotal = deck.cards.filter(c => !mSet.has(c.id)).length;

    const filterBtns = [
      { key: 'all', label: `全部 (${deck.cards.length})` },
      ...units.map(u => ({ key: u, label: `Unit ${u}` })),
      { key: 'todo', label: `未掌握 (${todoTotal})` },
      { key: 'missed', label: `错题本 (${missedTotal})` }
    ];

    const filtersEl = document.getElementById('unit-filters');
    filtersEl.innerHTML = filterBtns.map(f => `
      <button type="button" data-filter="${escHtml(f.key)}" class="filter-pill ${ui.filterUnit === f.key ? 'active' : ''}">
        ${escHtml(f.label)}
      </button>
    `).join('');

    filtersEl.querySelectorAll('button[data-filter]').forEach(btn => {
      btn.addEventListener('click', () => {
        ui.filterUnit = btn.getAttribute('data-filter');
        renderAllView();
      });
    });

    const q = ui.searchQuery.trim().toLowerCase();
    const filtered = deck.cards.filter(c => {
      if (ui.filterUnit === 'todo' && mSet.has(c.id)) return false;
      if (ui.filterUnit === 'missed' && !(prog.missedCounts[c.id] > 0)) return false;
      if (ui.filterUnit !== 'all' && ui.filterUnit !== 'todo' && ui.filterUnit !== 'missed' && c.unit !== ui.filterUnit) return false;
      if (q && !(c.term + ' ' + c.def + ' ' + c.points.join(' ') + ' ' + c.unit).toLowerCase().includes(q)) return false;
      return true;
    });

    document.getElementById('all-count').textContent = `显示 ${filtered.length} / ${deck.cards.length} 个词条`;
    const list = document.getElementById('all-list');

    if (!filtered.length) {
      list.innerHTML = `<div class="card-box" style="padding:36px;text-align:center;font-size:13.5px;color:var(--text-muted);">没有匹配的词条。</div>`;
      return;
    }

    list.innerHTML = filtered.map(c => {
      const mastered = mSet.has(c.id);
      const retries = prog.missedCounts[c.id] || 0;
      return `
        <div class="study-card ${mastered ? 'mastered' : ''}" style="padding:15px 18px;gap:10px;">
          <div class="study-card-head">
            <div class="study-card-title-row">
              <strong style="font-size:15.5px;">${escHtml(c.term)}</strong>
              <button type="button" class="tts-btn" data-speak-id="${c.id}" title="朗读">${SPEAKER_SVG}</button>
              <span class="pill pill-slate">Set ${c.setId || 1}${c.unit ? ` · Unit ${escHtml(c.unit)}` : ''}</span>
              ${retries > 0 ? `<span class="pill pill-danger">错 ${retries} 次</span>` : ''}
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <button type="button" data-toggle-m="${c.id}" class="btn btn-sm ${mastered ? 'btn-success' : 'btn-ghost'}">
                ${mastered ? '✓ 已掌握' : '标记掌握'}
              </button>
              <button type="button" data-test-one="${c.id}" class="btn btn-sm btn-primary">去抽背</button>
              <button type="button" data-edit-id="${c.id}" class="btn btn-sm btn-ghost">编辑</button>
            </div>
          </div>
          <p class="def-text" style="font-size:13.5px;color:var(--text-secondary);">${escHtml(c.def)}</p>
          <div style="display:flex;flex-wrap:wrap;gap:6px;">
            ${c.points.map((p, i) => `<span class="point-chip" style="font-size:12px;padding:4px 9px;"><strong>${i + 1}.</strong>${escHtml(p)}</span>`).join('')}
          </div>
        </div>
      `;
    }).join('');

    list.querySelectorAll('button[data-toggle-m]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = Number(btn.getAttribute('data-toggle-m'));
        const curSet = getMasteredSet(prog);
        if (curSet.has(id)) curSet.delete(id);
        else curSet.add(id);
        prog.masteredIds = Array.from(curSet);
        prog.lastReviewedAt[id] = Date.now();
        prog.lastStudiedAt = Date.now();
        persist();
        renderAll();
      });
    });

    list.querySelectorAll('button[data-test-one]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = Number(btn.getAttribute('data-test-one'));
        const c = deck.cards.find(x => x.id === id);
        if (!c) return;
        ui.view = 'active';
        prog.currentSetId = c.setId || 1;
        prog.phase = 'quiz';
        const rest = getSetCards(deck, prog.currentSetId)
          .map(x => x.id)
          .filter(x => x !== id && !mSet.has(x));
        prog.quizQueue = [id, ...shuffle(rest)];
        prog.isRetestSession = false;
        prog.quizSessionTotal = prog.quizQueue.length;
        prog.quizSessionPassed = 0;
        ui.isFlipped = false;
        ui.checkedPoints = new Set();
        ui.recallText = '';
        persist();
        renderAll();
        scrollTopSmooth();
      });
    });

    list.querySelectorAll('button[data-speak-id]').forEach(btn => {
      btn.addEventListener('click', () => {
        const card = deck.cards.find(x => x.id === Number(btn.getAttribute('data-speak-id')));
        if (card) speakText(card.term);
      });
    });

    list.querySelectorAll('button[data-edit-id]').forEach(btn => {
      btn.addEventListener('click', () => openCardModal(Number(btn.getAttribute('data-edit-id'))));
    });
  }

  function renderAll() {
    renderHeader();
    if (ui.view === 'active') {
      renderSetControls();
      const prog = ensureDeckProgress(getActiveDeck());
      if (prog.phase === 'learn') renderLearnPhase();
      else renderQuizPhase();
    } else if (ui.view === 'sets') {
      renderSetsView();
    } else {
      renderAllView();
    }
  }

  function openModal(id) { document.getElementById(id).classList.remove('hidden'); }
  function closeModal(id) { document.getElementById(id).classList.add('hidden'); }

  function openImportModal() {
    document.getElementById('imp-name').value = '';
    document.getElementById('imp-text').value = '';
    document.getElementById('imp-file').value = '';
    ui.parsedImportCards = [];
    updateImportPreview();
    openModal('import-modal');
    setTimeout(() => document.getElementById('imp-text').focus(), 60);
  }

  function updateImportPreview(formatHint) {
    const raw = document.getElementById('imp-text').value;
    const perSet = Number(document.getElementById('imp-size').value) || 8;
    const cards = parseTextToCards(raw, { format: formatHint });
    ui.parsedImportCards = cards;

    const previewBox = document.getElementById('imp-preview-box');
    const summaryEl = document.getElementById('imp-preview-summary');
    const listEl = document.getElementById('imp-preview-list');
    const confirmBtn = document.getElementById('btn-confirm-import');

    if (cards.length === 0) {
      previewBox.classList.add('hidden');
      confirmBtn.disabled = true;
      return;
    }

    previewBox.classList.remove('hidden');
    confirmBtn.disabled = false;

    const units = Array.from(new Set(cards.map(c => c.unit).filter(Boolean)));
    const estSets = Math.max(1, Math.round(cards.length / perSet));
    summaryEl.textContent = `已识别 ${cards.length} 个词条 · 将分成约 ${estSets} 组${units.length ? ` · 识别到 ${units.length} 个章节` : ''}`;

    const sample = cards.slice(0, 6);
    listEl.innerHTML = sample.map((c, idx) => `
      <div class="preview-item">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <strong>#${idx + 1} ${escHtml(c.term)}</strong>
          ${c.unit ? `<span class="pill pill-slate">Unit ${escHtml(c.unit)}</span>` : ''}
          <span class="pill pill-primary">${c.points.length} 得分点</span>
        </div>
        <div style="color:var(--text-secondary);margin-top:3px;">${escHtml(c.def.slice(0, 140))}${c.def.length > 140 ? '…' : ''}</div>
      </div>
    `).join('') + (cards.length > 6 ? `<div style="text-align:center;font-size:11.5px;color:var(--text-muted);">… 还有 ${cards.length - 6} 个词条</div>` : '');
  }

  async function handleImportFile(file) {
    if (!file) return;
    const nameBase = file.name.replace(/\.[^.]+$/, '');
    const nameInput = document.getElementById('imp-name');
    if (!nameInput.value.trim()) nameInput.value = nameBase;

    const ext = (file.name.split('.').pop() || '').toLowerCase();
    try {
      if (ext === 'docx') {
        showToast('正在解析 Word 文档…');
        const buf = await file.arrayBuffer();
        const extracted = await extractTextFromDocx(buf);
        document.getElementById('imp-text').value = extracted;
        updateImportPreview();
        showToast('Word 文档解析成功 ✓');
      } else {
        const text = await file.text();
        document.getElementById('imp-text').value = text;
        updateImportPreview(ext === 'csv' ? 'csv' : undefined);
        showToast(`已读取 ${file.name}`);
      }
    } catch (err) {
      showToast('文件读取失败：' + (err.message || '格式不支持'));
    }
  }

  function confirmCreateDeck() {
    const cards = ui.parsedImportCards;
    if (!cards.length) return;
    const perSet = Number(document.getElementById('imp-size').value) || 8;
    const doShuffle = document.getElementById('imp-shuffle').checked;
    const rawName = document.getElementById('imp-name').value.trim();
    const deckName = rawName || `自定义词库 (${new Date().toLocaleDateString('zh-CN')})`;

    let finalCards;
    if (doShuffle) {
      finalCards = buildStratifiedSets(cards, perSet);
    } else {
      finalCards = cards.map((c, idx) => ({
        id: idx + 1,
        setId: Math.floor(idx / perSet) + 1,
        unit: c.unit || '',
        term: c.term,
        def: c.def,
        points: c.points && c.points.length ? c.points : extractScoringPoints(c.def)
      }));
    }

    const newDeck = {
      id: 'deck_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      name: deckName,
      description: `${finalCards.length} 词 · 导入于 ${new Date().toLocaleDateString('zh-CN')}`,
      cardsPerSet: perSet,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      cards: finalCards
    };

    appData.decks.unshift(newDeck);
    appData.activeDeckId = newDeck.id;
    ensureDeckProgress(newDeck);
    ui.view = 'active';
    ui.isFlipped = false;
    persist();
    closeModal('import-modal');
    showToast(`已创建「${deckName}」(${finalCards.length} 词) ✓`);
    renderAll();
  }

  function renderDecksModal() {
    const list = document.getElementById('decks-list');
    list.innerHTML = appData.decks.map(d => {
      const p = ensureDeckProgress(d);
      const total = d.cards.length;
      const done = p.masteredIds.length;
      const pct = total ? Math.round((done / total) * 100) : 0;
      const isAct = d.id === appData.activeDeckId;
      return `
        <div class="deck-item ${isAct ? 'active' : ''}">
          <div style="min-width:0;flex:1;cursor:pointer;" data-select-deck="${escHtml(d.id)}">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <strong style="font-size:14.5px;">${escHtml(d.name)}</strong>
              ${isAct ? '<span class="pill pill-primary">当前使用</span>' : ''}
            </div>
            <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">
              共 ${total} 词 · 已掌握 ${done} (${pct}%)
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:6px;">
            ${!isAct ? `<button type="button" data-select-deck="${escHtml(d.id)}" class="btn btn-sm btn-primary">切换</button>` : ''}
            <button type="button" data-rename-deck="${escHtml(d.id)}" class="btn btn-sm btn-ghost">改名</button>
            ${appData.decks.length > 1 ? `<button type="button" data-del-deck="${escHtml(d.id)}" class="btn btn-sm btn-danger-soft">删除</button>` : ''}
          </div>
        </div>
      `;
    }).join('');

    list.querySelectorAll('[data-select-deck]').forEach(el => {
      el.addEventListener('click', () => {
        const id = el.getAttribute('data-select-deck');
        appData.activeDeckId = id;
        ui.view = 'active';
        ui.isFlipped = false;
        ui.checkedPoints = new Set();
        ui.recallText = '';
        persist();
        closeModal('decks-modal');
        renderAll();
      });
    });

    list.querySelectorAll('[data-rename-deck]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-rename-deck');
        const deck = appData.decks.find(d => d.id === id);
        if (!deck) return;
        const nextName = prompt('请输入新的词库名称：', deck.name);
        if (nextName && nextName.trim()) {
          deck.name = nextName.trim();
          deck.updatedAt = Date.now();
          persist();
          renderDecksModal();
          renderHeader();
        }
      });
    });

    list.querySelectorAll('[data-del-deck]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-del-deck');
        const deck = appData.decks.find(d => d.id === id);
        if (!deck || appData.decks.length <= 1) return;
        if (!confirm(`确认删除词库「${deck.name}」及其全部背诵记录？`)) return;
        appData.decks = appData.decks.filter(d => d.id !== id);
        delete appData.progressByDeck[id];
        if (!appData.deletedDeckIds) appData.deletedDeckIds = {};
        appData.deletedDeckIds[id] = Date.now();
        if (appData.activeDeckId === id) {
          appData.activeDeckId = appData.decks[0].id;
        }
        persist();
        renderDecksModal();
        renderAll();
        showToast('词库已删除');
      });
    });
  }

  function openCardModal(cardId = null) {
    const deck = getActiveDeck();
    const isNew = cardId == null;
    const card = isNew ? null : deck.cards.find(c => c.id === cardId);

    document.getElementById('card-modal-title').textContent = isNew ? '新增词条' : '编辑词条';
    document.getElementById('edit-card-id').value = isNew ? '' : String(card.id);
    document.getElementById('edit-term').value = card ? card.term : '';
    document.getElementById('edit-unit').value = card ? (card.unit || '') : '';
    document.getElementById('edit-def').value = card ? card.def : '';
    document.getElementById('edit-points').value = card ? card.points.join('\n') : '';
    document.getElementById('btn-delete-card').classList.toggle('hidden', isNew);

    openModal('card-modal');
    setTimeout(() => document.getElementById('edit-term').focus(), 60);
  }

  function saveCardModal() {
    const deck = getActiveDeck();
    const prog = ensureDeckProgress(deck);
    const idRaw = document.getElementById('edit-card-id').value;
    const term = document.getElementById('edit-term').value.trim();
    const unit = document.getElementById('edit-unit').value.trim();
    const def = document.getElementById('edit-def').value.trim();
    const rawPts = document.getElementById('edit-points').value
      .split(/\r?\n/)
      .map(s => s.trim())
      .filter(Boolean);

    if (!term || !def) {
      showToast('请填写词条名称和定义');
      return;
    }

    const points = rawPts.length > 0 ? rawPts : extractScoringPoints(def);

    if (idRaw) {
      const card = deck.cards.find(c => c.id === Number(idRaw));
      if (card) {
        card.term = term;
        card.unit = unit;
        card.def = def;
        card.points = points;
      }
      showToast('词条已更新 ✓');
    } else {
      const maxId = deck.cards.reduce((m, c) => Math.max(m, Number(c.id) || 0), 0);
      deck.cards.push({
        id: maxId + 1,
        setId: prog.currentSetId || 1,
        unit,
        term,
        def,
        points
      });
      showToast('已添加新词条 ✓');
    }

    deck.updatedAt = Date.now();
    persist();
    closeModal('card-modal');
    renderAll();
  }

  function deleteCurrentEditCard() {
    const deck = getActiveDeck();
    const prog = ensureDeckProgress(deck);
    const id = Number(document.getElementById('edit-card-id').value);
    if (!id) return;
    if (!confirm('确认删除这个词条？')) return;
    deck.cards = deck.cards.filter(c => c.id !== id);
    deck.updatedAt = Date.now();
    prog.masteredIds = prog.masteredIds.filter(x => x !== id);
    prog.quizQueue = prog.quizQueue.filter(x => x !== id);
    delete prog.missedCounts[id];
    persist();
    closeModal('card-modal');
    showToast('词条已删除');
    renderAll();
  }

  async function openBackupModal() {
    const st = window.RecallStorage.getStatus();
    const totalCards = appData.decks.reduce((acc, d) => acc + d.cards.length, 0);
    const totalMastered = Object.values(appData.progressByDeck).reduce((acc, p) => acc + (p.masteredIds ? p.masteredIds.length : 0), 0);
    const savedStr = st.lastSavedAt ? new Date(st.lastSavedAt).toLocaleString('zh-CN') : '刚刚';

    const modeDesc = st.backend === 'native'
      ? '原生 Mac 磁盘持久化（写入 ~/Library/Application Support/RecallDeck/state.json，退出永不丢失）'
      : st.isSafe
        ? `离线数据库持久化 (${st.backend}${st.isPersistentGranted ? ' · 浏览器已授权持久防清理' : ''})`
        : '当前处于受限预览环境，退出后记忆可能无法保留，请使用 RecallDeck.app 或 Safari 添加到主屏幕';

    document.getElementById('storage-detail-card').innerHTML = `
      <div><strong>记忆引擎状态：</strong>${escHtml(modeDesc)}</div>
      <div><strong>当前数据：</strong>${appData.decks.length} 个词库 · 共 ${totalCards} 词 · 累计已掌握 ${totalMastered} 词</div>
      <div><strong>最近自动保存：</strong>${escHtml(savedStr)}</div>
    `;

    const hostPanel = document.getElementById('lan-host-panel');
    const clientPanel = document.getElementById('lan-client-panel');

    if (window.RecallStorage.hasNativeBridge()) {
      hostPanel.classList.remove('hidden');
      clientPanel.classList.add('hidden');
      const info = await window.RecallSync.requestNativeLanInfo();
      const urlEl = document.getElementById('lan-host-url');
      const qrImg = document.getElementById('lan-qr-img');
      const badgeEl = document.getElementById('lan-host-badge');
      if (info && info.url) {
        urlEl.textContent = info.url;
        badgeEl.textContent = info.running ? '局域网服务运行中' : '服务待启动';
        badgeEl.className = 'pill ' + (info.running ? 'pill-success' : 'pill-slate');
        if (info.qrBase64) {
          qrImg.src = 'data:image/png;base64,' + info.qrBase64;
          qrImg.classList.remove('hidden');
        } else {
          qrImg.classList.add('hidden');
        }
      } else {
        urlEl.textContent = '未检测到局域网 IP（请确认已连接 Wi-Fi）';
      }
    } else {
      hostPanel.classList.add('hidden');
      clientPanel.classList.remove('hidden');
      const input = document.getElementById('lan-server-input');
      input.value = getClientLanUrl();
    }

    openModal('backup-modal');
  }

  function compareVersions(a, b) {
    const pa = String(a || '').replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
    const pb = String(b || '').replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i++) {
      const da = pa[i] || 0;
      const db = pb[i] || 0;
      if (da > db) return 1;
      if (da < db) return -1;
    }
    return 0;
  }

  async function fetchLatestReleaseInfo() {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    try {
      // Try GitHub Releases API first
      const res = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
        headers: { 'Accept': 'application/vnd.github+json' },
        signal: ctrl.signal
      });
      clearTimeout(timer);
      if (res.ok) {
        const rel = await res.json();
        const zipAsset = (rel.assets || []).find(a => a.name && a.name.endsWith('.zip'));
        return {
          version: String(rel.tag_name || '').replace(/^v/i, '') || APP_VERSION,
          notes: rel.body || '',
          releaseUrl: rel.html_url || `https://github.com/${GITHUB_REPO}/releases/latest`,
          macZipUrl: zipAsset ? zipAsset.browser_download_url : `https://github.com/${GITHUB_REPO}/releases/latest/download/RecallDeck-macOS.zip`
        };
      }
    } catch (e) {
      clearTimeout(timer);
    }

    // Fallback: GitHub Pages / local version.json
    const ctrl2 = new AbortController();
    const timer2 = setTimeout(() => ctrl2.abort(), 5000);
    try {
      const res2 = await fetch(`${PAGES_VERSION_URL}?t=${Date.now()}`, { cache: 'no-store', signal: ctrl2.signal });
      clearTimeout(timer2);
      if (res2.ok) {
        return await res2.json();
      }
    } catch (e) {
      clearTimeout(timer2);
    }
    throw new Error('无法连接 GitHub 检查更新，请检查网络后重试');
  }

  async function checkForUpdates(silent = false) {
    const box = document.getElementById('update-status-box');
    const btn = document.getElementById('btn-check-update');
    if (!silent && box) {
      box.classList.remove('hidden');
      box.innerHTML = '正在检查 GitHub 最新版本…';
      if (btn) btn.disabled = true;
    }

    try {
      // Also trigger Service Worker update check on web/PWA
      if ('serviceWorker' in navigator) {
        try {
          const reg = await navigator.serviceWorker.getRegistration();
          if (reg) await reg.update();
        } catch (e) {}
      }

      const info = await fetchLatestReleaseInfo();
      const hasNewer = compareVersions(info.version, APP_VERSION) > 0;
      const backupBtn = document.getElementById('btn-open-backup');
      if (hasNewer && backupBtn) {
        backupBtn.textContent = `发现新版 v${info.version} ●`;
        backupBtn.style.color = 'var(--primary)';
      }

      if (!box) return;
      if (silent && !hasNewer) return;

      box.classList.remove('hidden');
      if (hasNewer) {
        const isNative = window.RecallStorage.hasNativeBridge();
        box.innerHTML = `
          <div style="display:flex;flex-direction:column;gap:8px;">
            <div><strong style="color:var(--primary);">发现新版本 v${escHtml(info.version)}</strong>（当前 v${APP_VERSION}）</div>
            ${info.notes ? `<div style="white-space:pre-line;color:var(--text-secondary);">${escHtml(info.notes)}</div>` : ''}
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              ${isNative
                ? `<button id="btn-do-native-update" type="button" class="btn btn-sm btn-primary">一键下载并自动更新</button>`
                : `<button id="btn-do-pwa-update" type="button" class="btn btn-sm btn-primary">立即刷新升级到最新版</button>`
              }
              <a href="${escHtml(info.releaseUrl || `https://github.com/${GITHUB_REPO}/releases/latest`)}" target="_blank" rel="noopener" class="btn btn-sm btn-ghost" style="text-decoration:none;">查看 Release</a>
            </div>
          </div>
        `;

        const nativeBtn = document.getElementById('btn-do-native-update');
        if (nativeBtn) {
          nativeBtn.addEventListener('click', () => {
            if (!(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.nativeUpdate)) {
              showToast('请前往 GitHub 下载最新版');
              return;
            }
            nativeBtn.disabled = true;
            nativeBtn.textContent = '正在下载更新包…';
            window.__onNativeUpdateProgress = (msg, isError) => {
              if (isError) {
                nativeBtn.disabled = false;
                nativeBtn.textContent = '重试自动更新';
                showToast(msg);
              } else {
                nativeBtn.textContent = msg;
              }
            };
            window.webkit.messageHandlers.nativeUpdate.postMessage({
              action: 'downloadAndInstall',
              zipUrl: info.macZipUrl
            });
          });
        }

        const pwaBtn = document.getElementById('btn-do-pwa-update');
        if (pwaBtn) {
          pwaBtn.addEventListener('click', async () => {
            try {
              if ('serviceWorker' in navigator) {
                const reg = await navigator.serviceWorker.getRegistration();
                if (reg && reg.waiting) {
                  reg.waiting.postMessage({ type: 'SKIP_WAITING' });
                }
              }
            } catch (e) {}
            location.reload();
          });
        }
      } else if (!silent) {
        box.innerHTML = `<span style="color:var(--success-text);font-weight:600;">✓ 当前已是最新版本 (v${APP_VERSION})</span>`;
      }
    } catch (err) {
      if (!silent && box) {
        box.classList.remove('hidden');
        box.innerHTML = `<span style="color:var(--danger-text);">${escHtml(err.message || '检查更新失败')}</span>`;
      }
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function exportJsonFile(filename, dataObj) {
    const jsonStr = JSON.stringify(dataObj, null, 2);
    if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.nativeExport) {
      window.webkit.messageHandlers.nativeExport.postMessage({ filename, content: jsonStr });
      return;
    }
    const blob = new Blob([jsonStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`已导出 ${filename}`);
  }

  async function handleRestoreBackupFile(file) {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (parsed && Array.isArray(parsed.decks) && parsed.progressByDeck) {
        appData = {
          version: 2,
          theme: parsed.theme || appData.theme,
          activeDeckId: parsed.activeDeckId || parsed.decks[0]?.id,
          decks: parsed.decks,
          progressByDeck: parsed.progressByDeck
        };
        applyTheme();
        persist();
        closeModal('backup-modal');
        showToast(`已恢复 ${appData.decks.length} 个词库与全部进度 ✓`);
        renderAll();
      } else if (parsed && Array.isArray(parsed.cards) && parsed.name) {
        const importedDeck = { ...parsed, id: 'deck_' + Date.now() };
        appData.decks.unshift(importedDeck);
        appData.activeDeckId = importedDeck.id;
        ensureDeckProgress(importedDeck);
        persist();
        closeModal('backup-modal');
        showToast(`已导入词库「${importedDeck.name}」✓`);
        renderAll();
      } else {
        showToast('无法识别的备份文件格式');
      }
    } catch (e) {
      showToast('备份文件解析失败：' + e.message);
    }
  }

  function bindEvents() {
    ['active', 'sets', 'all'].forEach(v => {
      document.getElementById('tab-' + v).addEventListener('click', () => { ui.view = v; renderAll(); });
      document.getElementById('mtab-' + v).addEventListener('click', () => { ui.view = v; renderAll(); });
    });

    document.getElementById('mtab-decks').addEventListener('click', () => { renderDecksModal(); openModal('decks-modal'); });
    document.getElementById('btn-open-decks').addEventListener('click', () => { renderDecksModal(); openModal('decks-modal'); });
    document.getElementById('btn-open-import').addEventListener('click', openImportModal);
    document.getElementById('btn-decks-new').addEventListener('click', () => { closeModal('decks-modal'); openImportModal(); });
    document.getElementById('btn-open-backup').addEventListener('click', openBackupModal);
    document.getElementById('storage-badge').addEventListener('click', openBackupModal);
    document.getElementById('btn-dismiss-warn').addEventListener('click', () => {
      document.getElementById('storage-warning').classList.add('hidden');
    });

    document.getElementById('btn-toggle-theme').addEventListener('click', () => {
      appData.theme = appData.theme === 'dark' ? 'light' : 'dark';
      applyTheme();
      persist(true);
    });

    document.getElementById('set-select').addEventListener('change', e => {
      openSetForLearn(Number(e.target.value));
    });

    document.getElementById('btn-phase-learn').addEventListener('click', () => {
      const prog = ensureDeckProgress(getActiveDeck());
      prog.phase = 'learn';
      persist();
      renderAll();
    });

    document.getElementById('btn-phase-quiz').addEventListener('click', () => {
      const deck = getActiveDeck();
      const prog = ensureDeckProgress(deck);
      const sc = getSetCards(deck, prog.currentSetId);
      const mSet = getMasteredSet(prog);
      const done = sc.filter(c => mSet.has(c.id)).length;
      startSetQuiz(prog.currentSetId, false, done === sc.length);
    });

    document.getElementById('btn-reshuffle-deck').addEventListener('click', () => {
      const deck = getActiveDeck();
      const prog = ensureDeckProgress(deck);
      const newSize = Number(document.getElementById('reshuffle-size').value) || 8;
      deck.cardsPerSet = newSize;
      deck.cards = buildStratifiedSets(deck.cards, newSize);
      deck.updatedAt = Date.now();
      prog.currentSetId = 1;
      prog.quizQueue = [];
      prog.phase = 'learn';
      persist();
      showToast(`已按每组 ${newSize} 词重新打乱均分 ✓`);
      renderAll();
    });

    document.getElementById('btn-open-reset').addEventListener('click', () => openModal('reset-modal'));
    document.getElementById('btn-confirm-reset').addEventListener('click', () => {
      const deck = getActiveDeck();
      const now = Date.now();
      appData.progressByDeck[deck.id] = {
        masteredIds: [],
        missedCounts: {},
        passCounts: {},
        lastReviewedAt: {},
        currentSetId: 1,
        phase: 'learn',
        quizQueue: [],
        quizSessionTotal: 0,
        quizSessionPassed: 0,
        isRetestSession: false,
        hideAllDefs: false,
        lastStudiedAt: now,
        resetAt: now
      };
      persist();
      closeModal('reset-modal');
      showToast('已重置当前词库进度');
      renderAll();
    });

    document.getElementById('search-input').addEventListener('input', e => {
      ui.searchQuery = e.target.value;
      renderAllView();
    });

    document.getElementById('btn-add-single').addEventListener('click', () => openCardModal(null));
    document.getElementById('btn-save-card').addEventListener('click', saveCardModal);
    document.getElementById('btn-delete-card').addEventListener('click', deleteCurrentEditCard);
    document.getElementById('btn-auto-points').addEventListener('click', () => {
      const def = document.getElementById('edit-def').value;
      const pts = extractScoringPoints(def);
      document.getElementById('edit-points').value = pts.join('\n');
    });

    document.getElementById('imp-text').addEventListener('input', () => updateImportPreview());
    document.getElementById('imp-size').addEventListener('change', () => updateImportPreview());
    document.getElementById('btn-confirm-import').addEventListener('click', confirmCreateDeck);
    document.getElementById('btn-imp-example').addEventListener('click', () => {
      document.getElementById('imp-name').value = 'Macroeconomics Key Terms';
      document.getElementById('imp-text').value = [
        'Unit 2.1',
        'Inflation: A sustained increase in the general price level of goods and services in an economy over a period of time.',
        'Deflation: A sustained decrease in the general price level of goods and services in an economy over time.',
        'Unit 2.2',
        'Unemployment: People of working age who are actively looking for a job but who are not employed.',
        'Monetary policy: Policy carried out by the central bank aiming to change interest rates and money supply in order to influence aggregate demand.'
      ].join('\n');
      updateImportPreview();
    });

    const dz = document.getElementById('imp-dropzone');
    const fileInput = document.getElementById('imp-file');
    dz.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', e => handleImportFile(e.target.files[0]));
    dz.addEventListener('dragover', e => { e.preventDefault(); dz.classList.add('dragover'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
    dz.addEventListener('drop', e => {
      e.preventDefault();
      dz.classList.remove('dragover');
      if (e.dataTransfer.files[0]) handleImportFile(e.dataTransfer.files[0]);
    });

    document.getElementById('btn-check-update').addEventListener('click', () => checkForUpdates(false));

    document.getElementById('btn-lan-sync-now').addEventListener('click', () => {
      const input = document.getElementById('lan-server-input');
      const val = input.value.trim().replace(/\/+$/, '');
      if (val) {
        appData.lanServerUrl = val;
        window.RecallStorage.saveAll(appData);
      }
      runClientLanSync(true);
    });

    document.getElementById('btn-export-all').addEventListener('click', () => {
      const dateStr = new Date().toISOString().slice(0, 10);
      exportJsonFile(`RecallDeck-Backup-${dateStr}.json`, appData);
    });
    document.getElementById('btn-export-deck').addEventListener('click', () => {
      const deck = getActiveDeck();
      const safeName = deck.name.replace(/[^\w\u4e00-\u9fff-]+/g, '_');
      exportJsonFile(`${safeName}.json`, deck);
    });
    document.getElementById('btn-trigger-restore').addEventListener('click', () => {
      document.getElementById('restore-file').click();
    });
    document.getElementById('restore-file').addEventListener('change', e => {
      handleRestoreBackupFile(e.target.files[0]);
      e.target.value = '';
    });
    document.getElementById('btn-copy-backup').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(JSON.stringify(appData));
        showToast('已复制完整备份 JSON 到剪贴板 ✓');
      } catch (e) {
        showToast('复制失败，请使用「导出全部数据」按钮');
      }
    });

    document.querySelectorAll('[data-close-modal]').forEach(btn => {
      btn.addEventListener('click', () => closeModal(btn.getAttribute('data-close-modal')));
    });
    document.querySelectorAll('.modal-backdrop').forEach(bd => {
      bd.addEventListener('click', e => {
        if (e.target === bd) bd.classList.add('hidden');
      });
    });

    document.addEventListener('keydown', e => {
      if (document.querySelector('.modal-backdrop:not(.hidden)')) {
        if (e.key === 'Escape') {
          document.querySelectorAll('.modal-backdrop:not(.hidden)').forEach(m => m.classList.add('hidden'));
        }
        return;
      }

      const activeEl = document.activeElement;
      const tag = activeEl ? activeEl.tagName : '';
      const isTextInput = tag === 'TEXTAREA' || tag === 'SELECT' || (tag === 'INPUT' && activeEl.type !== 'checkbox');
      if (isTextInput) return;

      const deck = getActiveDeck();
      const prog = ensureDeckProgress(deck);
      if (ui.view !== 'active' || prog.phase !== 'quiz' || !prog.quizQueue.length) return;

      if (e.code === 'Space') {
        e.preventDefault();
        flipCard();
      } else if (e.key === '1' && ui.isFlipped) {
        e.preventDefault();
        markRetry();
      } else if (e.key === '2' && ui.isFlipped) {
        e.preventDefault();
        markPass();
      } else if (e.key === 'ArrowRight' && !ui.isFlipped) {
        e.preventDefault();
        skipCard();
      } else if (e.key.toLowerCase() === 's') {
        e.preventDefault();
        const card = deck.cards.find(c => c.id === prog.quizQueue[0]);
        if (card) speakText(card.term);
      }
    });

    window.addEventListener('pagehide', () => persist(true));
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') persist(true);
    });
  }

  async function init() {
    bindEvents();

    const loaded = await window.RecallStorage.loadAll();
    if (loaded.data && Array.isArray(loaded.data.decks) && loaded.data.decks.length > 0) {
      appData = loaded.data;
      // Migrate old 'auto' theme to clean light default once
      if (!appData.theme || appData.theme === 'auto') {
        appData.theme = 'light';
      }
    } else {
      const defaultDeck = JSON.parse(JSON.stringify(window.DEFAULT_ECON_DECK));
      appData.decks = [defaultDeck];
      appData.activeDeckId = defaultDeck.id;
      const prog = ensureDeckProgress(defaultDeck);

      if (loaded.legacy) {
        if (Array.isArray(loaded.legacy.masteredIds)) prog.masteredIds = loaded.legacy.masteredIds;
        if (loaded.legacy.missedCounts) prog.missedCounts = loaded.legacy.missedCounts;
        if (loaded.legacy.currentSetId) prog.currentSetId = loaded.legacy.currentSetId;
      }
      persist(true);
    }

    applyTheme();
    updateStorageBadge();
    renderAll();

    // Auto-sync silently with Mac on startup if running on LAN or configured
    if (!window.RecallStorage.hasNativeBridge() && getClientLanUrl() && location.protocol === 'http:') {
      runClientLanSync(false);
    }

    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }

    // Silent background update check (non-blocking, preserves offline use)
    setTimeout(() => checkForUpdates(true), 2500);
  }

  init();
})();
