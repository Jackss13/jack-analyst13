/**
 * Jack Analyst — Main Application Logic
 * State management, rendering, kalkulator, slip saran, share WhatsApp & PNG Card, PWA.
 */

(() => {
  const STORAGE_KEYS = {
    matches: 'edgescout_matches_v1',
    customMatches: 'jack_custom_matches_v1',
    history: 'edgescout_history_v1',
    favorites: 'edgescout_favs_v1',
    slip: 'edgescout_slip_v1',
    dataSource: 'jack_data_source_v1',
    weakness: 'jack_weakness_overrides_v1',
    oddsSnap: 'jack_odds_snapshot_v1',
    finishedAt: 'jack_finished_at_v1',
  };

  const MAX_FINISHED_MS = 24 * 3600 * 1000; // Maksimal 24 jam di dalam daftar Selesai
  const SPORT_DURATION_MS = {
    football: 2 * 3600 * 1000,
    basketball: 2.5 * 3600 * 1000,
    hockey: 2.5 * 3600 * 1000,
    tennis: 3 * 3600 * 1000,
  };

  const SPORT_EMOJI = {
    all: '⚡',
    football: '⚽',
    basketball: '🏀',
    hockey: '🏒',
    tennis: '🎾',
    badminton: '🏸',
    esports: '🎮',
  };

  const initialCustom = loadJSON(STORAGE_KEYS.customMatches, []);
  const initialCleanHistory = loadJSON(STORAGE_KEYS.history, []).filter((h) => !h.isDemo);
  saveJSON(STORAGE_KEYS.history, initialCleanHistory);

  function loadJSONObj(key, fallback = {}) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return { ...fallback };
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : { ...fallback };
    } catch {
      return { ...fallback };
    }
  }

  const state = {
    matches: [...initialCustom],
    customMatches: initialCustom,
    history: initialCleanHistory,
    favorites: loadJSON(STORAGE_KEYS.favorites, []),
    slip: loadJSON(STORAGE_KEYS.slip, []),
    weaknessOverrides: loadJSONObj(STORAGE_KEYS.weakness, {}),
    oddsSnapshot: loadJSONObj(STORAGE_KEYS.oddsSnap, {}),
    finishedAtMap: loadJSONObj(STORAGE_KEYS.finishedAt, {}),
    oddsMoves: {},
    dataSource: 'live',
    liveMatches: [],
    liveUpdatedWib: '',
    liveOrigin: '',
    isFetchingLive: false,
    liveTimer: null,
    activeView: 'matches',
    sportFilter: 'all',
    timeFilter: 'all',
    dayFilter: 'all',
    leagueFilter: 'all',
    riskFilter: 'all',
    sortBy: 'featured',
    searchQuery: '',
    renderLimit: 30,
    aiMode: 'local_engine',
    aiEngineLabel: 'Jack AI Engine (Data Real-Time)',
    aiFocusMatchId: '',
    aiBusy: false,
    aiMessages: [
      {
        role: 'assistant',
        engineLabel: 'Jack AI',
        text: 'Halo! Saya **Jack AI**, asisten analisis pertandingan real-time kamu.\n\nTanyakan apa saja — misalnya **laga paling aman hari ini**, **kombinasi 3 laga**, **peluang Over 2.5 / BTTS**, **tim yang cedera atau rotasi**, atau pilih satu pertandingan di dropdown atas untuk analisis mendalam.',
      },
    ],
    deferredInstallPrompt: null,
  };

  const RENDER_STEP = 30;
  let _searchDebounceTimer = null;
  let _renderRafId = null;
  let _loadMoreObserver = null;

  // ================= UTILITIES =================
  function loadJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return structuredClone(fallback);
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : structuredClone(fallback);
    } catch {
      return structuredClone(fallback);
    }
  }

  function saveJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // ignore storage quota errors
    }
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function toast(msg) {
    const container = document.getElementById('toastContainer');
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.25s';
      setTimeout(() => el.remove(), 260);
    }, 2400);
  }

  function copyText(text, successMsg = 'Teks berhasil disalin!') {
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(() => toast(successMsg)).catch(() => fallbackCopy(text, successMsg));
    } else {
      fallbackCopy(text, successMsg);
    }
  }

  function fallbackCopy(text, successMsg) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      toast(successMsg);
    } catch {
      toast('Gagal menyalin otomatis. Silakan salin manual.');
    }
    ta.remove();
  }

  function getImpliedPct(match, side) {
    const o = match.odds?.[side];
    if (!o) return 0;
    const oddsArr = match.hasDraw
      ? [match.odds.home, match.odds.draw, match.odds.away]
      : [match.odds.home, match.odds.away];
    const clean = EdgeMath.removeVig(oddsArr);
    if (!clean) return Math.round((1 / o) * 100);
    if (side === 'home') return Math.round(clean.fairProbsPct[0]);
    if (side === 'draw') return Math.round(clean.fairProbsPct[1]);
    return Math.round(clean.fairProbsPct[match.hasDraw ? 2 : 1]);
  }

  function confidenceColor(conf) {
    if (conf >= 80) return '#10b981';
    if (conf >= 70) return '#22d3ee';
    if (conf >= 60) return '#f59e0b';
    return '#f43f5e';
  }

  function formLabelId(code) {
    if (code === 'W') return 'M';
    if (code === 'D') return 'S';
    return 'K';
  }

  function renderFormPills(formArr) {
    return (formArr || [])
      .slice(0, 5)
      .map((c) => `<span class="form-pill ${esc(c)}" title="${c === 'W' ? 'Menang' : c === 'D' ? 'Seri' : 'Kalah'}">${formLabelId(c)}</span>`)
      .join('');
  }

  function isInSlip(matchId, type) {
    return state.slip.some((i) => i.matchId === matchId && i.type === type);
  }

  function getContrastColor(hex) {
    if (!hex || hex.toLowerCase() === '#f8fafc' || hex.toLowerCase() === '#facc15') return '#0f172a';
    return '#ffffff';
  }

  function renderTeamLiveBadges(m, side) {
    if (!m || m.status !== 'LIVE') return '';
    const ls = m.liveStats?.[side] || {};
    const yellow = Number(ls.yellow) || 0;
    const red = Math.max(Number(ls.red) || 0, Number(m.weaknessMeta?.[side]?.redCards) || 0);
    const hasCorners = m.sport === 'football' && ls.corners !== null && ls.corners !== undefined && Number.isFinite(Number(ls.corners));
    const corners = hasCorners ? Number(ls.corners) : null;
    if (yellow <= 0 && red <= 0 && corners === null) return '';

    const parts = [];
    if (yellow > 0) {
      parts.push(`<span class="card-pill yellow" title="${yellow} Kartu Kuning"><i aria-hidden="true"></i>${yellow}</span>`);
    }
    if (red > 0) {
      parts.push(`<span class="card-pill red" title="${red} Kartu Merah"><i aria-hidden="true"></i>${red}</span>`);
    }
    if (corners !== null) {
      parts.push(`<span class="corner-pill" title="${corners} Tendangan Sudut (Corner Kick)"><svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.5 14V2.5M3.5 3h7l-1.8 2.6L10.5 8h-7" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>${corners}</span>`);
    }
    return `<span class="live-team-badges">${parts.join('')}</span>`;
  }

  function splitScoreParts(scoreStr) {
    if (!scoreStr || typeof scoreStr !== 'string') return [null, null];
    const parts = scoreStr.split('-').map((s) => s.trim());
    return parts.length === 2 ? [parts[0], parts[1]] : [null, null];
  }

  function teamCrest(team) {
    const code = esc((team.code || team.name.slice(0, 3)).toUpperCase());
    if (team.logo && /^https?:\/\//i.test(team.logo)) {
      return `<img class="team-logo-img" src="${esc(team.logo)}" alt="${code}" width="24" height="24" loading="lazy" decoding="async" onerror="this.outerHTML='<span class=&quot;team-crest&quot; style=&quot;background:${esc(team.color || '#1d4ed8')};color:${getContrastColor(team.color)}&quot;>${code}</span>'" />`;
    }
    return `<span class="team-crest" style="background:${esc(team.color || '#1d4ed8')};color:${getContrastColor(team.color)}">${code}</span>`;
  }

  // ================= VIEW & DRAWER NAVIGATION =================
  function switchView(viewName) {
    state.activeView = viewName;
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
    const target = document.getElementById(`view-${viewName}`);
    if (target) target.classList.add('active');

    document.querySelectorAll('[data-view]').forEach((el) => {
      if (el.classList.contains('top-nav-btn') || el.classList.contains('bottom-nav-btn')) {
        el.classList.toggle('active', el.dataset.view === viewName);
      }
    });

    closeMobileDrawers();
    window.scrollTo({ top: 0, behavior: 'smooth' });

    if (viewName === 'toppicks') renderTopPicks();
    if (viewName === 'ai') {
      populateAiMatchSelect();
      renderAiChat();
      fetchAiStatus();
    }
    // Hide floating bar when navigating to slip view (already handled by renderSlip)
    if (viewName === 'slip') {
      renderSlip();
    } else if (state.slip.length > 0) {
      const fb = document.getElementById('floatingSlipBar');
      if (fb) fb.classList.remove('hidden');
    }
    if (viewName === 'calculator') {
      populatePoissonPreset();
      runPoissonCalc();
      runValueCalc();
      runVigCalc();
    }
    if (viewName === 'history') renderHistoryView();
  }

  function closeMobileDrawers() {
    document.getElementById('sidebarLeft').classList.remove('open');
    document.getElementById('drawerBackdrop').classList.add('hidden');
  }

  // ================= FILTERING & SORTING =================
  function getFilteredMatches() {
    const q = state.searchQuery.trim().toLowerCase();
    let list = state.matches.filter((m) => {
      if (state.sportFilter !== 'all' && m.sport !== state.sportFilter) return false;
      if (state.timeFilter === 'saved' && !state.favorites.includes(m.id)) return false;
      if (state.timeFilter === 'tomorrow' || state.timeFilter === 'upcoming') {
        if (m.dayGroup !== 'tomorrow' && m.dayGroup !== 'upcoming') return false;
      } else if (state.timeFilter !== 'all' && state.timeFilter !== 'saved' && m.dayGroup !== state.timeFilter) {
        return false;
      }
      if (state.dayFilter !== 'all' && m.dayKey !== state.dayFilter) return false;
      if (state.leagueFilter !== 'all' && m.league !== state.leagueFilter) return false;
      if (state.riskFilter !== 'all' && m.pick.risk !== state.riskFilter) return false;
      if (q) {
        const hay = `${m.home.name} ${m.away.name} ${m.league} ${m.country} ${m.pick.selection}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (state.sortBy === 'confidence') {
      list.sort((a, b) => b.pick.confidence - a.pick.confidence);
    } else if (state.sortBy === 'prob') {
      list.sort((a, b) => b.pick.probPct - a.pick.probPct);
    } else if (state.sortBy === 'odds') {
      list.sort((a, b) => b.pick.odds - a.pick.odds);
    } else {
      list.sort((a, b) => {
        const rank = (m) => (m.status === 'LIVE' ? 0 : m.status === 'TODAY' ? 1 : m.status === 'TOMORROW' ? 2 : 3);
        const rDiff = rank(a) - rank(b);
        if (rDiff !== 0) return rDiff;
        if (a.sortTs && b.sortTs && a.status !== 'LIVE') return a.sortTs - b.sortTs;
        const featDiff = (b.isFeatured ? 1 : 0) - (a.isFeatured ? 1 : 0);
        if (featDiff !== 0) return featDiff;
        return b.pick.confidence - a.pick.confidence;
      });
    }
    return list;
  }

  // ================= SIDEBAR & CHIPS =================
  function renderSidebar() {
    const sportListEl = document.getElementById('sportList');
    const chipsEl = document.getElementById('mobileSportChips');

    const visibleSports = Object.values(SPORTS_META).filter((s) => {
      if (s.id === 'all' || s.id === state.sportFilter) return true;
      if (s.id === 'badminton' || s.id === 'esports') {
        return state.matches.some((m) => m.sport === s.id);
      }
      return true;
    });

    const sportsHtml = visibleSports.map((s) => {
      const count = s.id === 'all' ? state.matches.length : state.matches.filter((m) => m.sport === s.id).length;
      return `
        <button class="filter-item ${state.sportFilter === s.id ? 'active' : ''}" data-sport="${s.id}">
          <span class="sport-label"><span class="sport-emoji">${SPORT_EMOJI[s.id]}</span>${esc(s.name)}</span>
          <span class="count-pill">${count}</span>
        </button>
      `;
    }).join('');
    sportListEl.innerHTML = sportsHtml;

    chipsEl.innerHTML = visibleSports.map((s) => `
      <button class="chip-btn ${state.sportFilter === s.id ? 'active' : ''}" data-sport="${s.id}">
        ${SPORT_EMOJI[s.id]} ${esc(s.name)}
      </button>
    `).join('');

    // Counts for time filters
    document.getElementById('countAll').textContent = state.matches.length;
    document.getElementById('countLive').textContent = state.matches.filter((m) => m.dayGroup === 'live').length;
    document.getElementById('countToday').textContent = state.matches.filter((m) => m.dayGroup === 'today').length;
    document.getElementById('countTomorrow').textContent = state.matches.filter((m) => m.dayGroup === 'tomorrow' || m.dayGroup === 'upcoming').length;
    const finEl = document.getElementById('countFinished');
    if (finEl) finEl.textContent = state.matches.filter((m) => m.dayGroup === 'finished').length;
    document.getElementById('countSaved').textContent = state.favorites.length;

    document.querySelectorAll('#timeFilterList .filter-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.time === state.timeFilter);
    });

    // Leagues
    const leagueCounts = {};
    state.matches.forEach((m) => {
      leagueCounts[m.league] = (leagueCounts[m.league] || 0) + 1;
    });
    const leagueListEl = document.getElementById('leagueList');
    const leagues = Object.entries(leagueCounts).sort((a, b) => b[1] - a[1]);
    leagueListEl.innerHTML = `
      <button class="filter-item ${state.leagueFilter === 'all' ? 'active' : ''}" data-league="all">
        <span>Semua Liga</span><span class="count-pill">${state.matches.length}</span>
      </button>
      ${leagues.map(([name, cnt]) => `
        <button class="filter-item ${state.leagueFilter === name ? 'active' : ''}" data-league="${esc(name)}">
          <span>${esc(name)}</span><span class="count-pill">${cnt}</span>
        </button>
      `).join('')}
    `;

    // Sidebar KPI
    const finished = state.history.filter((h) => h.status === 'WIN' || h.status === 'LOSS');
    const wins = finished.filter((h) => h.status === 'WIN').length;
    const wr = finished.length ? Math.round((wins / finished.length) * 100) : 0;
    document.getElementById('sidebarWinRate').textContent = `${wr}%`;
    document.getElementById('sidebarTotalPicks').textContent = finished.length;
  }

  function oddsMoveBadge(matchId, side) {
    const dir = state.oddsMoves[matchId]?.[side];
    if (dir === 'up') return '<span class="odds-move up" title="Odds naik">▲</span>';
    if (dir === 'down') return '<span class="odds-move down" title="Odds turun">▼</span>';
    return '';
  }

  // ================= HERO SPOTLIGHT =================
  function renderHeroSpotlight() {
    const kpiEl = document.getElementById('heroKpiStrip');
    if (kpiEl) {
      const liveCnt = state.matches.filter((m) => m.status === 'LIVE').length;
      const todayCnt = state.matches.filter((m) => m.status === 'TODAY' || m.status === 'LIVE').length;
      const leagueCnt = new Set(state.matches.map((m) => m.league)).size;
      const oddsLiveCnt = state.matches.filter((m) => m.hasMarketOdds).length;
      kpiEl.innerHTML = `
        <div class="hero-kpi-chip live-chip"><strong>${liveCnt}</strong><span>Live Sekarang</span></div>
        <div class="hero-kpi-chip green-chip"><strong>${todayCnt}</strong><span>Laga Hari Ini</span></div>
        <div class="hero-kpi-chip cyan-chip"><strong>${leagueCnt}</strong><span>Liga Aktif</span></div>
        <div class="hero-kpi-chip"><strong>${oddsLiveCnt}</strong><span>Odds Live</span></div>
      `;
    }

    const el = document.getElementById('heroSpotlight');
    const best = [...state.matches].sort((a, b) => b.pick.confidence - a.pick.confidence)[0];
    if (!best) {
      el.innerHTML = '';
      return;
    }
    el.innerHTML = `
      <div class="hero-spotlight-card">
        <div class="spotlight-meta">
          <span class="league-tag">${SPORT_EMOJI[best.sport]} ${esc(best.league)}</span>
          <span class="risk-badge ${esc(best.pick.risk)}">${esc(best.pick.risk)}</span>
        </div>
        <div>
          <div class="muted-text small mb-10">Sorotan Confidence Tertinggi</div>
          <div class="spotlight-teams">${esc(best.home.name)} vs ${esc(best.away.name)}</div>
          <div class="muted-text small">${esc(best.timeLabel)}</div>
        </div>
        <div class="spotlight-pick">
          <div>
            <div class="muted-text small">Saran Utama</div>
            <strong>${esc(best.pick.selection)}</strong>
          </div>
          <div style="text-align:right">
            <div class="odds-val accent-green" style="font-size:1.15rem">${best.pick.confidence}%</div>
            <div class="muted-text small">Ref ${best.pick.odds.toFixed(2)}</div>
          </div>
        </div>
        <div class="flex-row gap-8">
          <button class="btn btn-primary btn-sm" style="flex:1" data-action="detail" data-id="${esc(best.id)}">Bedah Analisis</button>
          <button class="btn btn-outline btn-sm" data-action="add-pick" data-id="${esc(best.id)}">+ Slip</button>
        </div>
      </div>
    `;
  }

  // ================= MATCH LIST =================
  function scheduleRenderMatches() {
    if (_renderRafId) cancelAnimationFrame(_renderRafId);
    _renderRafId = requestAnimationFrame(() => {
      _renderRafId = null;
      renderMatches();
    });
  }

  function renderDayStrip() {
    const strip = document.getElementById('dayStrip');
    if (!strip) return;
    const baseList = state.matches.filter((m) => {
      if (!m.dayKey || m.status === 'FINISHED') return false;
      if (state.sportFilter !== 'all' && m.sport !== state.sportFilter) return false;
      if (state.leagueFilter !== 'all' && m.league !== state.leagueFilter) return false;
      return true;
    });
    const map = new Map();
    baseList.forEach((m) => {
      const prev = map.get(m.dayKey);
      if (prev) prev.count++;
      else map.set(m.dayKey, { key: m.dayKey, label: m.dayLabelShort || m.dayKey, count: 1 });
    });
    const days = [...map.values()].sort((a, b) => a.key.localeCompare(b.key)).slice(0, 8);
    if (days.length <= 1) {
      strip.innerHTML = '';
      return;
    }
    const allCount = days.reduce((s, d) => s + d.count, 0);
    strip.innerHTML = `
      <button class="day-pill ${state.dayFilter === 'all' ? 'active' : ''}" data-day="all">
        Semua Hari <span class="day-pill-cnt">${allCount}</span>
      </button>
      ${days.map((d) => `
        <button class="day-pill ${state.dayFilter === d.key ? 'active' : ''}" data-day="${esc(d.key)}">
          ${esc(d.label)} <span class="day-pill-cnt">${d.count}</span>
        </button>
      `).join('')}
    `;
  }

  function renderMatches() {
    renderDayStrip();
    const list = getFilteredMatches();
    const container = document.getElementById('matchList');
    document.getElementById('matchesCountText').textContent = `${list.length} laga`;
    if (_loadMoreObserver) {
      _loadMoreObserver.disconnect();
      _loadMoreObserver = null;
    }

    if (list.length === 0) {
      if (state.matches.length === 0) {
        container.innerHTML = `
          <div class="empty-state">
            <div style="font-size:1.8rem;margin-bottom:8px">📡</div>
            <strong style="color:var(--text-main)">${state.isFetchingLive ? 'Mengambil pertandingan real-time...' : 'Belum ada data pertandingan real-time'}</strong>
            <p class="small" style="margin:6px auto 14px;max-width:440px">
              Data demo sudah dihapus sepenuhnya. Pastikan <strong>Jalankan Jack Analyst.bat</strong> sedang aktif dengan koneksi internet, lalu klik <strong>Refresh Live</strong> — atau input pertandingan secara manual lewat <strong>+ Input Laga</strong>.
            </p>
            <div class="flex-row gap-8" style="justify-content:center;flex-wrap:wrap">
              <button class="btn btn-primary btn-sm" id="btnEmptyRefresh">↻ Refresh Live</button>
              <button class="btn btn-outline btn-sm" data-view="create">+ Input Laga Manual</button>
            </div>
          </div>
        `;
        const er = document.getElementById('btnEmptyRefresh');
        if (er) er.addEventListener('click', () => loadLiveMatches(true));
        return;
      }
      container.innerHTML = `
        <div class="empty-state">
          <p>${state.timeFilter === 'finished' ? 'Tidak ada pertandingan selesai dalam 24 jam terakhir. Laga selesai otomatis terhapus setelah 24 jam.' : 'Tidak ada pertandingan yang cocok dengan filter saat ini.'}</p>
          <button class="btn btn-outline btn-sm mt-12" id="btnResetFilters">Reset Filter</button>
        </div>
      `;
      const resetBtn = document.getElementById('btnResetFilters');
      if (resetBtn) {
        resetBtn.addEventListener('click', () => {
          state.sportFilter = 'all';
          state.timeFilter = 'all';
          state.dayFilter = 'all';
          state.leagueFilter = 'all';
          state.riskFilter = 'all';
          state.searchQuery = '';
          state.renderLimit = RENDER_STEP;
          document.getElementById('searchInput').value = '';
          document.getElementById('riskFilter').value = 'all';
          renderAll();
        });
      }
      return;
    }

    const visibleList = list.slice(0, state.renderLimit);
    const remaining = list.length - visibleList.length;

    container.innerHTML = visibleList.map((m) => {
      const fav = state.favorites.includes(m.id);
      const statusCls = m.status === 'LIVE' ? 'live' : m.status === 'TODAY' ? 'today' : m.status === 'FINISHED' ? 'finished' : 'tomorrow';
      const statusText = m.status === 'LIVE' ? `<span class="live-dot" style="margin-right:3px"></span>${esc(m.timeLabel)}` : esc(m.timeLabel);
      const confCol = confidenceColor(m.pick.confidence);
      const hRight = (m.home.form && m.home.form.length)
        ? `<div class="form-pills">${renderFormPills(m.home.form)}</div>`
        : (m.home.record ? `<span class="record-pill">${esc(m.home.record)}</span>` : '');
      const aRight = (m.away.form && m.away.form.length)
        ? `<div class="form-pills">${renderFormPills(m.away.form)}</div>`
        : (m.away.record ? `<span class="record-pill">${esc(m.away.record)}</span>` : '');

      const hProb = getImpliedPct(m, 'home');
      const dProb = m.hasDraw ? getImpliedPct(m, 'draw') : 0;
      const aProb = getImpliedPct(m, 'away');

      const sel1 = isInSlip(m.id, '1');
      const selX = isInSlip(m.id, 'X');
      const sel2 = isInSlip(m.id, '2');
      const selPick = isInSlip(m.id, m.pick.type);

      return `
        <article class="match-card${m.status === 'LIVE' ? ' is-live' : ''}">
          <div class="match-card-top">
            <div class="match-meta">
              <span class="league-tag">${SPORT_EMOJI[m.sport]} ${esc(m.league)}</span>
              <span class="status-badge ${statusCls}">${statusText}</span>
              ${m.hasMarketOdds
                ? `<span class="live-odds-tag" title="Odds asli mengikuti feed pasar real-time">● LIVE ODDS${m.marketProvider ? ` · ${esc(m.marketProvider)}` : ''}</span>`
                : (m.modelBasis ? `<span class="model-basis-tag">${esc(m.modelBasis)}</span>` : '')}
              ${m.weaknessMeta && (m.weaknessMeta.home.penaltyPct > 0 || m.weaknessMeta.away.penaltyPct > 0)
                ? `<span class="weakness-badge" title="Prediksi sudah disesuaikan otomatis faktor cedera / skorsing / rotasi / kelelahan">${m.weaknessMeta.source === 'auto' ? '⚡ AUTO ' : '⚠ '}${m.weaknessMeta.home.penaltyPct > 0 ? `${esc(m.home.code)} -${m.weaknessMeta.home.penaltyPct}%` : ''}${m.weaknessMeta.home.penaltyPct > 0 && m.weaknessMeta.away.penaltyPct > 0 ? ' · ' : ''}${m.weaknessMeta.away.penaltyPct > 0 ? `${esc(m.away.code)} -${m.weaknessMeta.away.penaltyPct}%` : ''}</span>`
                : ''}
              ${m.score ? `<span class="live-score-pill">Skor ${esc(m.score)}</span>` : ''}
              ${m.status === 'FINISHED' ? formatExpireBadge(m) : ''}
            </div>
            <div class="flex-row gap-6">
              <span class="risk-badge ${esc(m.pick.risk)}">${esc(m.pick.risk)}</span>
              <button class="fav-btn ${fav ? 'active' : ''}" data-action="fav" data-id="${esc(m.id)}" title="Simpan ke favorit">${fav ? '★' : '☆'}</button>
            </div>
          </div>

          <div class="match-card-grid">
            <div class="teams-block">
              ${(() => {
                const [scH, scA] = splitScoreParts(m.score);
                const showScore = (m.status === 'LIVE' || m.status === 'FINISHED') && scH !== null && scA !== null;
                return `
                  <div class="team-row">
                    <div class="team-info">
                      ${teamCrest(m.home)}
                      <span class="team-name">${m.home.rank ? `<span class="rank-pill">#${m.home.rank}</span> ` : ''}${esc(m.home.name)}</span>
                      ${renderTeamLiveBadges(m, 'home')}
                    </div>
                    <div class="team-row-right">
                      ${hRight}
                      ${showScore ? `<span class="team-live-score ${m.status === 'LIVE' ? 'is-live' : ''}">${esc(scH)}</span>` : ''}
                    </div>
                  </div>
                  <div class="team-row">
                    <div class="team-info">
                      ${teamCrest(m.away)}
                      <span class="team-name">${m.away.rank ? `<span class="rank-pill">#${m.away.rank}</span> ` : ''}${esc(m.away.name)}</span>
                      ${renderTeamLiveBadges(m, 'away')}
                    </div>
                    <div class="team-row-right">
                      ${aRight}
                      ${showScore ? `<span class="team-live-score ${m.status === 'LIVE' ? 'is-live' : ''}">${esc(scA)}</span>` : ''}
                    </div>
                  </div>
                `;
              })()}
            </div>

            <div class="analyst-prob-col">
              <div class="prob-dist-wrap">
                <div class="prob-dist-labels">
                  <button class="prob-chip-btn ${sel1 ? 'selected' : ''} ${m.pick.type === '1' ? 'recommended' : ''}"
                    data-action="toggle-odd" data-id="${esc(m.id)}" data-type="1"
                    data-label="${esc(m.home.name)} Menang" data-odds="${m.odds.home}" data-prob="${hProb}">
                    <span class="p-name">Home</span>
                    <span class="p-pct tabular">${hProb}%</span>
                    <span class="p-ref">Ref ${m.odds.home.toFixed(2)}${oddsMoveBadge(m.id, 'home')}</span>
                  </button>

                  ${m.hasDraw ? `
                    <button class="prob-chip-btn ${selX ? 'selected' : ''} ${m.pick.type === 'X' ? 'recommended' : ''}"
                      data-action="toggle-odd" data-id="${esc(m.id)}" data-type="X"
                      data-label="Seri (Draw)" data-odds="${m.odds.draw}" data-prob="${dProb}">
                      <span class="p-name">Seri</span>
                      <span class="p-pct tabular">${dProb}%</span>
                      <span class="p-ref">Ref ${m.odds.draw.toFixed(2)}${oddsMoveBadge(m.id, 'draw')}</span>
                    </button>
                  ` : ''}

                  <button class="prob-chip-btn ${sel2 ? 'selected' : ''} ${m.pick.type === '2' ? 'recommended' : ''}"
                    data-action="toggle-odd" data-id="${esc(m.id)}" data-type="2"
                    data-label="${esc(m.away.name)} Menang" data-odds="${m.odds.away}" data-prob="${aProb}">
                    <span class="p-name">Away</span>
                    <span class="p-pct tabular">${aProb}%</span>
                    <span class="p-ref">Ref ${m.odds.away.toFixed(2)}${oddsMoveBadge(m.id, 'away')}</span>
                  </button>
                </div>

                <div class="prob-stacked-bar" aria-label="Distribusi peluang menang">
                  <div class="seg-home" style="width:${hProb}%"></div>
                  ${m.hasDraw ? `<div class="seg-draw" style="width:${dProb}%"></div>` : ''}
                  <div class="seg-away" style="width:${aProb}%"></div>
                </div>
              </div>

              <div class="conf-box">
                <div class="conf-val tabular" style="color:${confCol}">${m.pick.confidence}%</div>
                <div class="conf-bar"><div class="conf-fill" style="width:${m.pick.confidence}%;background:${confCol}"></div></div>
                <div class="odd-lbl" style="margin-top:3px">Keyakinan</div>
              </div>
            </div>
          </div>

          <p class="match-tactic-preview">${esc(m.summary.length > 155 ? m.summary.slice(0, 155) + '…' : m.summary)}</p>
          ${buildQuickAiScoutLine(m)}
          ${(m.breakdown && (m.breakdown.overUnder || m.breakdown.btts)) ? `
            <div class="ou-btts-row">
              ${m.breakdown.overUnder ? `<span class="insight-pill ${esc(m.breakdown.overUnder.level)}">${esc(m.breakdown.overUnder.verdict)} (${m.breakdown.overUnder.pct}%)</span>` : ''}
              ${m.breakdown.btts ? `<span class="insight-pill ${esc(m.breakdown.btts.level)}">${esc(m.breakdown.btts.verdict)} (${m.breakdown.btts.pct}%)</span>` : ''}
              ${m.marketOverUnder !== null && m.marketOverUnder !== undefined ? `<span class="insight-pill">Line Pasar O/U: ${esc(m.marketOverUnder)}${m.marketOverOdds ? ` (@${Number(m.marketOverOdds).toFixed(2)})` : ''}</span>` : ''}
            </div>
          ` : ''}

          <div class="match-card-footer">
            <div class="pick-summary">
              <span class="pick-chip">★ ${m.pick.code ? `[${esc(m.pick.code)}] ` : ''}${esc(m.pick.selection)} @ ${m.pick.odds.toFixed(2)}</span>
              <span class="score-chip">${m.pick.safetyTag ? `${esc(m.pick.safetyTag)} · ` : ''}Peluang ${m.pick.probPct}% · Skor ${esc(m.pick.predictedScore)}</span>
            </div>
            <div class="card-actions">
              <button class="btn btn-ghost btn-sm" data-action="detail" data-id="${esc(m.id)}">Analisis</button>
              <button class="btn btn-whatsapp btn-sm" data-action="share-single" data-id="${esc(m.id)}" title="Salin saran untuk teman">WA</button>
              <button class="btn ${selPick ? 'btn-outline' : 'btn-primary'} btn-sm" data-action="add-pick" data-id="${esc(m.id)}">
                ${selPick ? 'Di Slip ✓' : '+ Slip'}
              </button>
            </div>
          </div>
        </article>
      `;
    }).join('') + (remaining > 0 ? `
      <div class="load-more-wrap" id="loadMoreSentinel">
        <button class="btn btn-outline btn-sm" id="btnLoadMoreMatches">Tampilkan ${Math.min(RENDER_STEP, remaining)} laga lagi (sisa ${remaining})</button>
      </div>
    ` : '');

    if (remaining > 0) {
      const btnMore = document.getElementById('btnLoadMoreMatches');
      const loadNext = () => {
        state.renderLimit += RENDER_STEP;
        renderMatches();
      };
      if (btnMore) btnMore.addEventListener('click', loadNext, { once: true });
      const sentinel = document.getElementById('loadMoreSentinel');
      if (sentinel && 'IntersectionObserver' in window) {
        _loadMoreObserver = new IntersectionObserver((entries) => {
          if (entries.some((en) => en.isIntersecting)) {
            if (_loadMoreObserver) {
              _loadMoreObserver.disconnect();
              _loadMoreObserver = null;
            }
            loadNext();
          }
        }, { rootMargin: '450px 0px' });
        _loadMoreObserver.observe(sentinel);
      }
    }
  }

  // ================= TOP PICKS VIEW =================
  function renderTopPicks() {
    const grid = document.getElementById('topPicksGrid');
    if (state.matches.length === 0) {
      grid.innerHTML = `
        <div class="empty-state" style="grid-column:1 / -1">
          <div style="font-size:1.8rem;margin-bottom:8px">⭐</div>
          <strong style="color:var(--text-main)">Belum ada Top Pick saat ini</strong>
          <p class="small" style="margin:6px auto 12px;max-width:400px">Jalankan <strong>Jalankan Jack Analyst.bat</strong> dengan internet aktif lalu klik <strong>Refresh Live</strong>, atau input pertandingan secara manual.</p>
          <button class="btn btn-primary btn-sm" data-view="create">+ Input Laga Manual</button>
        </div>
      `;
      return;
    }
    const sorted = [...state.matches].sort((a, b) => (b.pick.confidence + b.pick.probPct * 0.35) - (a.pick.confidence + a.pick.probPct * 0.35));

    grid.innerHTML = sorted.slice(0, 6).map((m, idx) => {
      const sel = isInSlip(m.id, m.pick.type);
      return `
        <div class="top-pick-card">
          <div class="flex-between">
            <div class="flex-row gap-8">
              <span class="rank-badge">${idx + 1}</span>
              <div>
                <div style="font-size:0.74rem;color:var(--text-secondary)">${SPORT_EMOJI[m.sport]} ${esc(m.league)}</div>
                <div style="font-size:0.72rem;color:var(--text-muted)">${esc(m.timeLabel)}</div>
              </div>
            </div>
            <span class="risk-badge ${esc(m.pick.risk)}">${esc(m.pick.risk)}</span>
          </div>

          <div style="font-size:1.02rem;font-weight:800">${esc(m.home.name)} <span class="muted-text" style="font-weight:500">vs</span> ${esc(m.away.name)}</div>

          <div class="pick-highlight-box">
            <div class="pick-highlight-title">★ ${esc(m.pick.selection)}</div>
            <div class="pick-highlight-meta">
              <span>Odds Ref: <strong>${m.pick.odds.toFixed(2)}</strong></span>
              <span>Peluang: <strong>${m.pick.probPct}%</strong></span>
              <span>Confidence: <strong class="accent-green">${m.pick.confidence}%</strong></span>
            </div>
          </div>

          <p class="muted-text small" style="margin:0;line-height:1.45">${esc(m.summary)}</p>

          <div class="flex-row gap-8" style="margin-top:auto">
            <button class="btn btn-ghost btn-sm" style="flex:1" data-action="detail" data-id="${esc(m.id)}">Detail</button>
            <button class="btn btn-whatsapp btn-sm" data-action="share-single" data-id="${esc(m.id)}">Salin WA</button>
            <button class="btn ${sel ? 'btn-outline' : 'btn-primary'} btn-sm" data-action="add-pick" data-id="${esc(m.id)}">${sel ? 'Di Slip ✓' : '+ Slip'}</button>
          </div>
        </div>
      `;
    }).join('');
  }

  // ================= DETAIL MODAL =================
  function openMatchDetail(matchId) {
    const m = state.matches.find((item) => item.id === matchId);
    if (!m) return;

    document.getElementById('detailModalLeague').textContent = `${SPORT_EMOJI[m.sport]} ${m.league} • ${m.timeLabel}`;
    document.getElementById('detailModalTitle').textContent = `${m.home.name} vs ${m.away.name}`;

    const labels = m.home.statLabels || {
      primary: 'xG / Laga',
      secondary: 'Gol / Laga',
      third: 'Kebobolan / Laga',
      fourth: 'Clean Sheet %',
    };

    const statsRows = [
      { label: labels.primary, h: m.home.xg, a: m.away.xg },
      { label: labels.secondary, h: m.home.goalsFor, a: m.away.goalsFor },
      { label: labels.third, h: m.home.goalsAgainst, a: m.away.goalsAgainst, invert: true },
      { label: labels.fourth, h: m.home.cleanSheetPct, a: m.away.cleanSheetPct },
    ];

    const statBarsHtml = statsRows.map((row) => {
      const sum = (Number(row.h) + Number(row.a)) || 1;
      const hPct = Math.round((Number(row.h) / sum) * 100);
      const aPct = 100 - hPct;
      return `
        <div class="stat-compare-row">
          <div class="stat-compare-labels">
            <strong>${row.h}</strong>
            <span class="muted-text">${esc(row.label)}</span>
            <strong>${row.a}</strong>
          </div>
          <div class="stat-compare-bar">
            <div class="bar-home"><span style="width:${hPct}%"></span></div>
            <div class="bar-away"><span style="width:${aPct}%"></span></div>
          </div>
        </div>
      `;
    }).join('');

    let poissonSnippet = '';
    if (m.sport === 'football') {
      const p = EdgeMath.analyzePoisson(m.home.xg, m.away.xg);
      poissonSnippet = `
        <div class="panel-card mt-12" style="background:rgba(7,20,35,0.7)">
          <div class="flex-between mb-10">
            <h4 class="card-title mb-0">Proyeksi Model Poisson (Otomatis dari xG)</h4>
            <button class="btn btn-outline btn-sm" id="btnOpenInPoisson" data-id="${esc(m.id)}">Buka di Kalkulator</button>
          </div>
          <div class="score-chips">
            <div class="score-chip-box"><strong>${p.probs.homePct}%</strong><span>1 (${p.fairOdds.home})</span></div>
            <div class="score-chip-box"><strong>${p.probs.drawPct}%</strong><span>X (${p.fairOdds.draw})</span></div>
            <div class="score-chip-box"><strong>${p.probs.awayPct}%</strong><span>2 (${p.fairOdds.away})</span></div>
            <div class="score-chip-box"><strong>${p.probs.over25Pct}%</strong><span>Over 2.5</span></div>
            <div class="score-chip-box"><strong>${p.probs.bttsYesPct}%</strong><span>BTTS Ya</span></div>
          </div>
          <div class="muted-text small mt-12">Skor paling mungkin: ${p.topScores.slice(0, 4).map((s) => `<strong>${s.score}</strong> (${s.pct}%)`).join(' • ')}</div>
        </div>
      `;
    }

    const altButtons = [];
    if (m.markets?.over25) altButtons.push({ type: 'O2.5', label: 'Over 2.5 Gol', odds: m.markets.over25, prob: Math.round((1 / m.markets.over25) * 95) });
    if (m.markets?.under25) altButtons.push({ type: 'U2.5', label: 'Under 2.5 Gol', odds: m.markets.under25, prob: Math.round((1 / m.markets.under25) * 95) });
    if (m.markets?.bttsYes) altButtons.push({ type: 'BTTS', label: 'BTTS — Ya', odds: m.markets.bttsYes, prob: Math.round((1 / m.markets.bttsYes) * 95) });
    if (m.markets?.bttsNo) altButtons.push({ type: 'BTTS-N', label: 'BTTS — Tidak', odds: m.markets.bttsNo, prob: Math.round((1 / m.markets.bttsNo) * 95) });

    const body = document.getElementById('detailModalBody');
    body.innerHTML = `
      <div class="detail-scoreboard">
        <div>
          ${teamCrest(m.home)}
          <div class="detail-team-name">${esc(m.home.name)}</div>
          <div class="form-pills" style="justify-content:center;margin-top:6px">${renderFormPills(m.home.form)}</div>
        </div>
        <div>
          <div class="detail-center-score">${esc(m.score || m.pick.predictedScore)}</div>
          <div class="muted-text small">${m.score ? 'Skor Live' : 'Skor Proyeksi'}</div>
        </div>
        <div>
          ${teamCrest(m.away)}
          <div class="detail-team-name">${esc(m.away.name)}</div>
          <div class="form-pills" style="justify-content:center;margin-top:6px">${renderFormPills(m.away.form)}</div>
        </div>
      </div>

      <div class="pick-highlight-box mb-12">
        <div class="flex-between" style="flex-wrap:wrap;gap:6px">
          <div>
            <div class="muted-text small">Rekomendasi Paling Aman (Odds Tidak Receh)</div>
            <div class="pick-highlight-title">★ ${esc(m.pick.selection)} @ ${m.pick.odds.toFixed(2)}</div>
          </div>
          <div class="flex-row gap-6">
            ${m.pick.safetyTag ? `<span class="insight-pill strong">${esc(m.pick.safetyTag)}</span>` : ''}
            <span class="risk-badge ${esc(m.pick.risk)}">${esc(m.pick.risk)}</span>
          </div>
        </div>
        <div class="pick-highlight-meta">
          <span>Probabilitas: <strong>${m.pick.probPct}%</strong></span>
          <span>Ref Odds: <strong>${m.pick.odds.toFixed(2)}</strong></span>
          <span>Keyakinan: <strong class="accent-green">${m.pick.confidence}%</strong></span>
        </div>
        ${m.pick.recReason ? `<div class="muted-text small" style="margin-top:6px;line-height:1.4">💡 ${esc(m.pick.recReason)}</div>` : ''}
        ${(m.pick.alternatives && m.pick.alternatives.length) ? `
          <div class="alt-rec-wrap">
            <div class="alt-rec-title">Alternatif Pilihan Lainnya (klik untuk masuk ke Slip):</div>
            <div class="alt-rec-grid">
              ${m.pick.alternatives.map((alt) => `
                <button class="alt-rec-btn ${isInSlip(m.id, alt.code) ? 'selected' : ''}"
                  data-action="toggle-odd" data-id="${esc(m.id)}" data-type="${esc(alt.code)}"
                  data-label="${esc(alt.selection)}" data-odds="${alt.odds}" data-prob="${Math.round(alt.probPct)}">
                  <span class="alt-rec-tag">${esc(alt.altLabel || alt.safetyTag)}</span>
                  <strong>${esc(alt.code)}</strong>
                  <span>${alt.probPct}% · @${alt.odds.toFixed(2)}</span>
                </button>
              `).join('')}
            </div>
          </div>
        ` : ''}
      </div>

      <div class="panel-card ai-detail-card mb-12">
        <div class="flex-between" style="flex-wrap:wrap;gap:8px">
          <div>
            <strong style="color:#99f6e4;font-size:0.88rem">✨ Pengamatan Jack AI ${m.status === 'LIVE' ? 'Live' : 'Pre-Match'} <span class="ai-auto-badge">AUTO</span></strong>
            <div class="muted-text small">Otomatis mengamati form, klasemen, H2H, cedera/rotasi, lineup, media, ESPN Predictor &amp; pasar sebelum laga.</div>
          </div>
          <div class="flex-row gap-6">
            <button type="button" class="btn btn-outline btn-sm" id="btnRunMatchAi">↻ Segarkan AI</button>
            <button type="button" class="btn btn-primary btn-sm" id="btnAskMatchAi">Tanya AI</button>
          </div>
        </div>
        <div id="matchAiOutput"></div>
      </div>

      <div class="panel-card" style="background:rgba(7,20,35,0.55)">
        <h4 class="card-title">Ringkasan Taktis</h4>
        <p style="margin:0;font-size:0.88rem;line-height:1.55;color:var(--text-secondary)">${esc(m.summary)}</p>
        ${(m.pick.scoreRationale || (m.pick.scoreAlternatives && m.pick.scoreAlternatives.length)) ? `
          <div style="margin-top:10px;padding-top:10px;border-top:1px dashed rgba(203,213,225,0.14);font-size:0.8rem;color:var(--text-secondary)">
            <strong style="color:var(--cyan)">Proyeksi Skor ${esc(m.pick.predictedScore)}</strong>${m.pick.scoreRationale ? ` — ${esc(m.pick.scoreRationale)}` : ''}
            ${m.pick.scoreAlternatives && m.pick.scoreAlternatives.length ? `<div style="margin-top:4px">Alternatif realistis: ${m.pick.scoreAlternatives.map((a) => `<strong>${esc(a.score)}</strong> (${a.pct}%)`).join(' • ')}</div>` : ''}
          </div>
        ` : ''}
      </div>

      <div class="panel-card mt-12" style="background:rgba(7,20,35,0.55)">
        <h4 class="card-title">Faktor Kunci</h4>
        <div class="factor-list">
          ${(m.keyFactors || []).map((f) => `
            <div class="factor-item">
              <span class="factor-dot ${esc(f.type)}"></span>
              <span>${esc(f.text)}</span>
            </div>
          `).join('')}
        </div>
      </div>

      ${(() => {
        const bd = m.breakdown || EdgeMath.buildMatchBreakdown({
          homeName: m.home.name,
          awayName: m.away.name,
          sport: m.sport,
          hasDraw: m.hasDraw,
          homeRecord: m.home.record || '',
          awayRecord: m.away.record || '',
          homeXg: m.home.xg,
          awayXg: m.away.xg,
          pHome: getImpliedPct(m, 'home'),
          pDraw: m.hasDraw ? getImpliedPct(m, 'draw') : 0,
          pAway: getImpliedPct(m, 'away'),
          poisson: (m.sport === 'football' || m.sport === 'hockey') ? EdgeMath.analyzePoisson(m.home.xg, m.away.xg) : null,
          status: m.status,
          score: m.score,
        });
        return `
          <div class="panel-card mt-12" style="background:rgba(9,13,18,0.6)">
            <h4 class="card-title">Analisis Skenario Menang / Seri / Kalah</h4>
            <div class="breakdown-grid">
              <div class="breakdown-card home">
                <div class="breakdown-head">
                  <span>Kenapa ${esc(m.home.name)} Menang</span>
                  <span class="breakdown-pct">${getImpliedPct(m, 'home')}%</span>
                </div>
                <p>${esc(bd.homeWin)}</p>
              </div>
              ${bd.draw ? `
                <div class="breakdown-card draw">
                  <div class="breakdown-head">
                    <span>Kenapa Bisa Seri (Draw)</span>
                    <span class="breakdown-pct">${getImpliedPct(m, 'draw')}%</span>
                  </div>
                  <p>${esc(bd.draw)}</p>
                </div>
              ` : ''}
              <div class="breakdown-card away">
                <div class="breakdown-head">
                  <span>Kenapa ${esc(m.away.name)} Menang / ${esc(m.home.name)} Kalah</span>
                  <span class="breakdown-pct">${getImpliedPct(m, 'away')}%</span>
                </div>
                <p>${esc(bd.awayWin)}</p>
              </div>
            </div>
          </div>

          ${(bd.overUnder || bd.btts) ? `
            <div class="panel-card mt-12" style="background:rgba(9,13,18,0.6)">
              <h4 class="card-title">Analisis Gol: Over / Under 2.5 & BTTS</h4>
              <div class="breakdown-grid">
                ${bd.overUnder ? `
                  <div class="breakdown-card over">
                    <div class="breakdown-head">
                      <span>${esc(bd.overUnder.verdict)}</span>
                      <span class="breakdown-pct">${bd.overUnder.pct}%</span>
                    </div>
                    <p>${esc(bd.overUnder.reason)}</p>
                  </div>
                ` : ''}
                ${bd.btts ? `
                  <div class="breakdown-card btts">
                    <div class="breakdown-head">
                      <span>${esc(bd.btts.verdict)}</span>
                      <span class="breakdown-pct">${bd.btts.pct}%</span>
                    </div>
                    <p>${esc(bd.btts.reason)}</p>
                  </div>
                ` : ''}
              </div>
            </div>
          ` : ''}
        `;
      })()}

      <div class="panel-card mt-12" style="background:rgba(7,20,35,0.55)">
        <div class="flex-between mb-10">
          <h4 class="card-title mb-0">Perbandingan Statistik & Kekuatan Tim</h4>
          ${m.modelBasis ? `<span class="model-basis-tag">${esc(m.modelBasis)}</span>` : ''}
        </div>
        ${(m.home.rank || m.away.rank) ? `
          <div class="muted-text small mb-10">
            Klasemen Asli: <strong>${esc(m.home.name)} #${m.home.rank || '-'}</strong>${m.home.points !== null && m.home.points !== undefined ? ` (${m.home.points} poin, ${m.home.gamesPlayed || 0} laga)` : ''}
            &nbsp;vs&nbsp;
            <strong>${esc(m.away.name)} #${m.away.rank || '-'}</strong>${m.away.points !== null && m.away.points !== undefined ? ` (${m.away.points} poin, ${m.away.gamesPlayed || 0} laga)` : ''}
          </div>
        ` : ''}
        ${m.atkDef ? `
          <div class="ou-btts-row mb-10">
            <span class="insight-pill strong">Attack ${esc(m.home.code)}: ${m.atkDef.homeAtk}x</span>
            <span class="insight-pill good">Defense ${esc(m.home.code)}: ${m.atkDef.homeDef}x</span>
            <span class="insight-pill strong">Attack ${esc(m.away.code)}: ${m.atkDef.awayAtk}x</span>
            <span class="insight-pill good">Defense ${esc(m.away.code)}: ${m.atkDef.awayDef}x</span>
            ${m.leagueAvg ? `<span class="insight-pill">Rata-rata Liga: ${m.leagueAvg}</span>` : ''}
          </div>
        ` : ''}
        ${statBarsHtml}
      </div>

      <div class="panel-card mt-12 weakness-panel" id="weaknessPanel">
        <div class="flex-between mb-10" style="flex-wrap:wrap;gap:8px">
          <div>
            <h4 class="card-title mb-0">Faktor Pelemahan Tim (Otomatis)</h4>
            <div class="muted-text small">Dihitung otomatis dari laporan cedera, skorsing/akumulasi kartu, kartu merah, jadwal padat, dan berita media (rotasi/tim pelapis).</div>
          </div>
          <span class="insight-pill ${m.weaknessMeta ? 'strong' : 'neutral'}" id="weaknessStatusTag">
            ${m.weaknessMeta ? (m.weaknessMeta.source === 'auto' ? '⚡ Auto-Aktif (ESPN + Media)' : 'Koreksi Manual') : '⟳ Menunggu / Skuad Fit'}
          </span>
        </div>
        ${(() => {
          const ov = state.weaknessOverrides[m.id] || { home: {}, away: {} };
          const h = ov.home || {};
          const a = ov.away || {};
          const hMeta = m.weaknessMeta?.home || { penaltyPct: 0, label: 'Skuad Fit', level: 'solid', reasons: [] };
          const aMeta = m.weaknessMeta?.away || { penaltyPct: 0, label: 'Skuad Fit', level: 'solid', reasons: [] };
          return `
            <div class="weakness-grid">
              <div class="weakness-team-box">
                <div class="flex-between mb-10">
                  <div class="weakness-team-title mb-0">${esc(m.home.name)} <span class="muted-text small">(Home)</span></div>
                  <span class="wk-pill ${esc(hMeta.level)}">${hMeta.penaltyPct > 0 ? `-${hMeta.penaltyPct}%` : 'Fit'}</span>
                </div>
                <div class="wk-chips">
                  <span>🏥 Cedera: <strong>${Number(h.injuries) || 0}</strong></span>
                  <span>🟥 Skors/Kartu: <strong>${Number(h.suspensions) || 0}</strong></span>
                  <span>🟨 Diragukan: <strong>${Number(h.doubtful) || 0}</strong></span>
                  <span>⛔ Merah Live: <strong>${Number(h.redCards) || 0}</strong></span>
                </div>
                <div class="wk-flags">
                  ${h.fatigued ? `<span class="media-sig crisis">😫 Jadwal Padat${h.restDays ? ` (${h.restDays} hr)` : ''}</span>` : ''}
                  ${h.rotation ? `<span class="media-sig rotation">🔄 Rotasi / Tim Pelapis</span>` : ''}
                  ${h.badForm ? `<span class="media-sig suspension">📉 Krisis / Form Turun</span>` : ''}
                  ${(!h.fatigued && !h.rotation && !h.badForm && !hMeta.penaltyPct) ? `<span class="muted-text small">Tidak ada faktor pelemahan terdeteksi.</span>` : ''}
                </div>
              </div>

              <div class="weakness-team-box away">
                <div class="flex-between mb-10">
                  <div class="weakness-team-title mb-0">${esc(m.away.name)} <span class="muted-text small">(Away)</span></div>
                  <span class="wk-pill ${esc(aMeta.level)}">${aMeta.penaltyPct > 0 ? `-${aMeta.penaltyPct}%` : 'Fit'}</span>
                </div>
                <div class="wk-chips">
                  <span>🏥 Cedera: <strong>${Number(a.injuries) || 0}</strong></span>
                  <span>🟥 Skors/Kartu: <strong>${Number(a.suspensions) || 0}</strong></span>
                  <span>🟨 Diragukan: <strong>${Number(a.doubtful) || 0}</strong></span>
                  <span>⛔ Merah Live: <strong>${Number(a.redCards) || 0}</strong></span>
                </div>
                <div class="wk-flags">
                  ${a.fatigued ? `<span class="media-sig crisis">😫 Jadwal Padat${a.restDays ? ` (${a.restDays} hr)` : ''}</span>` : ''}
                  ${a.rotation ? `<span class="media-sig rotation">🔄 Rotasi / Tim Pelapis</span>` : ''}
                  ${a.badForm ? `<span class="media-sig suspension">📉 Krisis / Form Turun</span>` : ''}
                  ${(!a.fatigued && !a.rotation && !a.badForm && !aMeta.penaltyPct) ? `<span class="muted-text small">Tidak ada faktor pelemahan terdeteksi.</span>` : ''}
                </div>
              </div>
            </div>

            <details class="wk-manual-details mt-12">
              <summary>Koreksi manual (opsional — jika ada info baru yang belum masuk media)</summary>
              <div class="weakness-grid mt-12">
                <div class="weakness-team-box">
                  <div class="weakness-team-title">${esc(m.home.name)}</div>
                  <div class="weakness-fields">
                    <label>Cedera Inti <input type="number" min="0" max="8" value="${Number(h.injuries) || 0}" id="wkHInj" class="form-control form-control-sm" /></label>
                    <label>Skors / Akum. Kartu <input type="number" min="0" max="6" value="${Number(h.suspensions) || 0}" id="wkHSus" class="form-control form-control-sm" /></label>
                    <label>Diragukan Tampil <input type="number" min="0" max="6" value="${Number(h.doubtful) || 0}" id="wkHDbt" class="form-control form-control-sm" /></label>
                    <label>Kartu Merah Live <input type="number" min="0" max="3" value="${Number(h.redCards) || 0}" id="wkHRed" class="form-control form-control-sm" /></label>
                  </div>
                  <div class="weakness-checks">
                    <label><input type="checkbox" id="wkHFat" ${h.fatigued ? 'checked' : ''} /> Jadwal padat / lelah</label>
                    <label><input type="checkbox" id="wkHRot" ${h.rotation ? 'checked' : ''} /> Rotasi / tim pelapis</label>
                    <label><input type="checkbox" id="wkHBad" ${h.badForm ? 'checked' : ''} /> Krisis / form turun</label>
                  </div>
                </div>
                <div class="weakness-team-box away">
                  <div class="weakness-team-title">${esc(m.away.name)}</div>
                  <div class="weakness-fields">
                    <label>Cedera Inti <input type="number" min="0" max="8" value="${Number(a.injuries) || 0}" id="wkAInj" class="form-control form-control-sm" /></label>
                    <label>Skors / Akum. Kartu <input type="number" min="0" max="6" value="${Number(a.suspensions) || 0}" id="wkASus" class="form-control form-control-sm" /></label>
                    <label>Diragukan Tampil <input type="number" min="0" max="6" value="${Number(a.doubtful) || 0}" id="wkADbt" class="form-control form-control-sm" /></label>
                    <label>Kartu Merah Live <input type="number" min="0" max="3" value="${Number(a.redCards) || 0}" id="wkARed" class="form-control form-control-sm" /></label>
                  </div>
                  <div class="weakness-checks">
                    <label><input type="checkbox" id="wkAFat" ${a.fatigued ? 'checked' : ''} /> Jadwal padat / lelah</label>
                    <label><input type="checkbox" id="wkARot" ${a.rotation ? 'checked' : ''} /> Rotasi / tim pelapis</label>
                    <label><input type="checkbox" id="wkABad" ${a.badForm ? 'checked' : ''} /> Krisis / form turun</label>
                  </div>
                </div>
              </div>
              <div class="flex-row gap-8 mt-12" style="flex-wrap:wrap">
                <button class="btn btn-primary btn-sm" id="btnApplyWeakness">Simpan Koreksi Manual</button>
                <button class="btn btn-danger-ghost btn-sm" id="btnResetWeakness">Kembalikan ke Otomatis</button>
              </div>
            </details>
          `;
        })()}
      </div>

      <div id="liveDeepSummarySlot">
        ${m.eventId ? `<div class="panel-card mt-12 muted-text small" style="background:rgba(9,13,18,0.55)">⟳ Memuat data mendalam live (H2H, cedera, prediksi ESPN, & statistik boxscore)...</div>` : ''}
      </div>

      ${poissonSnippet}

      ${(m.h2h && m.h2h.length) ? `
        <div class="panel-card mt-12" style="background:rgba(7,20,35,0.55)">
          <h4 class="card-title">Head-to-Head Terakhir</h4>
          <table class="h2h-table">
            ${m.h2h.map((h) => `
              <tr>
                <td class="muted-text">${esc(h.date)}</td>
                <td>${esc(h.home)}</td>
                <td style="text-align:center;font-weight:800;color:var(--cyan)">${esc(h.score)}</td>
                <td style="text-align:right">${esc(h.away)}</td>
              </tr>
            `).join('')}
          </table>
        </div>
      ` : ''}

      ${altButtons.length ? `
        <div class="panel-card mt-12" style="background:rgba(7,20,35,0.55)">
          <h4 class="card-title">Opsi Pasar Statistik Lainnya</h4>
          <div class="alt-markets-grid">
            ${altButtons.map((b) => `
              <button class="odd-btn ${isInSlip(m.id, b.type) ? 'selected' : ''}"
                data-action="toggle-odd" data-id="${esc(m.id)}" data-type="${esc(b.type)}"
                data-label="${esc(b.label)}" data-odds="${b.odds}" data-prob="${b.prob}">
                <span class="odd-lbl">${esc(b.label)}</span>
                <span class="odd-val">${b.odds.toFixed(2)}</span>
                <span class="odd-prob">Est. ${b.prob}%</span>
              </button>
            `).join('')}
          </div>
        </div>
      ` : ''}

      <div class="flex-row gap-8 mt-16">
        <button class="btn btn-primary" style="flex:1" data-action="add-pick" data-id="${esc(m.id)}">+ Masukkan Rekomendasi ke Slip</button>
        <button class="btn btn-whatsapp" data-action="share-single" data-id="${esc(m.id)}">Salin WA untuk Teman</button>
      </div>
    `;

    const poissonBtn = document.getElementById('btnOpenInPoisson');
    if (poissonBtn) {
      poissonBtn.addEventListener('click', () => {
        document.getElementById('detailModal').classList.add('hidden');
        switchView('calculator');
        document.getElementById('poissonHomeName').value = m.home.name;
        document.getElementById('poissonAwayName').value = m.away.name;
        document.getElementById('poissonHomeXg').value = m.home.xg;
        document.getElementById('poissonAwayXg').value = m.away.xg;
        runPoissonCalc();
      });
    }

    const applyWkBtn = document.getElementById('btnApplyWeakness');
    if (applyWkBtn) {
      applyWkBtn.addEventListener('click', () => {
        const homeF = {
          injuries: Number(document.getElementById('wkHInj').value) || 0,
          suspensions: Number(document.getElementById('wkHSus').value) || 0,
          doubtful: Number(document.getElementById('wkHDbt').value) || 0,
          redCards: Number(document.getElementById('wkHRed').value) || 0,
          fatigued: document.getElementById('wkHFat').checked,
          rotation: document.getElementById('wkHRot').checked,
          badForm: document.getElementById('wkHBad').checked,
        };
        const awayF = {
          injuries: Number(document.getElementById('wkAInj').value) || 0,
          suspensions: Number(document.getElementById('wkASus').value) || 0,
          doubtful: Number(document.getElementById('wkADbt').value) || 0,
          redCards: Number(document.getElementById('wkARed').value) || 0,
          fatigued: document.getElementById('wkAFat').checked,
          rotation: document.getElementById('wkARot').checked,
          badForm: document.getElementById('wkABad').checked,
        };
        state.weaknessOverrides[m.id] = { home: homeF, away: awayF, source: 'manual' };
        saveJSON(STORAGE_KEYS.weakness, state.weaknessOverrides);
        applySavedWeaknessToMatch(m);
        renderAll();
        openMatchDetail(m.id);
        toast('Prediksi dihitung ulang dengan faktor pelemahan!');
      });
    }

    const resetWkBtn = document.getElementById('btnResetWeakness');
    if (resetWkBtn) {
      resetWkBtn.addEventListener('click', () => {
        delete state.weaknessOverrides[m.id];
        saveJSON(STORAGE_KEYS.weakness, state.weaknessOverrides);
        if (m.baseHomeXg !== undefined) m.home.xg = m.baseHomeXg;
        if (m.baseAwayXg !== undefined) m.away.xg = m.baseAwayXg;
        delete m.weaknessMeta;
        loadLiveMatches(false, true);
        openMatchDetail(m.id);
        toast('Faktor pelemahan direset');
      });
    }

    // AI Assistant actions — jalankan pengamatan AI Pre-Match/Live secara otomatis saat modal dibuka
    const btnRunMatchAi = document.getElementById('btnRunMatchAi');
    if (btnRunMatchAi) {
      btnRunMatchAi.addEventListener('click', () => requestMatchAiAnalysis(m, true));
    }
    const btnAskMatchAi = document.getElementById('btnAskMatchAi');
    if (btnAskMatchAi) {
      btnAskMatchAi.addEventListener('click', () => {
        state.aiFocusMatchId = m.id;
        document.getElementById('detailModal').classList.add('hidden');
        switchView('ai');
        const sel = document.getElementById('aiMatchSelect');
        if (sel) sel.value = m.id;
        const inp = document.getElementById('aiChatInput');
        if (inp) inp.focus();
      });
    }

    document.getElementById('detailModal').classList.remove('hidden');
    requestMatchAiAnalysis(m, false);

    // Muat data mendalam real-time dari /api/summary (H2H, Cedera, Predictor ESPN, Boxscore)
    if (m.eventId && m.leaguePath && typeof window.JackLive?.fetchMatchSummary === 'function') {
      window.JackLive.fetchMatchSummary(m).then((sum) => {
        const slot = document.getElementById('liveDeepSummarySlot');
        if (!slot) return;
        if (!sum) {
          slot.innerHTML = '';
          return;
        }
        m._summaryData = sum;
        const parts = [];
        if (sum.predictor && (sum.predictor.homePct !== null || sum.predictor.awayPct !== null)) {
          parts.push(`
            <div class="panel-card mt-12" style="background:rgba(9,13,18,0.6)">
              <h4 class="card-title">Pembanding: ESPN Win Predictor</h4>
              <div class="ou-btts-row">
                ${sum.predictor.homePct !== null ? `<span class="insight-pill strong">${esc(m.home.name)}: ${sum.predictor.homePct.toFixed(1)}%</span>` : ''}
                ${sum.predictor.awayPct !== null ? `<span class="insight-pill good">${esc(m.away.name)}: ${sum.predictor.awayPct.toFixed(1)}%</span>` : ''}
              </div>
            </div>
          `);
        }
        if (sum.market && (sum.market.overUnder !== null || sum.market.details)) {
          parts.push(`
            <div class="panel-card mt-12" style="background:rgba(9,13,18,0.6)">
              <h4 class="card-title">Line Pasar Konsensus (${esc(sum.market.provider || 'ESPN')})</h4>
              <div class="ou-btts-row">
                ${sum.market.details ? `<span class="insight-pill">${esc(sum.market.details)}</span>` : ''}
                ${sum.market.overUnder !== null && sum.market.overUnder !== undefined ? `<span class="insight-pill neutral">O/U Line: ${esc(sum.market.overUnder)}</span>` : ''}
              </div>
            </div>
          `);
        }
        if (sum.liveStats && m.status === 'LIVE') {
          const prevSig = JSON.stringify(m.liveStats || null);
          const nextSig = JSON.stringify(sum.liveStats);
          m.liveStats = sum.liveStats;
          if (prevSig !== nextSig) scheduleRenderMatches();
        }
        if (sum.boxStats && sum.boxStats.length) {
          parts.push(`
            <div class="panel-card mt-12" style="background:rgba(9,13,18,0.6)">
              <h4 class="card-title">Statistik Laga Real-Time (Boxscore)</h4>
              <table class="h2h-table">
                ${sum.boxStats.map((r) => `
                  <tr>
                    <td style="font-weight:800;color:var(--green)">${esc(r.home)}</td>
                    <td class="muted-text" style="text-align:center">${esc(r.label)}</td>
                    <td style="text-align:right;font-weight:800;color:var(--cyan)">${esc(r.away)}</td>
                  </tr>
                `).join('')}
              </table>
            </div>
          `);
        }
        if (sum.injuries && sum.injuries.length) {
          parts.push(`
            <div class="panel-card mt-12" style="background:rgba(9,13,18,0.6)">
              <h4 class="card-title">Laporan Resmi Pemain Cedera, Skorsing & Akumulasi Kartu</h4>
              <div class="breakdown-grid">
                ${sum.injuries.map((grp) => `
                  <div class="breakdown-card away">
                    <div class="breakdown-head"><span>${esc(grp.team)}</span><span class="breakdown-pct">${grp.players.length}</span></div>
                    <p>${grp.players.map((p) => {
                      const tag = p.category === 'suspension' ? '🟥 Skors/Kartu' : p.category === 'doubtful' ? '🟨 Diragukan' : '🏥 Cedera';
                      const extra = p.comment ? ` — ${esc(p.comment)}` : '';
                      return `<strong>${esc(p.name)}</strong> [${tag}: ${esc(p.status || p.type || 'Absen')}${extra}]`;
                    }).join(' • ')}</p>
                  </div>
                `).join('')}
              </div>
            </div>
          `);
        }

        // Susunan Pemain / Starting XI & Formasi Resmi (bila sudah diumumkan tim)
        if (sum.lineups && (sum.lineups.home || sum.lineups.away)) {
          parts.push(`
            <div class="panel-card mt-12" style="background:rgba(9,13,18,0.6)">
              <h4 class="card-title">Susunan Pemain Resmi (Starting XI)</h4>
              <div class="breakdown-grid">
                ${sum.lineups.home ? `
                  <div class="breakdown-card home">
                    <div class="breakdown-head"><span>${esc(m.home.name)}</span><span class="breakdown-pct">${esc(sum.lineups.home.formation || 'XI')}</span></div>
                    <p>${sum.lineups.home.starters.map((p) => `<strong>${esc(p.name)}</strong>${p.pos ? ` (${esc(p.pos)})` : ''}`).join(' • ')}</p>
                  </div>
                ` : ''}
                ${sum.lineups.away ? `
                  <div class="breakdown-card away">
                    <div class="breakdown-head"><span>${esc(m.away.name)}</span><span class="breakdown-pct">${esc(sum.lineups.away.formation || 'XI')}</span></div>
                    <p>${sum.lineups.away.starters.map((p) => `<strong>${esc(p.name)}</strong>${p.pos ? ` (${esc(p.pos)})` : ''}`).join(' • ')}</p>
                  </div>
                ` : ''}
              </div>
            </div>
          `);
        }

        // Intelijen Berita Media Otomatis (deteksi rotasi/tim pelapis, cedera, skorsing, krisis)
        if (sum.media && sum.media.length) {
          const sigLabel = (s) => {
            if (s === 'rotation') return '<span class="media-sig rotation">🔄 Rotasi / Tim Pelapis</span>';
            if (s === 'suspension') return '<span class="media-sig suspension">🟥 Skorsing / Kartu</span>';
            if (s === 'injury') return '<span class="media-sig injury">🏥 Cedera</span>';
            if (s === 'crisis') return '<span class="media-sig crisis">📉 Krisis / Form</span>';
            return '';
          };
          parts.push(`
            <div class="panel-card mt-12" style="background:rgba(9,13,18,0.6)">
              <div class="flex-between mb-10">
                <h4 class="card-title mb-0">Intelijen Berita Media Terbaru (Otomatis)</h4>
                <span class="model-basis-tag">GOOGLE NEWS RSS</span>
              </div>
              <div class="media-list">
                ${sum.media.map((n) => `
                  <div class="media-item">
                    <div class="media-sigs">${(n.signals || []).map(sigLabel).join('')}
                      <span class="media-target">${n.target === 'home' ? esc(m.home.code) : n.target === 'away' ? esc(m.away.code) : 'Laga'}</span>
                    </div>
                    <a href="${esc(n.link)}" target="_blank" rel="noopener noreferrer" class="media-title">${esc(n.title)}</a>
                    <div class="muted-text small">${esc(n.source)}${n.pubDate ? ` • ${esc(n.pubDate)}` : ''}</div>
                  </div>
                `).join('')}
              </div>
            </div>
          `);
        }

        // Deteksi otomatis & auto-apply ke prediksi bila belum ada override manual dari pengguna
        if (sum.weakness) {
          const wh = sum.weakness.home || {};
          const wa = sum.weakness.away || {};
          const hasAny = (wh.injuries || wh.suspensions || wh.doubtful || wh.redCards || wh.rotation || wh.badForm || (wh.restDays && wh.restDays <= 3) ||
            wa.injuries || wa.suspensions || wa.doubtful || wa.redCards || wa.rotation || wa.badForm || (wa.restDays && wa.restDays <= 3));
          if (hasAny) {
            const autoObj = {
              home: {
                injuries: wh.injuries || 0,
                suspensions: wh.suspensions || 0,
                doubtful: wh.doubtful || 0,
                redCards: wh.redCards || 0,
                restDays: wh.restDays ?? null,
                fatigued: wh.restDays !== null && wh.restDays !== undefined && wh.restDays <= 3,
                rotation: Boolean(wh.rotation),
                badForm: Boolean(wh.badForm),
              },
              away: {
                injuries: wa.injuries || 0,
                suspensions: wa.suspensions || 0,
                doubtful: wa.doubtful || 0,
                redCards: wa.redCards || 0,
                restDays: wa.restDays ?? null,
                fatigued: wa.restDays !== null && wa.restDays !== undefined && wa.restDays <= 3,
                rotation: Boolean(wa.rotation),
                badForm: Boolean(wa.badForm),
              },
              source: 'auto',
            };

            const existing = state.weaknessOverrides[m.id];
            const shouldAutoApply = !existing || existing.source === 'auto';
            const changed = shouldAutoApply && JSON.stringify(existing || {}) !== JSON.stringify(autoObj);

            parts.unshift(`
              <div class="panel-card mt-12" style="background:rgba(245,158,11,0.09);border-color:rgba(245,158,11,0.38)">
                <div class="flex-between" style="flex-wrap:wrap;gap:8px">
                  <div>
                    <strong style="color:#fcd34d;font-size:0.86rem">⚡ ${shouldAutoApply ? 'Otomatis Diterapkan ke Prediksi' : 'Terdeteksi dari ESPN & Media'}</strong>
                    <div class="muted-text small">
                      ${esc(m.home.name)}: ${wh.injuries || 0} cedera, ${wh.suspensions || 0} skors/kartu${wh.rotation ? ', <strong>ROTASI/PELAPIS</strong>' : ''}${wh.badForm ? ', krisis' : ''}${wh.redCards ? `, ${wh.redCards} merah` : ''}${wh.restDays ? `, istirahat ${wh.restDays} hr` : ''}
                      &nbsp;|&nbsp;
                      ${esc(m.away.name)}: ${wa.injuries || 0} cedera, ${wa.suspensions || 0} skors/kartu${wa.rotation ? ', <strong>ROTASI/PELAPIS</strong>' : ''}${wa.badForm ? ', krisis' : ''}${wa.redCards ? `, ${wa.redCards} merah` : ''}${wa.restDays ? `, istirahat ${wa.restDays} hr` : ''}
                    </div>
                  </div>
                  ${!shouldAutoApply ? `<button class="btn btn-primary btn-sm" id="btnAutoApplyEspnWeakness">Pakai Data Otomatis</button>` : `<span class="insight-pill strong">Auto-Aktif ✓</span>`}
                </div>
              </div>
            `);

            if (changed) {
              state.weaknessOverrides[m.id] = autoObj;
              saveJSON(STORAGE_KEYS.weakness, state.weaknessOverrides);
              applySavedWeaknessToMatch(m);
              renderAll();
              toast(`Otomatis disesuaikan dari ESPN & Media: ${m.home.name} vs ${m.away.name}`);
              // Segarkan header prediksi modal tanpa loop infinite (flag _autoRefreshed)
              if (!m._autoRefreshed) {
                m._autoRefreshed = true;
                openMatchDetail(m.id);
                return;
              }
            }
          }
        }
        if (sum.h2h && sum.h2h.length) {
          parts.push(`
            <div class="panel-card mt-12" style="background:rgba(9,13,18,0.6)">
              <h4 class="card-title">Head-to-Head Resmi Terakhir</h4>
              <table class="h2h-table">
                ${sum.h2h.map((h) => `
                  <tr>
                    <td class="muted-text">${esc(h.date)}</td>
                    <td>${esc(h.atVs)} ${esc(h.opponent)}</td>
                    <td style="text-align:right;font-weight:800;color:var(--cyan)">${esc(h.score)} ${h.result ? `(${esc(h.result)})` : ''}</td>
                  </tr>
                `).join('')}
              </table>
            </div>
          `);
        }
        slot.innerHTML = parts.join('');
        // Segarkan laporan Jack AI otomatis setelah H2H, cedera, lineup, media & ESPN Predictor selesai dimuat
        if (document.getElementById('matchAiOutput')) {
          requestMatchAiAnalysis(m, false);
        }
        const autoBtn = document.getElementById('btnAutoApplyEspnWeakness');
        if (autoBtn && sum.weakness) {
          autoBtn.addEventListener('click', () => {
            const wh = sum.weakness.home || {};
            const wa = sum.weakness.away || {};
            state.weaknessOverrides[m.id] = {
              home: {
                injuries: wh.injuries || 0,
                suspensions: wh.suspensions || 0,
                doubtful: wh.doubtful || 0,
                redCards: wh.redCards || 0,
                restDays: wh.restDays ?? null,
                fatigued: wh.restDays !== null && wh.restDays !== undefined && wh.restDays <= 3,
                rotation: Boolean(wh.rotation),
                badForm: Boolean(wh.badForm),
              },
              away: {
                injuries: wa.injuries || 0,
                suspensions: wa.suspensions || 0,
                doubtful: wa.doubtful || 0,
                redCards: wa.redCards || 0,
                restDays: wa.restDays ?? null,
                fatigued: wa.restDays !== null && wa.restDays !== undefined && wa.restDays <= 3,
                rotation: Boolean(wa.rotation),
                badForm: Boolean(wa.badForm),
              },
              source: 'auto',
            };
            saveJSON(STORAGE_KEYS.weakness, state.weaknessOverrides);
            applySavedWeaknessToMatch(m);
            renderAll();
            openMatchDetail(m.id);
            toast('Data otomatis ESPN & Media diterapkan!');
          });
        }
      });
    }
  }

  // ================= SLIP SARAN ANALIS =================
  function toggleSlipItem(item) {
    const idx = state.slip.findIndex((i) => i.matchId === item.matchId && i.type === item.type);
    if (idx >= 0) {
      state.slip.splice(idx, 1);
      toast('Pilihan dihapus dari Slip Saran');
    } else {
      // Hapus pilihan lain dari laga yang sama agar tidak bentrok
      state.slip = state.slip.filter((i) => i.matchId !== item.matchId);
      state.slip.push(item);
      toast(`Ditambahkan ke Slip Saran: ${item.label}`);
    }
    saveJSON(STORAGE_KEYS.slip, state.slip);
    renderSlip();
    renderMatches();
    if (state.activeView === 'toppicks') renderTopPicks();
  }

  function renderSlip() {
    const count = state.slip.length;
    document.getElementById('slipCountBadge').textContent = count;
    const navCnt = document.getElementById('navSlipCount');
    if (navCnt) navCnt.textContent = count;
    const mobCnt = document.getElementById('mobileSlipCount');
    if (mobCnt) mobCnt.textContent = count;

    const modeLabel = document.getElementById('slipModeLabel');
    modeLabel.textContent = count <= 1 ? 'Single Analisis' : `Paket Kombinasi ${count} Laga`;

    const sum = EdgeMath.summarizeSlip(state.slip);

    // Floating quick bar saat user berada di halaman selain Slip
    const floatBar = document.getElementById('floatingSlipBar');
    if (floatBar) {
      const showFloat = count > 0 && state.activeView !== 'slip';
      floatBar.classList.toggle('hidden', !showFloat);
      document.getElementById('floatingSlipCount').textContent = count;
      document.getElementById('floatingSlipTitle').textContent = count === 1 ? state.slip[0].matchName : `${count} Laga Dipilih di Slip Saran`;
      document.getElementById('floatingSlipMeta').textContent = `Rata-rata Keyakinan ${sum.avgConfidence}% • Peluang Gabung ${sum.combinedProbPct}%`;
    }

    const body = document.getElementById('slipItems');
    if (count === 0) {
      body.innerHTML = `
        <div class="empty-state">
          <div style="font-size:2rem;margin-bottom:8px">📋</div>
          <strong style="font-size:1.05rem;color:var(--text-main)">Slip Saran Analis Masih Kosong</strong>
          <p class="small" style="margin:6px auto 14px;max-width:380px">Pilih probabilitas pertandingan atau klik <strong>+ Slip</strong> di halaman Analisis Laga untuk merangkum saran lengkap buat temanmu.</p>
          <button class="btn btn-primary btn-sm" data-view="matches">Pilih Pertandingan</button>
        </div>
      `;
    } else {
      body.innerHTML = state.slip.map((item, idx) => {
        const matchObj = state.matches.find((m) => m.id === item.matchId);
        const tactic = matchObj ? matchObj.summary : '';
        const predScore = matchObj ? matchObj.pick.predictedScore : '';
        return `
          <article class="slip-card-lg">
            <div class="slip-card-lg-head">
              <div class="flex-row gap-8" style="align-items:flex-start">
                <span class="slip-card-num">${idx + 1}</span>
                <div>
                  <div class="slip-card-match">${esc(item.matchName)}</div>
                  <div class="slip-card-sub">${matchObj ? `${SPORT_EMOJI[matchObj.sport]} ` : ''}${esc(item.league)}${matchObj ? ` • ${esc(matchObj.timeLabel)}` : ''}${predScore ? ` • Proyeksi Skor ${esc(predScore)}` : ''}</div>
                </div>
              </div>
              <button class="btn btn-danger-ghost btn-sm" data-remove-idx="${idx}" title="Hapus dari Slip">Hapus</button>
            </div>

            <div class="slip-card-pick-box">
              <div class="slip-card-pick-name">★ ${esc(item.label)}</div>
              <div class="slip-card-metrics">
                <span>Peluang: <strong class="accent-cyan">${item.probPct}%</strong></span>
                <span>Confidence: <strong class="accent-green">${item.confidence}%</strong></span>
                <span>Indeks Ref: <strong>${Number(item.odds).toFixed(2)}</strong></span>
              </div>
            </div>

            ${tactic ? `<p class="muted-text small" style="margin:0;line-height:1.5">${esc(tactic)}</p>` : ''}

            <div class="form-group mb-0" style="margin-top:2px">
              <label class="small">Catatan khusus untuk laga ini (opsional)</label>
              <input type="text" class="form-control form-control-sm" data-slip-note-idx="${idx}" value="${esc(item.customNote || '')}" placeholder="cth. Tunggu lineup resmi sebelum kick-off..." />
            </div>
          </article>
        `;
      }).join('');
    }

    const sumEl = document.getElementById('slipSummary');
    sumEl.innerHTML = `
      <div class="slip-kpi-box">
        <div class="kpi-lbl">Jumlah Laga</div>
        <div class="kpi-val">${sum.count}</div>
      </div>
      <div class="slip-kpi-box">
        <div class="kpi-lbl">Avg Keyakinan</div>
        <div class="kpi-val accent-green">${sum.avgConfidence ? sum.avgConfidence + '%' : '-'}</div>
      </div>
      <div class="slip-kpi-box">
        <div class="kpi-lbl">Peluang Gabung</div>
        <div class="kpi-val accent-cyan">${sum.combinedProbPct ? sum.combinedProbPct + '%' : '-'}</div>
      </div>
      <div class="slip-kpi-box">
        <div class="kpi-lbl">Profil Risiko</div>
        <div class="kpi-val ${sum.riskLevel === 'high' ? 'accent-rose' : sum.riskLevel === 'medium' ? 'accent-amber' : 'accent-green'}" style="font-size:0.96rem;line-height:1.55">${sum.riskLabel}</div>
      </div>
      ${sum.count >= 3 ? `<div class="slip-warning-box">⚠️ Catatan statistik: Menggabungkan ${sum.count} laga sekaligus menurunkan peluang semua prediksi tepat menjadi <strong>${sum.combinedProbPct}%</strong>.</div>` : ''}
    `;

    const waPreview = document.getElementById('waPreviewBox');
    if (waPreview) {
      waPreview.textContent = count > 0 ? buildWhatsAppSlip() : 'Tambahkan minimal 1 pertandingan untuk melihat pratinjau pesan WhatsApp.';
    }
  }

  function buildWhatsAppSingle(m) {
    const bd = m.breakdown || EdgeMath.buildMatchBreakdown({
      homeName: m.home.name,
      awayName: m.away.name,
      sport: m.sport,
      hasDraw: m.hasDraw,
      homeRecord: m.home.record || '',
      awayRecord: m.away.record || '',
      homeXg: m.home.xg,
      awayXg: m.away.xg,
      pHome: getImpliedPct(m, 'home'),
      pDraw: m.hasDraw ? getImpliedPct(m, 'draw') : 0,
      pAway: getImpliedPct(m, 'away'),
      poisson: (m.sport === 'football' || m.sport === 'hockey') ? EdgeMath.analyzePoisson(m.home.xg, m.away.xg) : null,
      status: m.status,
      score: m.score,
    });
    const lines = [
      `📊 *ANALISIS PERTANDINGAN — JACK ANALYST*`,
      `🏆 ${m.league} | ${m.timeLabel}`,
      `⚔️ *${m.home.name} vs ${m.away.name}*`,
      ``,
      `✅ *Saran Utama:* ${m.pick.selection}`,
      `📈 Indeks Ref: ${m.pick.odds.toFixed(2)} | Peluang: ${m.pick.probPct}% | Conf: ${m.pick.confidence}% (${m.pick.risk})`,
      `🔮 Skor Proyeksi: ${m.pick.predictedScore}`,
      ``,
      `🟢 *Kenapa ${m.home.name} Menang:* ${bd.homeWin}`,
    ];
    if (bd.draw) lines.push(`⚪ *Kenapa Bisa Seri:* ${bd.draw}`);
    lines.push(`🔵 *Kenapa ${m.away.name} Menang:* ${bd.awayWin}`);
    if (bd.overUnder) lines.push(`⚽ *${bd.overUnder.verdict} (${bd.overUnder.pct}%):* ${bd.overUnder.reason}`);
    if (bd.btts) lines.push(`🎯 *${bd.btts.verdict} (${bd.btts.pct}%):* ${bd.btts.reason}`);
    if (m.pick.alternatives && m.pick.alternatives.length) {
      lines.push(`🔁 *Alternatif Pilihan:* ${m.pick.alternatives.map((a) => `${a.code} (${a.probPct}%, @${a.odds.toFixed(2)})`).join(' | ')}`);
    }
    if (m.weaknessMeta && (m.weaknessMeta.home.reasons.length || m.weaknessMeta.away.reasons.length)) {
      lines.push(``);
      lines.push(`⚠️ *Faktor Pelemahan Skuad:*`);
      if (m.weaknessMeta.home.reasons.length) lines.push(`• ${m.home.name}: ${m.weaknessMeta.home.reasons.join(', ')}`);
      if (m.weaknessMeta.away.reasons.length) lines.push(`• ${m.away.name}: ${m.weaknessMeta.away.reasons.join(', ')}`);
    }
    lines.push(``);
    lines.push(`_Catatan: Murni analisis statistik & edukasi, bukan ajakan taruhan uang asli._`);
    return lines.join('\n');
  }

  function buildWhatsAppSlip() {
    if (state.slip.length === 0) return '';
    const title = document.getElementById('slipTitleInput').value.trim() || 'Rekomendasi Analisis Pertandingan';
    const note = document.getElementById('slipNoteInput').value.trim();
    const sum = EdgeMath.summarizeSlip(state.slip);

    const lines = [
      `📊 *${title.toUpperCase()}*`,
      `_Disusun dengan Jack Analyst_`,
      `━━━━━━━━━━━━━━━━━━`,
    ];
    state.slip.forEach((item, i) => {
      lines.push(`${i + 1}. *${item.matchName}* (${item.league})`);
      lines.push(`   ➤ ${item.label} | Peluang ${item.probPct}% | Conf. ${item.confidence}% | Ref ${Number(item.odds).toFixed(2)}`);
      if (item.customNote) lines.push(`   💡 _${item.customNote}_`);
    });
    lines.push(`━━━━━━━━━━━━━━━━━━`);
    lines.push(`🎯 Rata-rata Confidence: *${sum.avgConfidence}%*`);
    lines.push(`📉 Peluang Gabungan: *${sum.combinedProbPct}%*`);
    lines.push(`🔢 Rasio Referensi: *${sum.combinedOdds.toFixed(2)}* (${sum.riskLabel})`);
    if (note) {
      lines.push(``);
      lines.push(`📝 *Catatan:* ${note}`);
    }
    lines.push(``);
    lines.push(`_Disclaimer: Analisis statistik untuk referensi diskusi & edukasi, bukan jaminan hasil._`);
    return lines.join('\n');
  }

  function saveSlipToHistory() {
    if (state.slip.length === 0) {
      toast('Tambahkan minimal 1 pertandingan ke Slip Saran');
      return;
    }
    const title = document.getElementById('slipTitleInput').value.trim() || (state.slip.length === 1 ? `Single — ${state.slip[0].matchName}` : `Paket Kombinasi ${state.slip.length} Laga`);
    const note = document.getElementById('slipNoteInput').value.trim();
    const sum = EdgeMath.summarizeSlip(state.slip);

    const entry = {
      id: `hist-${Date.now()}`,
      date: new Date().toISOString().slice(0, 10),
      title,
      items: state.slip.map((i) => ({
        match: i.matchName,
        selection: i.label,
        code: i.type || 'CUSTOM',
        odds: Number(i.odds),
        probPct: i.probPct,
      })),
      combinedOdds: sum.combinedOdds,
      avgConfidence: sum.avgConfidence,
      status: 'PENDING',
      note,
      isDemo: false,
    };

    state.history.unshift(entry);
    saveJSON(STORAGE_KEYS.history, state.history);
    toast('Tersimpan ke Rekam Jejak!');
    renderSidebar();
    if (state.activeView === 'history') renderHistoryView();
  }

  // ================= SHAREABLE PNG CARD GENERATOR =================
  function generateShareCard() {
    if (state.slip.length === 0) {
      toast('Isi minimal 1 laga di Slip Saran untuk membuat kartu!');
      return;
    }
    const canvas = document.getElementById('shareCardCanvas');
    const ctx = canvas.getContext('2d');
    const W = canvas.width;
    const itemCount = Math.min(state.slip.length, 6);
    const H = Math.max(660, 390 + itemCount * 96);
    canvas.height = H;

    // Background gradient (obsidian graphite + emerald)
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#132620');
    bg.addColorStop(0.55, '#0d141b');
    bg.addColorStop(1, '#080c11');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // Glow accent
    const rad = ctx.createRadialGradient(W - 80, 60, 10, W - 80, 60, 260);
    rad.addColorStop(0, 'rgba(16,185,129,0.24)');
    rad.addColorStop(1, 'rgba(16,185,129,0)');
    ctx.fillStyle = rad;
    ctx.fillRect(0, 0, W, H);

    // Border frame
    ctx.strokeStyle = 'rgba(16,185,129,0.38)';
    ctx.lineWidth = 3;
    roundRect(ctx, 20, 20, W - 40, H - 40, 22);
    ctx.stroke();

    // Header brand
    ctx.fillStyle = '#2dd4bf';
    ctx.font = 'bold 18px system-ui, sans-serif';
    ctx.fillText('JACK ANALYST • MATCH BRIEF CARD', 52, 74);

    const title = document.getElementById('slipTitleInput').value.trim() || 'Rekomendasi Analisis Pilihan';
    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 34px system-ui, sans-serif';
    ctx.fillText(title.slice(0, 28), 52, 120);

    const dateStr = new Date().toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    ctx.fillStyle = '#a1b0c2';
    ctx.font = '18px system-ui, sans-serif';
    ctx.fillText(dateStr, 52, 152);

    // Items
    let y = 192;
    state.slip.slice(0, 6).forEach((item, i) => {
      ctx.fillStyle = 'rgba(23,33,44,0.95)';
      roundRect(ctx, 48, y, W - 96, 80, 14);
      ctx.fill();
      ctx.strokeStyle = 'rgba(203,213,225,0.14)';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.fillStyle = '#a1b0c2';
      ctx.font = '16px system-ui, sans-serif';
      ctx.fillText(`${i + 1}. ${item.league} • ${item.matchName}`.slice(0, 44), 68, y + 29);

      ctx.fillStyle = '#6ee7b7';
      ctx.font = 'bold 21px system-ui, sans-serif';
      ctx.fillText(`★ ${item.label}`.slice(0, 34), 68, y + 60);

      ctx.fillStyle = '#2dd4bf';
      ctx.textAlign = 'right';
      ctx.font = 'bold 22px system-ui, sans-serif';
      ctx.fillText(Number(item.odds).toFixed(2), W - 70, y + 36);
      ctx.fillStyle = '#cbd5e1';
      ctx.font = '14px system-ui, sans-serif';
      ctx.fillText(`Conf. ${item.confidence}%`, W - 70, y + 60);
      ctx.textAlign = 'left';
      y += 94;
    });

    // Summary box
    const sum = EdgeMath.summarizeSlip(state.slip);
    ctx.fillStyle = 'rgba(19,38,32,0.88)';
    roundRect(ctx, 48, y + 12, W - 96, 86, 14);
    ctx.fill();
    ctx.strokeStyle = 'rgba(16,185,129,0.42)';
    ctx.stroke();

    const cols = [
      { lbl: 'RATA-RATA CONF.', val: `${sum.avgConfidence}%`, col: '#10b981' },
      { lbl: 'PELUANG GABUNG', val: `${sum.combinedProbPct}%`, col: '#22d3ee' },
      { lbl: 'RASIO REF.', val: sum.combinedOdds.toFixed(2), col: '#f8fafc' },
    ];
    cols.forEach((c, idx) => {
      const cx = 148 + idx * 212;
      ctx.textAlign = 'center';
      ctx.fillStyle = '#9bb4ce';
      ctx.font = 'bold 13px system-ui, sans-serif';
      ctx.fillText(c.lbl, cx, y + 40);
      ctx.fillStyle = c.col;
      ctx.font = 'bold 28px system-ui, sans-serif';
      ctx.fillText(c.val, cx, y + 76);
    });
    ctx.textAlign = 'left';

    // Footer disclaimer
    ctx.fillStyle = '#6f8aa8';
    ctx.font = '14px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Murni analisis statistik & edukasi olahraga — bukan jaminan hasil atau judi uang asli.', W / 2, H - 42);
    ctx.textAlign = 'left';

    document.getElementById('cardModal').classList.remove('hidden');
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  // ================= CALCULATORS =================
  function populatePoissonPreset() {
    const sel = document.getElementById('poissonPreset');
    const football = state.matches.filter((m) => m.sport === 'football');
    sel.innerHTML = `<option value="">-- Pilih laga sepak bola --</option>` +
      football.map((m) => `<option value="${esc(m.id)}">${esc(m.home.name)} vs ${esc(m.away.name)} (${m.home.xg} / ${m.away.xg})</option>`).join('');
  }

  function runPoissonCalc() {
    const homeName = document.getElementById('poissonHomeName').value.trim() || 'Home';
    const awayName = document.getElementById('poissonAwayName').value.trim() || 'Away';
    const hXg = Number(document.getElementById('poissonHomeXg').value) || 1.5;
    const aXg = Number(document.getElementById('poissonAwayXg').value) || 1.2;

    const res = EdgeMath.analyzePoisson(hXg, aXg);
    const out = document.getElementById('poissonOutput');
    out.innerHTML = `
      <h3 class="card-title">Hasil Proyeksi: ${esc(homeName)} vs ${esc(awayName)}</h3>
      <div class="prob-bars">
        <div class="prob-bar-row">
          <span>${esc(homeName.slice(0, 12))} (1)</span>
          <div class="prob-track"><div class="prob-fill" style="width:${res.probs.homePct}%;background:#1a8fe3"></div></div>
          <strong class="tabular">${res.probs.homePct}% (${res.fairOdds.home})</strong>
        </div>
        <div class="prob-bar-row">
          <span>Seri (X)</span>
          <div class="prob-track"><div class="prob-fill" style="width:${res.probs.drawPct}%;background:#f59e0b"></div></div>
          <strong class="tabular">${res.probs.drawPct}% (${res.fairOdds.draw})</strong>
        </div>
        <div class="prob-bar-row">
          <span>${esc(awayName.slice(0, 12))} (2)</span>
          <div class="prob-track"><div class="prob-fill" style="width:${res.probs.awayPct}%;background:#22d3ee"></div></div>
          <strong class="tabular">${res.probs.awayPct}% (${res.fairOdds.away})</strong>
        </div>
        <div class="prob-bar-row">
          <span>Over 2.5 Gol</span>
          <div class="prob-track"><div class="prob-fill" style="width:${res.probs.over25Pct}%;background:#10b981"></div></div>
          <strong class="tabular">${res.probs.over25Pct}% (${res.fairOdds.over25})</strong>
        </div>
        <div class="prob-bar-row">
          <span>BTTS Ya</span>
          <div class="prob-track"><div class="prob-fill" style="width:${res.probs.bttsYesPct}%;background:#8b5cf6"></div></div>
          <strong class="tabular">${res.probs.bttsYesPct}% (${res.fairOdds.bttsYes})</strong>
        </div>
      </div>
      <div class="muted-text small" style="margin-top:8px">Double Chance: <strong>1X ${res.probs.dc1xPct}%</strong> • <strong>X2 ${res.probs.dcX2Pct}%</strong> • <strong>12 ${res.probs.dc12Pct}%</strong></div>
      <h4 class="card-title mt-12">Top 6 Skor Paling Mungkin</h4>
      <div class="score-chips">
        ${res.topScores.map((s) => `
          <div class="score-chip-box">
            <strong>${s.score}</strong>
            <span>${s.pct}%</span>
          </div>
        `).join('')}
      </div>
    `;

    // Matrix heatmap
    const maxP = Math.max(...res.matrix.flat());
    const matrixWrap = document.getElementById('poissonMatrixWrap');
    matrixWrap.innerHTML = `
      <div class="flex-between mb-10">
        <h3 class="card-title mb-0">Matriks Probabilitas Skor Exact (%)</h3>
        <span class="muted-text small">Baris = ${esc(homeName)}, Kolom = ${esc(awayName)}</span>
      </div>
      <div style="overflow-x:auto">
        <table class="matrix-table">
          <thead>
            <tr>
              <th>H \\ A</th>
              ${[0, 1, 2, 3, 4].map((a) => `<th>${a} Gol</th>`).join('')}
            </tr>
          </thead>
          <tbody>
            ${res.matrix.map((row, h) => `
              <tr>
                <th>${h} Gol</th>
                ${row.map((p) => {
                  const alpha = Math.max(0.06, Math.min(0.75, (p / (maxP || 1)) * 0.72));
                  return `<td style="background:rgba(34,211,238,${alpha.toFixed(2)});font-weight:${p > maxP * 0.6 ? '800' : '500'}">${(p * 100).toFixed(1)}%</td>`;
                }).join('')}
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  function runValueCalc() {
    const myProb = document.getElementById('valMyProb').value;
    const odds = document.getElementById('valMarketOdds').value;
    const res = EdgeMath.calculateValueEdge(myProb, odds);
    const out = document.getElementById('valueOutput');
    if (!res) {
      out.innerHTML = '<p class="muted-text">Masukkan angka odds desimal > 1.00.</p>';
      return;
    }
    out.innerHTML = `
      <h3 class="card-title">Evaluasi Value Edge</h3>
      <div class="verdict-box ${res.level}">${res.verdict} (Edge ${res.edgePct > 0 ? '+' : ''}${res.edgePct}%)</div>
      <div class="summary-row"><span class="muted-text">Probabilitas Implisit Pasar</span><strong class="tabular">${res.impliedPct}%</strong></div>
      <div class="summary-row"><span class="muted-text">Probabilitas Analisismu</span><strong class="tabular accent-cyan">${Number(myProb).toFixed(1)}%</strong></div>
      <div class="summary-row"><span class="muted-text">Fair Odds Versi Analisismu</span><strong class="tabular">${res.fairOdds}</strong></div>
      <div class="summary-row"><span class="muted-text">Expected Value (EV)</span><strong class="tabular ${res.evPct >= 0 ? 'accent-green' : 'accent-rose'}">${res.evPct > 0 ? '+' : ''}${res.evPct}%</strong></div>
      <div class="summary-row"><span class="muted-text">Indeks Quarter-Kelly (Edukasi)</span><strong class="tabular">${res.kellyQuarterPct}%</strong></div>
      <p class="muted-text small mt-12">Penjelasan: Jika estimasi probabilitasmu lebih tinggi dari peluang implisit pasar, pilihan memiliki <em>positive edge</em> secara teori statistik (bukan jaminan menang di satu laga).</p>
    `;
  }

  function runVigCalc() {
    const h = Number(document.getElementById('vigHome').value);
    const dRaw = document.getElementById('vigDraw').value.trim();
    const a = Number(document.getElementById('vigAway').value);
    const arr = dRaw ? [h, Number(dRaw), a] : [h, a];
    const labels = dRaw ? ['1 (Home)', 'X (Seri)', '2 (Away)'] : ['1 (Home)', '2 (Away)'];

    const res = EdgeMath.removeVig(arr);
    const out = document.getElementById('vigOutput');
    if (!res) {
      out.innerHTML = '<p class="muted-text">Masukkan minimal 2 nilai odds valid (> 1.00).</p>';
      return;
    }

    out.innerHTML = `
      <h3 class="card-title">Probabilitas Murni (Tanpa Margin)</h3>
      <div class="verdict-box ${res.marginPct > 7 ? 'avoid' : 'good'}">Margin Pasar (Overround): ${res.marginPct}% (Total ${res.overroundPct}%)</div>
      <div class="prob-bars">
        ${labels.map((lbl, idx) => `
          <div class="prob-bar-row">
            <span>${lbl}</span>
            <div class="prob-track"><div class="prob-fill" style="width:${res.fairProbsPct[idx]}%;background:${idx === 0 ? '#1a8fe3' : idx === 1 && dRaw ? '#f59e0b' : '#22d3ee'}"></div></div>
            <strong class="tabular">${res.fairProbsPct[idx]}% (${res.fairOdds[idx]})</strong>
          </div>
        `).join('')}
      </div>
      <p class="muted-text small">Angka di dalam kurung adalah <strong>Fair Odds</strong> sebenarnya tanpa margin bandar.</p>
    `;
  }

  // ================= TRACK RECORD / HISTORY =================
  function renderHistoryView() {
    const finished = state.history.filter((h) => h.status === 'WIN' || h.status === 'LOSS');
    const wins = finished.filter((h) => h.status === 'WIN').length;
    const losses = finished.filter((h) => h.status === 'LOSS').length;
    const pending = state.history.filter((h) => h.status === 'PENDING').length;
    const winRate = finished.length ? Math.round((wins / finished.length) * 100) : 0;
    const avgConf = state.history.length
      ? Math.round(state.history.reduce((s, h) => s + (h.avgConfidence || 0), 0) / state.history.length)
      : 0;

    document.getElementById('historyStatsGrid').innerHTML = `
      <div class="stat-card"><div class="kpi-val accent-green">${winRate}%</div><div class="kpi-lbl">Win Rate (${wins}/${finished.length})</div></div>
      <div class="stat-card"><div class="kpi-val accent-cyan">${wins}</div><div class="kpi-lbl">Prediksi Tepat</div></div>
      <div class="stat-card"><div class="kpi-val accent-rose">${losses}</div><div class="kpi-lbl">Meleset</div></div>
      <div class="stat-card"><div class="kpi-val accent-amber">${pending} / ${avgConf}%</div><div class="kpi-lbl">Pending / Avg Conf.</div></div>
    `;

    // Statistik Win Rate per jenis pilihan (M1, 1X, X2, 1X & TO 1.5, TO 2.5, BTTS Ya, dll.)
    const marketStatsEl = document.getElementById('marketStatsGrid');
    if (marketStatsEl) {
      const buckets = {};
      finished.forEach((h) => {
        const won = h.status === 'WIN';
        (h.items || []).forEach((it) => {
          const rawCode = it.code || (String(it.selection || '').includes('—') ? String(it.selection).split('—')[0].trim() : 'Lainnya');
          if (!buckets[rawCode]) buckets[rawCode] = { code: rawCode, total: 0, wins: 0 };
          buckets[rawCode].total++;
          if (won) buckets[rawCode].wins++;
        });
      });
      const rows = Object.values(buckets).sort((a, b) => (b.wins / b.total) - (a.wins / a.total) || b.total - a.total);
      if (rows.length === 0) {
        marketStatsEl.innerHTML = `<div class="muted-text small" style="grid-column:1 / -1">Tandai minimal 1 slip sebagai <strong>Benar</strong> atau <strong>Meleset</strong> untuk melihat akurasi tiap jenis pilihan (M1, 1X, TO 2.5, BTTS, dll.).</div>`;
      } else {
        marketStatsEl.innerHTML = rows.map((r) => {
          const pct = Math.round((r.wins / r.total) * 100);
          const col = pct >= 65 ? '#10b981' : pct >= 50 ? '#2dd4bf' : '#f43f5e';
          return `
            <div class="market-stat-card">
              <div class="market-stat-head">
                <span>${esc(r.code)}</span>
                <span class="tabular" style="color:${col}">${pct}%</span>
              </div>
              <div class="market-stat-bar"><div class="market-stat-fill" style="width:${pct}%;background:${col}"></div></div>
              <div class="muted-text small">${r.wins} benar dari ${r.total} laga</div>
            </div>
          `;
        }).join('');
      }
    }

    drawAccuracyChart();

    const listEl = document.getElementById('historyList');
    if (state.history.length === 0) {
      listEl.innerHTML = `<div class="empty-state">Belum ada rekam jejak. Simpan Slip Saran untuk mulai melacak akurasi!</div>`;
      return;
    }

    listEl.innerHTML = state.history.map((h) => `
      <div class="history-card ${esc(h.status)}">
        <div class="flex-between">
          <div>
            <strong style="font-size:0.95rem">${esc(h.title)}</strong>
            <div class="muted-text small">${esc(h.date)} • Rasio ${Number(h.combinedOdds).toFixed(2)} • Avg Conf. ${h.avgConfidence}%</div>
          </div>
          <span class="history-status ${esc(h.status)}">${h.status === 'WIN' ? 'BENAR' : h.status === 'LOSS' ? 'MELESET' : 'PENDING'}</span>
        </div>
        <div class="history-items">
          ${(h.items || []).map((i) => `
            <div class="history-item-row">
              <span>${esc(i.match)} — <strong>${esc(i.selection)}</strong></span>
              <span class="accent-cyan tabular">${Number(i.odds).toFixed(2)}</span>
            </div>
          `).join('')}
        </div>
        ${h.note ? `<div class="muted-text small mb-10">📝 ${esc(h.note)}</div>` : ''}
        <div class="flex-row gap-6" style="flex-wrap:wrap">
          <button class="btn btn-ghost btn-sm" data-hist-status="WIN" data-hist-id="${esc(h.id)}">Tandai Benar</button>
          <button class="btn btn-ghost btn-sm" data-hist-status="LOSS" data-hist-id="${esc(h.id)}">Tandai Meleset</button>
          <button class="btn btn-ghost btn-sm" data-hist-status="PENDING" data-hist-id="${esc(h.id)}">Pending</button>
          <button class="btn btn-danger-ghost btn-sm" style="margin-left:auto" data-hist-delete="${esc(h.id)}">Hapus</button>
        </div>
      </div>
    `).join('');
  }

  function drawAccuracyChart() {
    const canvas = document.getElementById('accuracyChart');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);

    const finished = [...state.history].reverse().filter((h) => h.status === 'WIN' || h.status === 'LOSS');
    const padL = 44, padR = 24, padT = 22, padB = 30;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    // Grid lines
    ctx.strokeStyle = 'rgba(148,190,232,0.12)';
    ctx.lineWidth = 1;
    [0, 25, 50, 75, 100].forEach((val) => {
      const y = padT + plotH - (val / 100) * plotH;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(W - padR, y);
      ctx.stroke();
      ctx.fillStyle = '#6f8aa8';
      ctx.font = '11px system-ui, sans-serif';
      ctx.fillText(`${val}%`, 6, y + 4);
    });

    if (finished.length === 0) {
      ctx.fillStyle = '#9bb4ce';
      ctx.font = '14px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Belum ada data slip selesai (Benar/Meleset)', W / 2, H / 2);
      ctx.textAlign = 'left';
      return;
    }

    let wins = 0;
    const points = finished.map((item, idx) => {
      if (item.status === 'WIN') wins++;
      const wr = (wins / (idx + 1)) * 100;
      const x = finished.length === 1 ? padL + plotW / 2 : padL + (idx / (finished.length - 1)) * plotW;
      const y = padT + plotH - (wr / 100) * plotH;
      return { x, y, wr: Math.round(wr), label: item.date.slice(5) };
    });

    // Line fill
    ctx.beginPath();
    ctx.moveTo(points[0].x, padT + plotH);
    points.forEach((p) => ctx.lineTo(p.x, p.y));
    ctx.lineTo(points[points.length - 1].x, padT + plotH);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
    grad.addColorStop(0, 'rgba(34,211,238,0.28)');
    grad.addColorStop(1, 'rgba(34,211,238,0)');
    ctx.fillStyle = grad;
    ctx.fill();

    // Line stroke
    ctx.beginPath();
    points.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.strokeStyle = '#22d3ee';
    ctx.lineWidth = 3;
    ctx.stroke();

    // Points
    points.forEach((p) => {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 5, 0, Math.PI * 2);
      ctx.fillStyle = '#0f2238';
      ctx.fill();
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 2.5;
      ctx.stroke();

      ctx.fillStyle = '#edf4fc';
      ctx.font = 'bold 11px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(`${p.wr}%`, p.x, p.y - 10);
      ctx.fillStyle = '#6f8aa8';
      ctx.font = '10px system-ui, sans-serif';
      ctx.fillText(p.label, p.x, H - 10);
    });
    ctx.textAlign = 'left';
  }

  // ================= CREATE CUSTOM MATCH =================
  function handleCreateMatch(e) {
    e.preventDefault();
    const sport = document.getElementById('cmSport').value;
    const league = document.getElementById('cmLeague').value.trim();
    const timeLabel = document.getElementById('cmTime').value.trim();
    const homeName = document.getElementById('cmHome').value.trim();
    const awayName = document.getElementById('cmAway').value.trim();
    const homeXg = Number(document.getElementById('cmHomeXg').value) || 1.6;
    const awayXg = Number(document.getElementById('cmAwayXg').value) || 1.2;
    const homeFormRaw = (document.getElementById('cmHomeForm').value || 'WDWDW').toUpperCase().replace(/[^WDL]/g, '').slice(0, 5);
    const awayFormRaw = (document.getElementById('cmAwayForm').value || 'LDWDL').toUpperCase().replace(/[^WDL]/g, '').slice(0, 5);
    const selection = document.getElementById('cmSelection').value.trim();
    const odds = Number(document.getElementById('cmOdds').value) || 1.85;
    const probInput = Number(document.getElementById('cmProb').value);
    const confidence = Math.max(1, Math.min(100, Number(document.getElementById('cmConfidence').value) || 75));
    const risk = document.getElementById('cmRisk').value;
    const predictedScore = document.getElementById('cmScore').value.trim() || '2 - 1';
    const summary = document.getElementById('cmSummary').value.trim() || `Analisis kustom untuk laga ${homeName} vs ${awayName} berdasarkan perbandingan performa & ekspektasi gol.`;

    const pModel = EdgeMath.analyzePoisson(homeXg, awayXg);
    const hasDraw = sport === 'football';
    const probPct = probInput >= 5 && probInput <= 95 ? probInput : Math.max(10, Math.min(90, Math.round(pModel.probs.homePct)));

    const newMatch = {
      id: `custom-${Date.now()}`,
      sport,
      league,
      country: 'Kustom',
      status: 'TODAY',
      clock: timeLabel,
      timeLabel,
      dayGroup: 'today',
      score: null,
      home: {
        name: homeName,
        code: homeName.replace(/\s+/g, '').slice(0, 3).toUpperCase(),
        color: '#2563eb',
        form: homeFormRaw.split('').length ? homeFormRaw.split('') : ['W', 'D', 'W'],
        xg: homeXg,
        goalsFor: homeXg,
        goalsAgainst: awayXg,
        possession: 52,
        shotsOnTarget: 5.0,
        cleanSheetPct: 38,
      },
      away: {
        name: awayName,
        code: awayName.replace(/\s+/g, '').slice(0, 3).toUpperCase(),
        color: '#0891b2',
        form: awayFormRaw.split('').length ? awayFormRaw.split('') : ['L', 'D', 'W'],
        xg: awayXg,
        goalsFor: awayXg,
        goalsAgainst: homeXg,
        possession: 48,
        shotsOnTarget: 4.2,
        cleanSheetPct: 30,
      },
      hasDraw,
      odds: {
        home: pModel.fairOdds.home || 1.9,
        draw: hasDraw ? pModel.fairOdds.draw : null,
        away: pModel.fairOdds.away || 2.1,
      },
      markets: hasDraw ? {
        over25: pModel.fairOdds.over25,
        under25: pModel.fairOdds.under25,
        bttsYes: pModel.fairOdds.bttsYes,
        bttsNo: pModel.fairOdds.bttsNo,
      } : {},
      pick: {
        selection,
        type: 'CUSTOM',
        odds,
        probPct,
        confidence,
        risk,
        predictedScore,
      },
      summary,
      breakdown: EdgeMath.buildMatchBreakdown({
        homeName,
        awayName,
        sport,
        hasDraw,
        homeXg,
        awayXg,
        pHome: Math.round(pModel.probs.homePct),
        pDraw: Math.round(pModel.probs.drawPct),
        pAway: Math.round(pModel.probs.awayPct),
        poisson: (sport === 'football' || sport === 'hockey') ? pModel : null,
      }),
      keyFactors: [
        { type: 'pos', text: `Rasio ekspektasi skor model: ${homeXg} vs ${awayXg}.` },
        { type: 'pos', text: `Form terakhir ${homeName}: ${homeFormRaw || 'N/A'} | ${awayName}: ${awayFormRaw || 'N/A'}.` },
      ],
      h2h: [],
      isFeatured: true,
    };

    state.customMatches.unshift(newMatch);
    saveJSON(STORAGE_KEYS.customMatches, state.customMatches);
    state.matches.unshift(newMatch);
    saveJSON(STORAGE_KEYS.matches, state.matches);

    // Otomatis tambahkan ke Slip Saran agar langsung siap dikirim
    toggleSlipItem({
      matchId: newMatch.id,
      matchName: `${newMatch.home.name} vs ${newMatch.away.name}`,
      league: newMatch.league,
      type: newMatch.pick.type,
      label: newMatch.pick.selection,
      odds: newMatch.pick.odds,
      probPct: newMatch.pick.probPct,
      confidence: newMatch.pick.confidence,
    });

    e.target.reset();
    document.getElementById('cmTime').value = 'Hari Ini • 21:00';
    document.getElementById('cmHomeXg').value = '1.95';
    document.getElementById('cmAwayXg').value = '1.20';
    document.getElementById('cmConfidence').value = '78';
    document.getElementById('cmScore').value = '2 - 1';

    toast('Analisis baru tersimpan & ditambahkan ke Slip Saran!');
    renderAll();
    switchView('matches');
  }

  // ================= EVENT DELEGATION =================
  function bindEvents() {
    // View navigation buttons
    document.addEventListener('click', (e) => {
      const viewBtn = e.target.closest('[data-view]');
      if (viewBtn) {
        e.preventDefault();
        switchView(viewBtn.dataset.view);
        return;
      }

      const sportBtn = e.target.closest('[data-sport]');
      if (sportBtn) {
        state.sportFilter = sportBtn.dataset.sport;
        state.leagueFilter = 'all';
        state.renderLimit = RENDER_STEP;
        renderSidebar();
        scheduleRenderMatches();
        return;
      }

      const timeBtn = e.target.closest('[data-time]');
      if (timeBtn) {
        state.timeFilter = timeBtn.dataset.time;
        state.dayFilter = 'all';
        state.renderLimit = RENDER_STEP;
        renderSidebar();
        scheduleRenderMatches();
        closeMobileDrawers();
        return;
      }

      const dayBtn = e.target.closest('[data-day]');
      if (dayBtn) {
        state.dayFilter = dayBtn.dataset.day;
        if (state.timeFilter === 'finished' || state.timeFilter === 'live') {
          state.timeFilter = 'all';
        }
        state.renderLimit = RENDER_STEP;
        renderSidebar();
        scheduleRenderMatches();
        return;
      }

      const leagueBtn = e.target.closest('[data-league]');
      if (leagueBtn) {
        state.leagueFilter = leagueBtn.dataset.league;
        state.renderLimit = RENDER_STEP;
        renderSidebar();
        scheduleRenderMatches();
        closeMobileDrawers();
        return;
      }

      const actionBtn = e.target.closest('[data-action]');
      if (actionBtn) {
        const { action, id } = actionBtn.dataset;
        const m = state.matches.find((x) => x.id === id);
        if (!m) return;

        if (action === 'fav') {
          if (state.favorites.includes(id)) {
            state.favorites = state.favorites.filter((x) => x !== id);
            toast('Dihapus dari favorit');
          } else {
            state.favorites.push(id);
            toast('Disimpan ke favorit ★');
          }
          saveJSON(STORAGE_KEYS.favorites, state.favorites);
          renderSidebar();
          renderMatches();
        } else if (action === 'detail') {
          openMatchDetail(id);
        } else if (action === 'share-single') {
          copyText(buildWhatsAppSingle(m), 'Analisis format WhatsApp disalin!');
        } else if (action === 'add-pick') {
          toggleSlipItem({
            matchId: m.id,
            matchName: `${m.home.name} vs ${m.away.name}`,
            league: m.league,
            type: m.pick.type,
            label: m.pick.selection,
            odds: m.pick.odds,
            probPct: m.pick.probPct,
            confidence: m.pick.confidence,
          });
        } else if (action === 'toggle-odd') {
          toggleSlipItem({
            matchId: m.id,
            matchName: `${m.home.name} vs ${m.away.name}`,
            league: m.league,
            type: actionBtn.dataset.type,
            label: actionBtn.dataset.label,
            odds: Number(actionBtn.dataset.odds),
            probPct: Number(actionBtn.dataset.prob),
            confidence: m.pick.confidence,
          });
          if (!document.getElementById('detailModal').classList.contains('hidden')) {
            openMatchDetail(m.id);
          }
        }
        return;
      }

      // Remove item from slip
      const remBtn = e.target.closest('[data-remove-idx]');
      if (remBtn) {
        state.slip.splice(Number(remBtn.dataset.removeIdx), 1);
        saveJSON(STORAGE_KEYS.slip, state.slip);
        renderSlip();
        renderMatches();
        return;
      }

      // History status update
      const histStatus = e.target.closest('[data-hist-status]');
      if (histStatus) {
        const entry = state.history.find((h) => h.id === histStatus.dataset.histId);
        if (entry) {
          entry.status = histStatus.dataset.histStatus;
          saveJSON(STORAGE_KEYS.history, state.history);
          renderHistoryView();
          renderSidebar();
          toast('Status rekam jejak diperbarui');
        }
        return;
      }

      const histDel = e.target.closest('[data-hist-delete]');
      if (histDel) {
        state.history = state.history.filter((h) => h.id !== histDel.dataset.histDelete);
        saveJSON(STORAGE_KEYS.history, state.history);
        renderHistoryView();
        renderSidebar();
        toast('Entri rekam jejak dihapus');
      }
    });

    // Search, Risk, Sort (debounce pencarian agar input & scroll tetap mulus)
    document.getElementById('searchInput').addEventListener('input', (e) => {
      const val = e.target.value;
      clearTimeout(_searchDebounceTimer);
      _searchDebounceTimer = setTimeout(() => {
        state.searchQuery = val;
        state.renderLimit = RENDER_STEP;
        scheduleRenderMatches();
      }, 120);
    });
    document.getElementById('riskFilter').addEventListener('change', (e) => {
      state.riskFilter = e.target.value;
      state.renderLimit = RENDER_STEP;
      scheduleRenderMatches();
    });
    document.getElementById('sortSelect').addEventListener('change', (e) => {
      state.sortBy = e.target.value;
      state.renderLimit = RENDER_STEP;
      scheduleRenderMatches();
    });

    // Mobile Drawers
    document.getElementById('btnToggleMenu').addEventListener('click', () => {
      document.getElementById('sidebarLeft').classList.add('open');
      document.getElementById('drawerBackdrop').classList.remove('hidden');
    });
    document.getElementById('btnCloseMenu').addEventListener('click', closeMobileDrawers);
    document.getElementById('drawerBackdrop').addEventListener('click', closeMobileDrawers);

    // Live update pratinjau WhatsApp & catatan per-laga di halaman Slip
    document.getElementById('slipTitleInput').addEventListener('input', () => {
      const waPreview = document.getElementById('waPreviewBox');
      if (waPreview && state.slip.length > 0) waPreview.textContent = buildWhatsAppSlip();
    });
    document.getElementById('slipNoteInput').addEventListener('input', () => {
      const waPreview = document.getElementById('waPreviewBox');
      if (waPreview && state.slip.length > 0) waPreview.textContent = buildWhatsAppSlip();
    });
    document.getElementById('slipItems').addEventListener('input', (e) => {
      const noteInput = e.target.closest('[data-slip-note-idx]');
      if (!noteInput) return;
      const idx = Number(noteInput.dataset.slipNoteIdx);
      if (state.slip[idx]) {
        state.slip[idx].customNote = noteInput.value;
        saveJSON(STORAGE_KEYS.slip, state.slip);
        const waPreview = document.getElementById('waPreviewBox');
        if (waPreview) waPreview.textContent = buildWhatsAppSlip();
      }
    });

    // Slip controls
    document.getElementById('btnClearSlip').addEventListener('click', () => {
      state.slip = [];
      saveJSON(STORAGE_KEYS.slip, state.slip);
      renderSlip();
      renderMatches();
      toast('Slip Saran dikosongkan');
    });

    document.getElementById('btnCopyWhatsApp').addEventListener('click', () => {
      const txt = buildWhatsAppSlip();
      if (!txt) {
        toast('Slip Saran masih kosong');
        return;
      }
      copyText(txt, 'Paket saran format WhatsApp disalin!');
    });

    document.getElementById('btnShareCard').addEventListener('click', generateShareCard);
    document.getElementById('btnSaveSlipHistory').addEventListener('click', saveSlipToHistory);

    // Top picks add top 3
    document.getElementById('btnAddAllTopPicks').addEventListener('click', () => {
      const top3 = [...state.matches].sort((a, b) => b.pick.confidence - a.pick.confidence).slice(0, 3);
      top3.forEach((m) => {
        state.slip = state.slip.filter((i) => i.matchId !== m.id);
        state.slip.push({
          matchId: m.id,
          matchName: `${m.home.name} vs ${m.away.name}`,
          league: m.league,
          type: m.pick.type,
          label: m.pick.selection,
          odds: m.pick.odds,
          probPct: m.pick.probPct,
          confidence: m.pick.confidence,
        });
      });
      saveJSON(STORAGE_KEYS.slip, state.slip);
      renderSlip();
      renderMatches();
      renderTopPicks();
      toast('Top 3 pilihan analis dimasukkan ke Slip Saran!');
    });

    // Calculator tabs & actions
    document.querySelectorAll('.calc-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('.calc-tab').forEach((t) => t.classList.remove('active'));
        document.querySelectorAll('.calc-panel').forEach((p) => p.classList.remove('active'));
        tab.classList.add('active');
        document.getElementById(`calc-${tab.dataset.calc}`).classList.add('active');
      });
    });

    document.getElementById('poissonPreset').addEventListener('change', (e) => {
      const m = state.matches.find((x) => x.id === e.target.value);
      if (!m) return;
      document.getElementById('poissonHomeName').value = m.home.name;
      document.getElementById('poissonAwayName').value = m.away.name;
      document.getElementById('poissonHomeXg').value = m.home.xg;
      document.getElementById('poissonAwayXg').value = m.away.xg;
      runPoissonCalc();
    });
    document.getElementById('btnRunPoisson').addEventListener('click', runPoissonCalc);
    document.getElementById('btnRunValue').addEventListener('click', runValueCalc);
    document.getElementById('btnRunVig').addEventListener('click', runVigCalc);

    // History actions
    document.getElementById('btnExportHistory').addEventListener('click', () => {
      const finished = state.history.filter((h) => h.status === 'WIN' || h.status === 'LOSS');
      const wins = finished.filter((h) => h.status === 'WIN').length;
      const wr = finished.length ? Math.round((wins / finished.length) * 100) : 0;
      const lines = [
        `📈 *LAPORAN AKURASI JACK ANALYST*`,
        `Win Rate: *${wr}%* (${wins} Benar dari ${finished.length} Selesai)`,
        `━━━━━━━━━━━━━━━━━━`,
        ...state.history.slice(0, 8).map((h) => `• [${h.status}] ${h.title} (${h.date}) — Ref ${Number(h.combinedOdds).toFixed(2)}`),
      ];
      copyText(lines.join('\n'), 'Laporan akurasi disalin!');
    });

    document.getElementById('btnResetHistory').addEventListener('click', () => {
      state.history = [];
      saveJSON(STORAGE_KEYS.history, state.history);
      renderHistoryView();
      renderSidebar();
      toast('Semua rekam jejak telah dihapus');
    });

    // Create Match Form
    document.getElementById('createMatchForm').addEventListener('submit', handleCreateMatch);
    document.getElementById('btnAutoFillPoisson').addEventListener('click', () => {
      const h = Number(document.getElementById('cmHomeXg').value) || 1.6;
      const a = Number(document.getElementById('cmAwayXg').value) || 1.2;
      const p = EdgeMath.analyzePoisson(h, a);
      document.getElementById('cmProb').value = Math.round(p.probs.homePct);
      document.getElementById('cmOdds').value = p.fairOdds.home;
      const smart = EdgeMath.pickRealisticScore(p, {
        pickType: p.probs.homePct >= p.probs.awayPct + 3 ? '1' : p.probs.awayPct >= p.probs.homePct + 3 ? '2' : '1X',
        pHome: p.probs.homePct,
        pDraw: p.probs.drawPct,
        pAway: p.probs.awayPct,
        sport: document.getElementById('cmSport').value,
      });
      document.getElementById('cmScore').value = smart.score;
      toast(`Poisson: Home ${p.probs.homePct}% • Proyeksi ${smart.score}`);
    });

    // Modals close
    document.getElementById('btnCloseDetail').addEventListener('click', () => document.getElementById('detailModal').classList.add('hidden'));
    document.getElementById('btnCloseCard').addEventListener('click', () => document.getElementById('cardModal').classList.add('hidden'));
    document.getElementById('btnCloseInstall').addEventListener('click', () => document.getElementById('installModal').classList.add('hidden'));
    document.getElementById('btnInstallGuide').addEventListener('click', () => document.getElementById('installModal').classList.remove('hidden'));

    document.querySelectorAll('.modal-overlay').forEach((overlay) => {
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) overlay.classList.add('hidden');
      });
    });

    document.getElementById('btnDownloadCard').addEventListener('click', () => {
      const canvas = document.getElementById('shareCardCanvas');
      const link = document.createElement('a');
      link.download = `jack-analyst-saran-${Date.now()}.png`;
      link.href = canvas.toDataURL('image/png');
      link.click();
      toast('Gambar kartu saran diunduh!');
    });

    document.getElementById('btnCopyFromCardModal').addEventListener('click', () => {
      copyText(buildWhatsAppSlip(), 'Teks WhatsApp disalin!');
    });

    // PWA install prompt
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      state.deferredInstallPrompt = e;
      document.getElementById('btnInstallPWA').classList.remove('hidden');
    });

    document.getElementById('btnInstallPWA').addEventListener('click', async () => {
      if (!state.deferredInstallPrompt) {
        document.getElementById('installModal').classList.remove('hidden');
        return;
      }
      state.deferredInstallPrompt.prompt();
      await state.deferredInstallPrompt.userChoice;
      state.deferredInstallPrompt = null;
      document.getElementById('btnInstallPWA').classList.add('hidden');
    });

    // Live real-time controls
    document.getElementById('btnRefreshLive').addEventListener('click', () => {
      loadLiveMatches(true);
    });

    // Jack AI Chat controls
    const aiForm = document.getElementById('aiChatForm');
    if (aiForm) {
      aiForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const inp = document.getElementById('aiChatInput');
        const q = (inp?.value || '').trim();
        if (!q || state.aiBusy) return;
        inp.value = '';
        askAiChat(q);
      });
    }
    const aiSel = document.getElementById('aiMatchSelect');
    if (aiSel) {
      aiSel.addEventListener('change', (e) => {
        state.aiFocusMatchId = e.target.value;
      });
    }
    const aiChips = document.getElementById('aiQuickChips');
    if (aiChips) {
      aiChips.addEventListener('click', (e) => {
        const chip = e.target.closest('[data-ai-prompt]');
        if (!chip || state.aiBusy) return;
        askAiChat(chip.dataset.aiPrompt);
      });
    }
    const btnClearAi = document.getElementById('btnClearAiChat');
    if (btnClearAi) {
      btnClearAi.addEventListener('click', () => {
        state.aiMessages = [{
          role: 'assistant',
          engineLabel: state.aiEngineLabel || 'Jack AI',
          text: 'Chat direset. Silakan tanyakan pertandingan atau rekomendasi baru ke **Jack AI**!',
        }];
        renderAiChat();
      });
    }
    const aiLog = document.getElementById('aiChatLog');
    if (aiLog) {
      aiLog.addEventListener('click', (e) => {
        const copyBtn = e.target.closest('[data-ai-copy]');
        if (!copyBtn) return;
        const idx = Number(copyBtn.dataset.aiCopy);
        const msg = state.aiMessages[idx];
        if (msg?.text) {
          copyText(msg.text.replace(/\*\*/g, '*'), 'Jawaban Jack AI disalin untuk WhatsApp!');
        }
      });
    }
  }

  // ================= JACK AI ASSISTANT =================
  function buildQuickAiScoutLine(m) {
    if (!m || m.status === 'FINISHED') return '';
    const notes = [];
    if (m.status === 'LIVE') {
      const hl = m.liveStats?.home || {};
      const al = m.liveStats?.away || {};
      if ((Number(hl.red) || 0) > 0) notes.push(`${m.home.code} kena kartu merah`);
      else if ((Number(al.red) || 0) > 0) notes.push(`${m.away.code} kena kartu merah`);
      if (m.sport === 'football' && hl.corners !== null && hl.corners !== undefined && al.corners !== null && al.corners !== undefined) {
        const diffC = Number(hl.corners) - Number(al.corners);
        if (diffC >= 2) notes.push(`${m.home.code} menekan (corner ${hl.corners}-${al.corners})`);
        else if (diffC <= -2) notes.push(`${m.away.code} menekan (corner ${hl.corners}-${al.corners})`);
      }
    }
    const hPen = Number(m.weaknessMeta?.home?.penaltyPct) || 0;
    const aPen = Number(m.weaknessMeta?.away?.penaltyPct) || 0;
    if (hPen >= 8) notes.push(`${m.home.code} melemah -${hPen}%`);
    if (aPen >= 8) notes.push(`${m.away.code} melemah -${aPen}%`);

    const hRank = Number(m.home.rank) || 0;
    const aRank = Number(m.away.rank) || 0;
    if (hRank > 0 && aRank > 0 && Math.abs(hRank - aRank) >= 6) {
      notes.push(hRank < aRank ? `unggulan peringkat #${hRank} vs #${aRank}` : `tim tamu #${aRank} di atas #${hRank}`);
    }

    const hWins = Array.isArray(m.home.form) ? m.home.form.filter((x) => x === 'W').length : 0;
    const aWins = Array.isArray(m.away.form) ? m.away.form.filter((x) => x === 'W').length : 0;
    if (hWins - aWins >= 2 && m.home.form?.length >= 4) notes.push(`tren ${m.home.code} lebih panas (${hWins}/5 menang)`);
    else if (aWins - hWins >= 2 && m.away.form?.length >= 4) notes.push(`tren ${m.away.code} lebih panas (${aWins}/5 menang)`);

    if (!notes.length && m.home.xg !== undefined && m.away.xg !== undefined) {
      const tot = Number(m.home.xg) + Number(m.away.xg);
      if (m.sport === 'football') {
        if (tot >= 3.0) notes.push(`proyeksi terbuka (total xG ${tot.toFixed(2)})`);
        else if (tot <= 2.15) notes.push(`cenderung ketat (total xG ${tot.toFixed(2)})`);
      }
    }
    if (!notes.length) {
      notes.push(m.pick?.recReason ? m.pick.recReason.slice(0, 72) : `condong ke ${m.pick?.code || m.pick?.selection || 'pilihan utama'}`);
    }
    const text = notes.slice(0, 2).join(' · ');
    return `<div class="ai-scout-line"><span class="ai-scout-tag">✨ AI SCOUT</span><span>${esc(text)}</span></div>`;
  }

  function serializeMatchForAi(m) {
    if (!m) return null;
    const sd = m._summaryData || null;
    return {
      id: m.id,
      sport: m.sport,
      league: m.league,
      status: m.status,
      clock: m.clock,
      timeLabel: m.timeLabel,
      score: m.score || null,
      hasDraw: m.hasDraw,
      modelBasis: m.modelBasis || '',
      hasMarketOdds: Boolean(m.hasMarketOdds),
      marketProvider: m.marketProvider || '',
      marketOverUnder: m.marketOverUnder ?? null,
      marketOverOdds: m.marketOverOdds ?? null,
      marketUnderOdds: m.marketUnderOdds ?? null,
      marketDetails: m.marketDetails || '',
      home: {
        name: m.home.name, code: m.home.code, rank: m.home.rank, points: m.home.points,
        gamesPlayed: m.home.gamesPlayed, record: m.home.record, form: m.home.form || [],
        xg: m.home.xg, goalsFor: m.home.goalsFor, goalsAgainst: m.home.goalsAgainst,
      },
      away: {
        name: m.away.name, code: m.away.code, rank: m.away.rank, points: m.away.points,
        gamesPlayed: m.away.gamesPlayed, record: m.away.record, form: m.away.form || [],
        xg: m.away.xg, goalsFor: m.away.goalsFor, goalsAgainst: m.away.goalsAgainst,
      },
      odds: m.odds,
      probs: {
        home: getImpliedPct(m, 'home'),
        draw: m.hasDraw ? getImpliedPct(m, 'draw') : null,
        away: getImpliedPct(m, 'away'),
      },
      pick: m.pick ? {
        code: m.pick.code,
        selection: m.pick.selection,
        odds: m.pick.odds,
        probPct: m.pick.probPct,
        confidence: m.pick.confidence,
        risk: m.pick.risk,
        predictedScore: m.pick.predictedScore,
        scoreRationale: m.pick.scoreRationale || '',
        recReason: m.pick.recReason,
      } : null,
      breakdown: m.breakdown ? {
        overUnder: m.breakdown.overUnder,
        btts: m.breakdown.btts,
      } : null,
      weaknessMeta: m.weaknessMeta || null,
      liveStats: m.liveStats || null,
      summaryData: sd ? {
        h2h: (sd.h2h || []).slice(0, 5),
        predictor: sd.predictor || null,
        market: sd.market || null,
        injuries: (sd.injuries || []).slice(0, 2),
        lineups: sd.lineups || null,
        media: (sd.media || []).slice(0, 3).map((x) => ({ title: x.title, source: x.source, signals: x.signals, target: x.target })),
      } : null,
    };
  }

  function formatAiMarkdown(rawText) {
    const escaped = esc(rawText || '');
    return escaped
      .split(/\n{2,}/)
      .map((block) => {
        const formatted = block
          .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
          .replace(/\*([^*]+)\*/g, '<em>$1</em>')
          .replace(/\n/g, '<br/>');
        return `<p>${formatted}</p>`;
      })
      .join('');
  }

  async function fetchAiStatus() {
    const badge = document.getElementById('aiModeBadge');
    try {
      const resp = await fetch('/api/ai', { cache: 'no-store' });
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      const info = await resp.json();
      state.aiMode = info.mode || 'local_engine';
      state.aiEngineLabel = info.engineLabel || 'Jack AI Engine (Data Real-Time)';
    } catch {
      state.aiMode = 'local_engine';
      state.aiEngineLabel = 'Jack AI Engine (Offline/Lokal)';
    }
    if (badge) {
      badge.className = `ai-mode-badge ${state.aiMode === 'gemini' ? 'gemini' : ''}`;
      badge.textContent = state.aiMode === 'gemini' ? `✨ ${state.aiEngineLabel}` : `● ${state.aiEngineLabel}`;
    }
  }

  function populateAiMatchSelect() {
    const sel = document.getElementById('aiMatchSelect');
    if (!sel) return;
    const list = state.matches.filter((m) => m.status !== 'FINISHED').slice(0, 220);
    sel.innerHTML = `<option value="">🌐 Semua Pertandingan Aktif (${list.length} laga)</option>` +
      list.map((m) => `<option value="${esc(m.id)}">${m.status === 'LIVE' ? '🔴 ' : ''}${esc(m.home.name)} vs ${esc(m.away.name)} (${esc(m.league)})</option>`).join('');
    if (state.aiFocusMatchId && list.some((m) => m.id === state.aiFocusMatchId)) {
      sel.value = state.aiFocusMatchId;
    } else {
      state.aiFocusMatchId = '';
      sel.value = '';
    }
  }

  function renderAiChat() {
    const log = document.getElementById('aiChatLog');
    if (!log) return;
    log.innerHTML = state.aiMessages.map((msg, idx) => {
      if (msg.role === 'user') {
        return `<div class="ai-msg user"><div class="ai-msg-body">${formatAiMarkdown(msg.text)}</div></div>`;
      }
      return `
        <div class="ai-msg assistant">
          <div class="ai-msg-meta">
            <span>✨ ${esc(msg.engineLabel || state.aiEngineLabel || 'Jack AI')}</span>
            <button type="button" class="ai-msg-copy" data-ai-copy="${idx}">Salin WA</button>
          </div>
          <div class="ai-msg-body">${formatAiMarkdown(msg.text)}</div>
        </div>
      `;
    }).join('') + (state.aiBusy ? `<div class="ai-msg assistant"><div class="ai-typing">✨ Jack AI sedang menganalisis data real-time...</div></div>` : '');
    log.scrollTop = log.scrollHeight;
  }

  async function askAiChat(question) {
    state.aiMessages.push({ role: 'user', text: question });
    state.aiBusy = true;
    renderAiChat();
    const sendBtn = document.getElementById('aiSendBtn');
    if (sendBtn) sendBtn.disabled = true;

    const focused = state.aiFocusMatchId ? state.matches.find((m) => m.id === state.aiFocusMatchId) : null;
    // Kirim seluruh laga aktif secara ringkas agar tim/liga mana pun dalam 7 hari ke depan selalu ditemukan AI
    const qLow = question.toLowerCase();
    const compactMatches = state.matches
      .filter((m) => m.status !== 'FINISHED')
      .slice(0, 260)
      .map((m) => {
        const isHit = qLow.length >= 3 && (
          String(m.home?.name || '').toLowerCase().includes(qLow) ||
          String(m.away?.name || '').toLowerCase().includes(qLow) ||
          qLow.includes(String(m.home?.name || '').toLowerCase()) ||
          qLow.includes(String(m.away?.name || '').toLowerCase())
        );
        if (isHit) return serializeMatchForAi(m);
        return {
          id: m.id,
          sport: m.sport,
          league: m.league,
          status: m.status,
          clock: m.clock,
          timeLabel: m.timeLabel,
          score: m.score || null,
          hasDraw: m.hasDraw,
          marketOverUnder: m.marketOverUnder ?? null,
          home: { name: m.home.name, code: m.home.code, rank: m.home.rank, record: m.home.record, xg: m.home.xg },
          away: { name: m.away.name, code: m.away.code, rank: m.away.rank, record: m.away.record, xg: m.away.xg },
          odds: m.odds,
          probs: {
            home: getImpliedPct(m, 'home'),
            draw: m.hasDraw ? getImpliedPct(m, 'draw') : null,
            away: getImpliedPct(m, 'away'),
          },
          pick: m.pick ? {
            code: m.pick.code,
            selection: m.pick.selection,
            odds: m.pick.odds,
            probPct: m.pick.probPct,
            confidence: m.pick.confidence,
            risk: m.pick.risk,
            predictedScore: m.pick.predictedScore,
            recReason: m.pick.recReason,
          } : null,
          breakdown: m.breakdown ? {
            overUnder: m.breakdown.overUnder,
            btts: m.breakdown.btts,
          } : null,
          weaknessMeta: m.weaknessMeta ? {
            home: { penaltyPct: m.weaknessMeta.home?.penaltyPct || 0 },
            away: { penaltyPct: m.weaknessMeta.away?.penaltyPct || 0 },
          } : null,
          liveStats: m.liveStats || null,
        };
      });

    try {
      const resp = await fetch('/api/ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'chat',
          question,
          match: focused ? serializeMatchForAi(focused) : null,
          matches: compactMatches,
          history: state.aiMessages.slice(-6).map((x) => ({ role: x.role, text: x.text })),
        }),
      });
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      const data = await resp.json();
      state.aiMode = data.mode || state.aiMode;
      state.aiEngineLabel = data.engineLabel || state.aiEngineLabel;
      state.aiMessages.push({
        role: 'assistant',
        engineLabel: state.aiEngineLabel,
        text: data.reply || 'Maaf, saya belum bisa menyusun jawaban saat ini.',
      });
    } catch {
      state.aiMessages.push({
        role: 'assistant',
        engineLabel: 'Jack AI (Fallback)',
        text: 'Koneksi ke endpoint `/api/ai` sedang gagal. Pastikan aplikasi dibuka lewat URL Vercel/server aktif dan coba lagi sebentar.',
      });
    } finally {
      state.aiBusy = false;
      if (sendBtn) sendBtn.disabled = false;
      renderAiChat();
    }
  }

  function renderMatchAiCardHtml(reply, engineLabel, hasDeepSummary) {
    return `
      <div class="ai-detail-output">
        <div class="ai-msg-meta">
          <span>✨ ${esc(engineLabel || 'Jack AI')}${hasDeepSummary ? ' · Data Lengkap ✓' : ' · Analisis Awal'}</span>
          <button type="button" class="ai-msg-copy" id="btnCopyMatchAi">Salin WA</button>
        </div>
        <div class="ai-msg-body">${formatAiMarkdown(reply)}</div>
      </div>
    `;
  }

  async function requestMatchAiAnalysis(m, forceRefresh = false) {
    const out = document.getElementById('matchAiOutput');
    const btn = document.getElementById('btnRunMatchAi');
    if (!out || !m) return;

    const hasDeep = Boolean(m._summaryData);
    const cacheKey = `${m.status}|${m.score || ''}|${hasDeep ? 'deep' : 'base'}|${JSON.stringify(m.weaknessMeta || null)}|${JSON.stringify(m.liveStats || null)}`;
    if (!forceRefresh && m._aiCache && m._aiCache.key === cacheKey) {
      out.innerHTML = renderMatchAiCardHtml(m._aiCache.reply, m._aiCache.engineLabel, hasDeep);
      const cpCached = document.getElementById('btnCopyMatchAi');
      if (cpCached) cpCached.addEventListener('click', () => copyText(m._aiCache.reply.replace(/\*\*/g, '*'), 'Analisis AI disalin untuk WhatsApp!'));
      return;
    }

    if (btn) btn.disabled = true;
    out.innerHTML = `<div class="ai-detail-output"><span class="ai-typing">✨ Jack AI sedang mengamati data ${hasDeep ? 'lengkap (H2H, cedera, lineup, media & predictor)' : 'awal pertandingan'}...</span></div>`;

    try {
      const resp = await fetch('/api/ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'analyze',
          match: serializeMatchForAi(m),
        }),
      });
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      const data = await resp.json();
      const reply = data.reply || '';
      const engineLabel = data.engineLabel || 'Jack AI';
      m._aiCache = { key: cacheKey, reply, engineLabel };
      // Pastikan modal masih menampilkan laga yang sama
      const liveOut = document.getElementById('matchAiOutput');
      if (!liveOut) return;
      liveOut.innerHTML = renderMatchAiCardHtml(reply, engineLabel, hasDeep);
      const cp = document.getElementById('btnCopyMatchAi');
      if (cp) cp.addEventListener('click', () => copyText(reply.replace(/\*\*/g, '*'), 'Analisis AI disalin untuk WhatsApp!'));
    } catch {
      const liveOut = document.getElementById('matchAiOutput');
      if (liveOut) {
        liveOut.innerHTML = `<div class="ai-detail-output muted-text">Gagal menghubungi <code>/api/ai</code>. Pastikan koneksi internet aktif lalu coba lagi.</div>`;
      }
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function updateLiveStatusUI(mode, htmlText) {
    const dot = document.getElementById('liveStatusDot');
    const txt = document.getElementById('liveStatusText');
    const refreshBtn = document.getElementById('btnRefreshLive');
    if (dot) dot.className = `dot-info ${mode}`;
    if (txt) txt.innerHTML = htmlText;
    if (refreshBtn) {
      refreshBtn.disabled = state.isFetchingLive;
      refreshBtn.textContent = state.isFetchingLive ? '⟳ Memuat...' : '↻ Refresh Live';
    }
  }

  function stopLiveAutoRefresh() {
    if (state.liveTimer) {
      clearInterval(state.liveTimer);
      state.liveTimer = null;
    }
  }

  function isFinishedMatch(m) {
    return Boolean(m && (m.status === 'FINISHED' || m.dayGroup === 'finished'));
  }

  function resolveFinishedAt(m, prevActiveIds = null, nowMs = Date.now()) {
    if (!isFinishedMatch(m)) return null;
    const saved = Number(state.finishedAtMap[m.id]);
    if (Number.isFinite(saved) && saved > 0) return saved;
    if (prevActiveIds && prevActiveIds.has(m.id)) return nowMs;
    if (Number.isFinite(m.finishedAt) && m.finishedAt > 0) return Math.min(nowMs, m.finishedAt);
    if (Number.isFinite(m.sortTs) && m.sortTs > 0) {
      const dur = SPORT_DURATION_MS[m.sport] || 2 * 3600 * 1000;
      return Math.min(nowMs, m.sortTs + dur);
    }
    return nowMs;
  }

  function formatExpireBadge(m) {
    const finTs = resolveFinishedAt(m);
    if (!finTs) return '';
    const remMs = Math.max(0, MAX_FINISHED_MS - (Date.now() - finTs));
    const totalMin = Math.floor(remMs / 60000);
    const hrs = Math.floor(totalMin / 60);
    const mins = totalMin % 60;
    const label = totalMin <= 0 ? 'Segera dihapus' : (hrs > 0 ? `Hapus ${hrs}j ${mins}m` : `Hapus ${mins}m`);
    return `<span class="auto-expire-pill" title="Pertandingan selesai otomatis terhapus maksimal 24 jam setelah selesai">⏳ ${label}</span>`;
  }

  function pruneExpiredFinished(prevActiveIds = null, nowMs = Date.now()) {
    let mapChanged = false;
    let customChanged = false;
    let removedCount = 0;

    const filterList = (list, isCustom = false) => list.filter((m) => {
      if (!isFinishedMatch(m)) return true;
      const finTs = resolveFinishedAt(m, prevActiveIds, nowMs);
      if (state.finishedAtMap[m.id] !== finTs) {
        state.finishedAtMap[m.id] = finTs;
        mapChanged = true;
      }
      m.finishedAt = finTs;
      if (nowMs - finTs >= MAX_FINISHED_MS) {
        removedCount++;
        if (isCustom) customChanged = true;
        delete state.finishedAtMap[m.id];
        delete state.oddsSnapshot[m.id];
        mapChanged = true;
        return false;
      }
      return true;
    });

    state.customMatches = filterList(state.customMatches, true);
    state.liveMatches = filterList(state.liveMatches, false);
    state.matches = [...state.customMatches, ...state.liveMatches];

    // Bersihkan timestamp finishedAt lama yang sudah > 24 jam
    Object.keys(state.finishedAtMap).forEach((id) => {
      const ts = Number(state.finishedAtMap[id]);
      if (!Number.isFinite(ts) || nowMs - ts >= MAX_FINISHED_MS) {
        delete state.finishedAtMap[id];
        mapChanged = true;
      }
    });

    if (mapChanged) saveJSON(STORAGE_KEYS.finishedAt, state.finishedAtMap);
    if (customChanged) saveJSON(STORAGE_KEYS.customMatches, state.customMatches);
    if (removedCount > 0) saveJSON(STORAGE_KEYS.oddsSnap, state.oddsSnapshot);
    return removedCount;
  }

  function startLiveAutoRefresh() {
    stopLiveAutoRefresh();
    // Auto-refresh setiap 30 detik agar skor & odds bergerak real-time saat tab dibuka
    // Sekaligus bersihkan otomatis pertandingan selesai yang sudah lewat 24 jam
    state.liveTimer = setInterval(() => {
      const removed = pruneExpiredFinished();
      if (removed > 0) renderAll();
      if (document.visibilityState === 'visible') {
        loadLiveMatches(false, true);
      }
    }, 30000);
  }

  function trackOddsMovements(newMatches) {
    const moves = {};
    const nextSnap = {};
    newMatches.forEach((m) => {
      const prev = state.oddsSnapshot[m.id];
      const cur = {
        home: Number(m.odds?.home) || 0,
        draw: Number(m.odds?.draw) || 0,
        away: Number(m.odds?.away) || 0,
      };
      if (prev) {
        const diff = {};
        ['home', 'draw', 'away'].forEach((k) => {
          if (prev[k] > 0 && cur[k] > 0 && Math.abs(cur[k] - prev[k]) >= 0.02) {
            diff[k] = cur[k] > prev[k] ? 'up' : 'down';
          }
        });
        if (Object.keys(diff).length) moves[m.id] = diff;
      }
      nextSnap[m.id] = cur;
    });
    state.oddsMoves = moves;
    state.oddsSnapshot = nextSnap;
    saveJSON(STORAGE_KEYS.oddsSnap, nextSnap);
  }

  async function loadLiveMatches(force = false, silent = false) {
    if (state.isFetchingLive || typeof window.JackLive === 'undefined') return;
    state.isFetchingLive = true;
    if (!silent) {
      updateLiveStatusUI('loading', '<strong>Mode Real-Time</strong> — Mengambil jadwal, skor & odds live...');
    }

    try {
      const prevActiveIds = new Set(state.liveMatches.filter((m) => !isFinishedMatch(m)).map((m) => m.id));
      const res = await window.JackLive.fetchRealTimeMatches(force);
      state.liveMatches = res.matches || [];
      pruneExpiredFinished(prevActiveIds);
      trackOddsMovements(state.liveMatches);
      state.liveUpdatedWib = res.updatedWib;
      state.liveOrigin = res.source;
      state.matches = [...state.customMatches, ...state.liveMatches];

      if (state.liveMatches.length > 0) {
        const liveCnt = state.liveMatches.filter((m) => m.status === 'LIVE').length;
        const upcomingCnt = state.liveMatches.filter((m) => m.status === 'TODAY' || m.status === 'TOMORROW').length;
        const oddsCnt = state.liveMatches.filter((m) => m.hasMarketOdds).length;
        const movedCnt = Object.keys(state.oddsMoves).length;
        updateLiveStatusUI(
          'live',
          `<strong>LIVE REAL-TIME</strong> — <strong>${liveCnt}</strong> live • <strong>${upcomingCnt}</strong> jadwal 7 hari • <strong>${oddsCnt}</strong> odds pasar${movedCnt ? ` • <strong>${movedCnt}</strong> odds berubah` : ''} • ${esc(res.updatedWib)} (auto 30 dtk)`
        );
        if (!silent) toast(`Real-time diperbarui: ${state.liveMatches.length} laga (${liveCnt} LIVE)`);
        startLiveAutoRefresh();
      } else {
        updateLiveStatusUI('warn', `<strong>Real-Time Aktif</strong> — Tidak ada laga terjadwal saat ini (${esc(res.updatedWib)}). Tambahkan laga manual di <strong>+ Input Laga</strong>.`);
      }
      renderAll();
      if (state.activeView === 'toppicks') renderTopPicks();
      // Auto-scan intelijen media + cedera/skorsing/rotasi untuk 6 laga teratas secara senyap
      autoScanTopMatchesIntelligence();
    } catch (err) {
      pruneExpiredFinished();
      state.matches = [...state.customMatches];
      const hint = location.protocol === 'file:'
        ? 'Jalankan lewat <strong>Jalankan Jack Analyst.bat</strong> agar live feed aktif tanpa blokir CORS.'
        : 'Koneksi ke sumber live sedang gagal/offline.';
      updateLiveStatusUI('warn', `<strong>Belum Terhubung ke Live Feed</strong> — ${hint}`);
      if (!silent) toast('Live feed belum terhubung — cek koneksi / server lokal');
      renderAll();
    } finally {
      state.isFetchingLive = false;
      const refreshBtn = document.getElementById('btnRefreshLive');
      if (refreshBtn) {
        refreshBtn.disabled = false;
        refreshBtn.textContent = '↻ Refresh Live';
      }
    }
  }

  function registerSW() {
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      let reloaded = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!reloaded) {
          reloaded = true;
          window.location.reload();
        }
      });
      navigator.serviceWorker.register('sw.js').then((reg) => {
        reg.update().catch(() => {});
      }).catch(() => {});
    }
  }

  let _autoScanRunning = false;
  async function autoScanTopMatchesIntelligence() {
    if (_autoScanRunning || typeof window.JackLive?.fetchMatchSummary !== 'function') return;
    _autoScanRunning = true;
    try {
      const candidates = state.liveMatches
        .filter((m) => m.eventId && m.leaguePath && (m.status === 'LIVE' || m.status === 'TODAY' || m.status === 'TOMORROW'))
        .sort((a, b) => (b.status === 'LIVE' ? 1 : 0) - (a.status === 'LIVE' ? 1 : 0) || (b.isFeatured ? 1 : 0) - (a.isFeatured ? 1 : 0) || b.pick.confidence - a.pick.confidence)
        .slice(0, 12);

      let updatedCount = 0;
      let liveStatsChanged = false;
      for (let i = 0; i < candidates.length; i += 3) {
        const batch = candidates.slice(i, i + 3);
        await Promise.all(batch.map(async (m) => {
          const existing = state.weaknessOverrides[m.id];
          if (existing && existing.source === 'manual') return; // hormati editan manual user
          const sum = await window.JackLive.fetchMatchSummary(m);
          if (sum) m._summaryData = sum;
          if (sum?.liveStats && m.status === 'LIVE') {
            const prevLs = JSON.stringify(m.liveStats || null);
            const nextLs = JSON.stringify(sum.liveStats);
            if (prevLs !== nextLs) {
              m.liveStats = sum.liveStats;
              liveStatsChanged = true;
            }
          }
          if (!sum?.weakness) return;
          const wh = sum.weakness.home || {};
          const wa = sum.weakness.away || {};
          const hasAny = (wh.injuries || wh.suspensions || wh.doubtful || wh.redCards || wh.rotation || wh.badForm || (wh.restDays && wh.restDays <= 3) ||
            wa.injuries || wa.suspensions || wa.doubtful || wa.redCards || wa.rotation || wa.badForm || (wa.restDays && wa.restDays <= 3));
          if (!hasAny) return;
          state.weaknessOverrides[m.id] = {
            home: {
              injuries: wh.injuries || 0,
              suspensions: wh.suspensions || 0,
              doubtful: wh.doubtful || 0,
              redCards: wh.redCards || 0,
              restDays: wh.restDays ?? null,
              fatigued: wh.restDays !== null && wh.restDays !== undefined && wh.restDays <= 3,
              rotation: Boolean(wh.rotation),
              badForm: Boolean(wh.badForm),
            },
            away: {
              injuries: wa.injuries || 0,
              suspensions: wa.suspensions || 0,
              doubtful: wa.doubtful || 0,
              redCards: wa.redCards || 0,
              restDays: wa.restDays ?? null,
              fatigued: wa.restDays !== null && wa.restDays !== undefined && wa.restDays <= 3,
              rotation: Boolean(wa.rotation),
              badForm: Boolean(wa.badForm),
            },
            source: 'auto',
          };
          applySavedWeaknessToMatch(m);
          updatedCount++;
        }));
      }

      if (updatedCount > 0) {
        saveJSON(STORAGE_KEYS.weakness, state.weaknessOverrides);
        renderAll();
        if (state.activeView === 'toppicks') renderTopPicks();
        toast(`Auto-scan media & cedera selesai: ${updatedCount} laga disesuaikan`);
      } else if (liveStatsChanged) {
        scheduleRenderMatches();
      }
    } catch {
      // silent background scan
    } finally {
      _autoScanRunning = false;
    }
  }

  function applySavedWeaknessToMatch(m, force = false) {
    if (!m || !window.EdgeMath?.recalculateWithWeakness) return m;
    const ov = state.weaknessOverrides[m.id];
    if (!ov) return m;
    const sig = JSON.stringify(ov);
    if (!force && m._wkSig === sig) return m;
    if (m.baseHomeXg === undefined) m.baseHomeXg = m.home.xg;
    if (m.baseAwayXg === undefined) m.baseAwayXg = m.away.xg;
    const res = EdgeMath.recalculateWithWeakness(m, ov.home || {}, ov.away || {});
    m.home.xg = res.homeXg;
    m.away.xg = res.awayXg;
    m.odds = res.odds;
    m.pick = res.pick;
    m.breakdown = res.breakdown;
    m.weaknessMeta = {
      home: res.homeWeakness,
      away: res.awayWeakness,
      source: ov.source || 'manual',
    };
    if (res.poisson) {
      m.markets = {
        over25: res.poisson.fairOdds.over25,
        under25: res.poisson.fairOdds.under25,
        bttsYes: res.poisson.fairOdds.bttsYes,
        bttsNo: res.poisson.fairOdds.bttsNo,
      };
    }
    m._wkSig = sig;
    return m;
  }

  function applyAllSavedWeaknesses() {
    state.matches.forEach((m) => applySavedWeaknessToMatch(m));
  }

  function renderAll() {
    applyAllSavedWeaknesses();
    renderSidebar();
    renderHeroSpotlight();
    renderMatches();
    renderSlip();
  }

  // Init (murni Real-Time + Input Kustom, tanpa data demo)
  pruneExpiredFinished();
  bindEvents();
  renderAll();
  loadLiveMatches(false);
  registerSW();
})();
