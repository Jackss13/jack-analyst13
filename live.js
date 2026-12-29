/**
 * Jack Analyst — Real-Time Match Feed & Auto-Analyst Engine
 * Mengambil pertandingan REAL-TIME (sedang berlangsung & akan bertanding)
 * dari proxy lokal /api/live (server.py) atau langsung ke ESPN jika diizinkan browser.
 */

const JackLive = (() => {
  const DIRECT_FEEDS = [
    { sport: 'football', league: 'Premier League', country: 'Inggris', path: 'soccer/eng.1', hasDraw: true },
    { sport: 'football', league: 'EFL Championship', country: 'Inggris', path: 'soccer/eng.2', hasDraw: true },
    { sport: 'football', league: 'La Liga', country: 'Spanyol', path: 'soccer/esp.1', hasDraw: true },
    { sport: 'football', league: 'LaLiga 2', country: 'Spanyol', path: 'soccer/esp.2', hasDraw: true },
    { sport: 'football', league: 'Serie A', country: 'Italia', path: 'soccer/ita.1', hasDraw: true },
    { sport: 'football', league: 'Bundesliga', country: 'Jerman', path: 'soccer/ger.1', hasDraw: true },
    { sport: 'football', league: 'Ligue 1', country: 'Prancis', path: 'soccer/fra.1', hasDraw: true },
    { sport: 'football', league: 'Liga Portugal', country: 'Portugal', path: 'soccer/por.1', hasDraw: true },
    { sport: 'football', league: 'Liga 1 Indonesia', country: 'Indonesia', path: 'soccer/idn.1', hasDraw: true },
    { sport: 'football', league: 'A-League Men', country: 'Australia', path: 'soccer/aus.1', hasDraw: true },
    { sport: 'football', league: 'CAF Champions League (Klub Mesir & Afrika)', country: 'Afrika/Mesir', path: 'soccer/caf.champions', hasDraw: true },
    { sport: 'football', league: 'CAF Confederation Cup (Klub Mesir & Afrika)', country: 'Afrika/Mesir', path: 'soccer/caf.confed', hasDraw: true },
    { sport: 'football', league: 'Saudi Pro League', country: 'Arab Saudi', path: 'soccer/ksa.1', hasDraw: true },
    { sport: 'football', league: 'Champions League', country: 'Eropa', path: 'soccer/uefa.champions', hasDraw: true },
    { sport: 'basketball', league: 'NBA', country: 'AS', path: 'basketball/nba', hasDraw: false },
    { sport: 'hockey', league: 'NHL', country: 'AS/Kanada', path: 'hockey/nhl', hasDraw: false },
  ];

  function americanToDecimal(ml) {
    const num = Number(ml);
    if (!Number.isFinite(num) || num === 0) return null;
    if (num > 0) return +(1 + num / 100).toFixed(2);
    return +(1 + 100 / Math.abs(num)).toFixed(2);
  }

  function parseRecord(summary) {
    if (!summary || typeof summary !== 'string') return { w: 0, d: 0, l: 0, total: 0, winRate: 0.5 };
    const parts = summary.split('-').map((n) => parseInt(n, 10)).filter((n) => Number.isFinite(n));
    if (parts.length < 2) return { w: 0, d: 0, l: 0, total: 0, winRate: 0.5 };
    const w = parts[0] || 0;
    const d = parts.length >= 3 ? (parts[1] || 0) : 0;
    const l = parts.length >= 3 ? (parts[2] || 0) : (parts[1] || 0);
    const total = w + d + l;
    const winRate = total > 0 ? (w + d * 0.4) / total : 0.5;
    return { w, d, l, total, winRate };
  }

  function parseFormString(formStr) {
    if (!formStr || typeof formStr !== 'string') return [];
    return formStr.toUpperCase().replace(/[^WDL]/g, '').slice(-5).split('');
  }

  function formatWibParts(isoDate) {
    const date = new Date(isoDate);
    if (Number.isNaN(date.getTime())) {
      return { dayGroup: 'today', dayKey: '', dayLabelShort: 'Hari Ini', statusLabel: 'HARI INI', timeLabel: 'Jadwal WIB', sortTs: Date.now() };
    }
    const now = new Date();
    const fmtDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' });
    const fmtTime = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', hour12: false });
    const fmtShortDay = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', weekday: 'short', day: 'numeric', month: 'short' });

    const targetKey = fmtDate.format(date);
    const todayKey = fmtDate.format(now);
    const tomorrowKey = fmtDate.format(new Date(now.getTime() + 86400000));
    const yesterdayKey = fmtDate.format(new Date(now.getTime() - 86400000));

    const hhmm = fmtTime.format(date).replace('.', ':');
    const prettyDay = fmtShortDay.format(date).replace(/\./g, '');
    let dayPrefix = prettyDay;
    let dayLabelShort = prettyDay;
    let dayGroup = 'upcoming';

    if (targetKey === todayKey) {
      dayPrefix = 'Hari Ini';
      dayLabelShort = 'Hari Ini';
      dayGroup = 'today';
    } else if (targetKey === tomorrowKey) {
      dayPrefix = 'Besok';
      dayLabelShort = 'Besok';
      dayGroup = 'tomorrow';
    } else if (targetKey === yesterdayKey) {
      dayPrefix = 'Kemarin';
      dayLabelShort = 'Kemarin';
      dayGroup = 'today';
    } else if (date.getTime() > now.getTime()) {
      dayGroup = 'upcoming';
    }

    return {
      dayGroup,
      dayKey: targetKey,
      dayLabelShort,
      timeLabel: `${dayPrefix} • ${hhmm} WIB`,
      hhmm,
      sortTs: date.getTime(),
    };
  }

  function normalizeColor(rawHex, fallback) {
    if (!rawHex) return fallback;
    const clean = String(rawHex).replace(/^#/, '');
    if (/^[0-9a-fA-F]{6}$/.test(clean)) return `#${clean}`;
    return fallback;
  }

  const MAX_FINISHED_MS = 24 * 3600 * 1000;
  const SPORT_DURATION_MS = {
    football: 2 * 3600 * 1000,
    basketball: 2.5 * 3600 * 1000,
    hockey: 2.5 * 3600 * 1000,
    tennis: 3 * 3600 * 1000,
  };

  function estimateFinishTs(sortTs, sport, nowMs = Date.now()) {
    if (!sortTs || !Number.isFinite(sortTs)) return nowMs;
    const dur = SPORT_DURATION_MS[sport] || 2 * 3600 * 1000;
    return Math.min(nowMs, sortTs + dur);
  }

  function extractCardsFromDetails(comp, homeTeamId, awayTeamId) {
    const out = {
      home: { yellow: 0, red: 0, corners: null },
      away: { yellow: 0, red: 0, corners: null },
    };
    const details = Array.isArray(comp?.details) ? comp.details : [];
    details.forEach((det) => {
      const tid = String(det?.team?.id || '');
      const side = tid && tid === homeTeamId ? 'home' : (tid && tid === awayTeamId ? 'away' : '');
      if (!side) return;
      const typeTxt = String(det?.type?.text || '').toLowerCase();
      if (det?.redCard || typeTxt.includes('red card')) out[side].red += 1;
      else if (det?.yellowCard || typeTxt.includes('yellow card')) out[side].yellow += 1;
    });
    return out;
  }

  function parseEvent(meta, ev, teamStats = null, leagueAvg = null, finishedAtHint = null, liveStatsHint = null) {
    const comp = ev?.competitions?.[0];
    if (!comp || !Array.isArray(comp.competitors) || comp.competitors.length < 2) return null;

    const homeComp = comp.competitors.find((c) => c.homeAway === 'home') || comp.competitors[0];
    const awayComp = comp.competitors.find((c) => c.homeAway === 'away') || comp.competitors[1];
    if (!homeComp?.team || !awayComp?.team) return null;

    const statusObj = comp.status || ev.status || {};
    const statusType = statusObj.type || {};
    const stateStr = statusType.state || 'pre'; // 'pre' | 'in' | 'post'

    // Hapus otomatis pertandingan yang sudah selesai maksimal 24 jam lalu
    const wib = formatWibParts(ev.date || comp.date);
    const nowMs = Date.now();
    let finishedAt = null;
    if (stateStr === 'post') {
      const hintTs = finishedAtHint ? Date.parse(finishedAtHint) : NaN;
      finishedAt = Number.isFinite(hintTs) ? Math.min(nowMs, hintTs) : estimateFinishTs(wib.sortTs, meta.sport, nowMs);
      if (nowMs - finishedAt >= MAX_FINISHED_MS) return null;
    } else if (stateStr === 'pre' && wib.sortTs - nowMs > 8 * 86400 * 1000) {
      return null;
    }

    let status = 'TODAY';
    let dayGroup = wib.dayGroup;
    let timeLabel = wib.timeLabel;
    let score = null;
    const hScore = homeComp.score;
    const aScore = awayComp.score;

    if (stateStr === 'in') {
      status = 'LIVE';
      dayGroup = 'live';
      const detail = statusType.shortDetail || statusObj.displayClock || 'Berlangsung';
      timeLabel = `LIVE • ${detail}`;
      score = `${hScore ?? 0} - ${aScore ?? 0}`;
    } else if (stateStr === 'post') {
      status = 'FINISHED';
      dayGroup = 'finished';
      timeLabel = `SELESAI (${statusType.shortDetail || 'FT'})`;
      score = `${hScore ?? 0} - ${aScore ?? 0}`;
    } else {
      status = (dayGroup === 'tomorrow' || dayGroup === 'upcoming') ? 'TOMORROW' : 'TODAY';
    }

    const hRecSummary = homeComp.records?.[0]?.summary || '';
    const aRecSummary = awayComp.records?.[0]?.summary || '';
    const hRec = parseRecord(hRecSummary);
    const aRec = parseRecord(aRecSummary);

    const hForm = parseFormString(homeComp.form);
    const aForm = parseFormString(awayComp.form);

    // Ambil odds asli ESPN real-time jika tersedia (Moneyline + Over/Under + Provider)
    const rawOdds = comp.odds?.[0] || null;
    let hasMarketOdds = false;
    let oHome = null;
    let oDraw = null;
    let oAway = null;
    let marketProvider = '';
    let marketOverUnder = null;
    let marketOverOdds = null;
    let marketUnderOdds = null;
    let marketDetails = '';

    if (rawOdds) {
      const mlH = americanToDecimal(rawOdds.homeTeamOdds?.moneyLine);
      const mlA = americanToDecimal(rawOdds.awayTeamOdds?.moneyLine);
      const mlD = meta.hasDraw ? americanToDecimal(rawOdds.drawOdds?.moneyLine) : null;
      if (mlH && mlA) {
        oHome = mlH;
        oAway = mlA;
        oDraw = mlD;
        hasMarketOdds = true;
        marketProvider = rawOdds.provider?.name || 'ESPN Live Odds';
      }
      if (rawOdds.overUnder !== undefined && rawOdds.overUnder !== null) {
        marketOverUnder = Number(rawOdds.overUnder);
      }
      marketOverOdds = americanToDecimal(rawOdds.overOdds);
      marketUnderOdds = americanToDecimal(rawOdds.underOdds);
      marketDetails = rawOdds.details || '';
    }

    // Model Attack-Defense asli (Maher / Dixon-Coles) dari data klasemen GF/GA liga jika tersedia
    const isBasket = meta.sport === 'basketball';
    const isHockey = meta.sport === 'hockey';
    const hStd = teamStats?.home || null;
    const aStd = teamStats?.away || null;
    const atkDef = (!isBasket ? EdgeMath.estimateAttackDefenseXg(hStd, aStd, leagueAvg, meta.sport) : EdgeMath.estimateAttackDefenseXg(hStd, aStd, leagueAvg, 'basketball'));

    let hStrength = Math.max(0.25, Math.min(0.88, hRec.winRate + 0.06));
    let aStrength = Math.max(0.2, Math.min(0.85, aRec.winRate));
    let modelBasis = 'REKOR MUSIM';
    let hXg;
    let aXg;

    if (atkDef) {
      hXg = atkDef.homeXg;
      aXg = atkDef.awayXg;
      modelBasis = hasMarketOdds ? 'KLASEMEN + ODDS (DIXON-COLES)' : 'KLASEMEN (DIXON-COLES)';
      // Jika odds pasar juga tersedia, lakukan penyesuaian halus 25% ke arah pasar agar info cedera/lineup tercermin
      if (hasMarketOdds && oHome && oAway && !isBasket) {
        const mktVig = EdgeMath.removeVig(meta.hasDraw && oDraw ? [oHome, oDraw, oAway] : [oHome, oAway]);
        if (mktVig) {
          const mktGap = (mktVig.fairProbsPct[0] - mktVig.fairProbsPct[meta.hasDraw && oDraw ? 2 : 1]) / 100;
          const mktHXg = Math.max(0.45, Math.min(3.1, 1.42 + mktGap * 1.4));
          const mktAXg = Math.max(0.4, Math.min(2.8, 1.24 - mktGap * 1.25));
          hXg = +(hXg * 0.72 + mktHXg * 0.28).toFixed(2);
          aXg = +(aXg * 0.72 + mktAXg * 0.28).toFixed(2);
        }
      }
    } else {
      if (hasMarketOdds && oHome && oAway) {
        const mktVig = EdgeMath.removeVig(meta.hasDraw && oDraw ? [oHome, oDraw, oAway] : [oHome, oAway]);
        if (mktVig) {
          const mktH = mktVig.fairProbsPct[0] / 100;
          const mktA = mktVig.fairProbsPct[meta.hasDraw && oDraw ? 2 : 1] / 100;
          hStrength = Math.max(0.16, Math.min(0.9, mktH * 0.72 + hStrength * 0.28));
          aStrength = Math.max(0.12, Math.min(0.86, mktA * 0.72 + aStrength * 0.28));
          modelBasis = 'ODDS PASAR + REKOR';
        }
      }
      const strengthGap = hStrength - aStrength;
      hXg = isBasket
        ? +(112 + strengthGap * 18).toFixed(1)
        : isHockey
          ? +(Math.max(1.9, Math.min(4.6, 3.05 + strengthGap * 2.15))).toFixed(2)
          : +(Math.max(0.55, Math.min(2.95, 1.48 + strengthGap * 2.05 + 0.12))).toFixed(2);
      aXg = isBasket
        ? +(112 - strengthGap * 18).toFixed(1)
        : isHockey
          ? +(Math.max(1.6, Math.min(4.3, 2.85 - strengthGap * 2.05))).toFixed(2)
          : +(Math.max(0.45, Math.min(2.65, 1.24 - strengthGap * 1.85))).toFixed(2);
    }

    const poisson = (meta.sport === 'football' || isHockey) ? EdgeMath.analyzePoisson(hXg, aXg, isHockey ? 7 : 6) : null;

    if (!hasMarketOdds) {
      if (poisson) {
        oHome = poisson.fairOdds.home;
        oDraw = poisson.fairOdds.draw;
        oAway = poisson.fairOdds.away;
      } else {
        const totalStr = hStrength + aStrength || 1;
        const pH = Math.max(0.18, Math.min(0.82, hStrength / totalStr));
        oHome = EdgeMath.probToOdds(pH);
        oAway = EdgeMath.probToOdds(1 - pH);
      }
    } else if (meta.hasDraw && !oDraw && poisson) {
      oDraw = poisson.fairOdds.draw;
    }

    // Hitung probabilitas murni tanpa margin
    const vigRes = EdgeMath.removeVig(meta.hasDraw ? [oHome, oDraw, oAway] : [oHome, oAway]);
    const pHome = vigRes ? vigRes.fairProbsPct[0] : Math.round((1 / oHome) * 100);
    const pDraw = meta.hasDraw && vigRes ? vigRes.fairProbsPct[1] : 0;
    const pAway = vigRes ? vigRes.fairProbsPct[meta.hasDraw ? 2 : 1] : Math.round((1 / oAway) * 100);

    // Susun rekomendasi pasar paling aman dengan odds referensi tidak terlalu kecil (sweet spot ~1.40-2.20)
    const homeName = homeComp.team.shortDisplayName || homeComp.team.displayName;
    const awayName = awayComp.team.shortDisplayName || awayComp.team.displayName;

    const smartRec = EdgeMath.recommendSmartMarkets({
      homeName,
      awayName,
      sport: meta.sport,
      hasDraw: meta.hasDraw,
      pHome,
      pDraw,
      pAway,
      oHome,
      oDraw,
      oAway,
      poisson,
    });
    const bestRec = smartRec.best;
    const selection = bestRec.selection;
    const pickType = bestRec.code;
    const pickOdds = bestRec.odds;
    const pickProb = bestRec.probPct;

    // Jika sedang LIVE, sesuaikan skor confidence berbasis selisih skor sementara
    let confidence = Math.round(Math.max(54, Math.min(90, 44 + pickProb * 0.52)));
    if (status === 'LIVE' && hScore !== undefined && aScore !== undefined) {
      const diff = Number(hScore) - Number(aScore);
      if ((pickType.startsWith('M1') || pickType.startsWith('1X')) && diff > 0) confidence = Math.min(93, confidence + 7);
      if ((pickType.startsWith('M2') || pickType.startsWith('X2')) && diff < 0) confidence = Math.min(93, confidence + 7);
      if (Math.abs(diff) === 0) confidence = Math.max(52, confidence - 3);
    }

    let risk = 'Pantau';
    if (pickProb >= 62 && pickOdds >= 1.40) risk = 'Aman';
    else if (confidence >= 68 && pickOdds >= 1.48) risk = 'Value';
    else if (pickProb < 48) risk = 'Berisiko';

    let predictedScore = '2 - 1';
    let scoreAlternatives = [];
    let scoreRationale = '';
    if (status === 'LIVE' || status === 'FINISHED') {
      predictedScore = score;
      scoreRationale = status === 'LIVE' ? 'Mengikuti skor berjalan real-time.' : 'Skor akhir resmi.';
    } else if (isBasket) {
      const hPts = Math.round(hXg);
      const aPts = Math.round(aXg);
      predictedScore = `${hPts} - ${aPts === hPts ? aPts - 2 : aPts}`;
      scoreRationale = `Proyeksi pace & selisih kekuatan kedua tim (${hXg} vs ${aXg}).`;
    } else if (poisson) {
      const smart = EdgeMath.pickRealisticScore(poisson, {
        pickType,
        pHome,
        pDraw,
        pAway,
        sport: meta.sport,
      });
      predictedScore = smart.score;
      scoreAlternatives = smart.altScores;
      scoreRationale = smart.reason;
    }

    const venueName = comp.venue?.fullName ? ` Venue: ${comp.venue.fullName}.` : '';
    const oddsNote = hasMarketOdds
      ? `Menggunakan odds referensi live (${marketProvider}).`
      : 'Menggunakan Fair Odds otomatis dari estimasi kekuatan & rekor tim.';

    const breakdown = EdgeMath.buildMatchBreakdown({
      homeName,
      awayName,
      sport: meta.sport,
      hasDraw: meta.hasDraw,
      homeRecord: hRecSummary,
      awayRecord: aRecSummary,
      homeXg: hXg,
      awayXg: aXg,
      pHome: Math.round(pHome),
      pDraw: Math.round(pDraw),
      pAway: Math.round(pAway),
      poisson,
      status,
      score,
    });

    const summary = status === 'LIVE'
      ? `Laga sedang berlangsung (${timeLabel}) dengan skor sementara ${score}. Berdasarkan rekor musim (${hRecSummary || 'N/A'} vs ${aRecSummary || 'N/A'}) dan probabilitas real-time, arah unggulan saat ini condong ke ${selection}. ${oddsNote}`
      : `Pertandingan dijadwalkan ${timeLabel}.${venueName} Rekor musim: ${homeName} (${hRecSummary || 'N/A'}) vs ${awayName} (${aRecSummary || 'N/A'}). ${oddsNote}`;

    const keyFactors = [
      { type: 'pos', text: `Sumber real-time: ${status === 'LIVE' ? 'Sedang berlangsung' : status === 'FINISHED' ? 'Sudah selesai' : 'Akan bertanding'} (${timeLabel}).` },
      { type: 'pos', text: `Rekor musim — ${homeName}: ${hRecSummary || 'belum tersedia'} | ${awayName}: ${aRecSummary || 'belum tersedia'}.` },
      { type: hasMarketOdds ? 'pos' : 'neg', text: oddsNote },
    ];
    if (comp.venue?.fullName) {
      keyFactors.push({ type: 'pos', text: `Stadion / Arena: ${comp.venue.fullName}.` });
    }

    return {
      id: `live-${meta.path.replace(/\//g, '-')}-${ev.id}`,
      sport: meta.sport,
      league: meta.league,
      country: meta.country,
      status,
      clock: timeLabel,
      timeLabel,
      dayGroup,
      dayKey: wib.dayKey || '',
      dayLabelShort: wib.dayLabelShort || '',
      sortTs: wib.sortTs,
      finishedAt,
      score,
      liveStats: status === 'LIVE'
        ? (() => {
            const fb = extractCardsFromDetails(comp, String(homeComp.team.id || ''), String(awayComp.team.id || ''));
            const src = liveStatsHint || fb;
            return {
              home: {
                yellow: Math.max(Number(src?.home?.yellow) || 0, fb.home.yellow),
                red: Math.max(Number(src?.home?.red) || 0, fb.home.red),
                corners: src?.home?.corners !== undefined && src?.home?.corners !== null ? Number(src.home.corners) : null,
              },
              away: {
                yellow: Math.max(Number(src?.away?.yellow) || 0, fb.away.yellow),
                red: Math.max(Number(src?.away?.red) || 0, fb.away.red),
                corners: src?.away?.corners !== undefined && src?.away?.corners !== null ? Number(src.away.corners) : null,
              },
            };
          })()
        : null,
      isLiveFeed: true,
      hasMarketOdds,
      marketProvider: marketProvider || '',
      marketOverUnder,
      marketOverOdds,
      marketUnderOdds,
      marketDetails,
      oddsSourceLabel: hasMarketOdds ? `LIVE ODDS · ${marketProvider}` : 'FAIR MODEL',
      modelBasis,
      eventId: String(ev.id),
      leaguePath: meta.path,
      atkDef: atkDef || null,
      leagueAvg: leagueAvg || null,
      home: {
        name: homeName,
        code: (homeComp.team.abbreviation || homeName.slice(0, 3)).toUpperCase(),
        color: normalizeColor(homeComp.team.color, '#1d4ed8'),
        logo: homeComp.team.logo || '',
        form: hForm.length ? hForm : [],
        record: hRecSummary,
        rank: hStd?.rank ?? null,
        points: hStd?.points ?? null,
        gamesPlayed: hStd?.gamesPlayed ?? null,
        xg: hXg,
        goalsFor: hStd ? +(Number(hStd.gfPerGame).toFixed(2)) : hXg,
        goalsAgainst: hStd ? +(Number(hStd.gaPerGame).toFixed(2)) : (meta.sport === 'basketball' ? Math.round(aXg) : +(aXg * 0.92).toFixed(2)),
        possession: Math.round(45 + hStrength * 14),
        shotsOnTarget: meta.sport === 'basketball' ? 46 : 4.8,
        cleanSheetPct: Math.round(20 + hStrength * 38),
        statLabels: isBasket
          ? { primary: 'Proy. Poin', secondary: 'Poin/Laga', third: 'Kebobolan/Laga', fourth: 'Win % Est.' }
          : isHockey
            ? { primary: 'Proy. xG', secondary: 'Gol/Laga (Asli)', third: 'Kebobolan (Asli)', fourth: 'Save % Est.' }
            : hStd
              ? { primary: 'Proy. xG (DC)', secondary: 'Gol/Laga (Asli)', third: 'Kebobolan (Asli)', fourth: 'Clean Sheet Est.' }
              : undefined,
      },
      away: {
        name: awayName,
        code: (awayComp.team.abbreviation || awayName.slice(0, 3)).toUpperCase(),
        color: normalizeColor(awayComp.team.color, '#0891b2'),
        logo: awayComp.team.logo || '',
        form: aForm.length ? aForm : [],
        record: aRecSummary,
        rank: aStd?.rank ?? null,
        points: aStd?.points ?? null,
        gamesPlayed: aStd?.gamesPlayed ?? null,
        xg: aXg,
        goalsFor: aStd ? +(Number(aStd.gfPerGame).toFixed(2)) : aXg,
        goalsAgainst: aStd ? +(Number(aStd.gaPerGame).toFixed(2)) : (meta.sport === 'basketball' ? Math.round(hXg) : +(hXg * 0.92).toFixed(2)),
        possession: Math.round(45 + aStrength * 14),
        shotsOnTarget: meta.sport === 'basketball' ? 45 : 4.4,
        cleanSheetPct: Math.round(20 + aStrength * 38),
        statLabels: isBasket
          ? { primary: 'Proy. Poin', secondary: 'Poin/Laga', third: 'Kebobolan/Laga', fourth: 'Win % Est.' }
          : isHockey
            ? { primary: 'Proy. xG', secondary: 'Gol/Laga (Asli)', third: 'Kebobolan (Asli)', fourth: 'Save % Est.' }
            : aStd
              ? { primary: 'Proy. xG (DC)', secondary: 'Gol/Laga (Asli)', third: 'Kebobolan (Asli)', fourth: 'Clean Sheet Est.' }
              : undefined,
      },
      hasDraw: meta.hasDraw,
      odds: {
        home: +oHome.toFixed(2),
        draw: meta.hasDraw ? +oDraw.toFixed(2) : null,
        away: +oAway.toFixed(2),
      },
      markets: poisson ? {
        over25: poisson.fairOdds.over25,
        under25: poisson.fairOdds.under25,
        bttsYes: poisson.fairOdds.bttsYes,
        bttsNo: poisson.fairOdds.bttsNo,
      } : {},
      pick: {
        code: bestRec.code,
        selection,
        type: pickType,
        odds: +pickOdds.toFixed(2),
        probPct: Math.round(pickProb),
        confidence,
        risk,
        safetyTag: bestRec.safetyTag,
        recReason: bestRec.reason,
        alternatives: smartRec.alternatives,
        predictedScore,
        scoreAlternatives,
        scoreRationale,
      },
      summary,
      breakdown,
      keyFactors,
      h2h: [],
      isFeatured: status === 'LIVE' || hasMarketOdds || meta.league === 'Premier League' || meta.league === 'Champions League' || meta.league === 'NBA',
    };
  }

  async function fetchFromLocalProxy(force = false) {
    const resp = await fetch(`/api/live${force ? '?force=1' : ''}`, { cache: 'no-store' });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    const matches = [];
    (data.items || []).forEach((item) => {
      const parsed = parseEvent(
        item.meta,
        item.event,
        item.teamStats || null,
        item.leagueAvg || null,
        item.finishedAtEstimate || null,
        item.liveStats || null
      );
      if (parsed) matches.push(parsed);
    });
    return {
      matches,
      updatedWib: data.updatedWib || new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date()) + ' WIB',
      source: 'proxy',
      feedsOk: data.feedsOk || 0,
      feedsTotal: data.feedsTotal || 0,
      standingsLeaguesOk: data.standingsLeaguesOk || 0,
    };
  }

  async function fetchDirectESPN() {
    const now = new Date();
    const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' });
    const singleDates = [];
    for (let offset = -1; offset <= 7; offset++) {
      singleDates.push(fmt.format(new Date(now.getTime() + offset * 86400000)).replace(/-/g, ''));
    }
    const seen = new Set();
    const matches = [];
    let feedsOk = 0;

    const reqs = [];
    DIRECT_FEEDS.forEach((meta) => {
      // ESPN menolak rentang tanggal (HTTP 400), gunakan tanggal tunggal
      const dates = meta.sport === 'football' ? singleDates : singleDates.slice(0, 3);
      dates.forEach((d) => {
        reqs.push(
          fetch(`https://site.api.espn.com/apis/site/v2/sports/${meta.path}/scoreboard?dates=${d}`)
            .then((r) => (r.ok ? r.json() : null))
            .then((json) => {
              if (!json) return;
              feedsOk++;
              (json.events || []).forEach((ev) => {
                const k = `${meta.path}::${ev.id}`;
                if (seen.has(k)) return;
                seen.add(k);
                const parsed = parseEvent(meta, ev);
                if (parsed) matches.push(parsed);
              });
            })
            .catch(() => {})
        );
      });
    });

    await Promise.all(reqs);
    if (feedsOk === 0) throw new Error('Koneksi langsung ke ESPN diblokir/offline.');

    return {
      matches,
      updatedWib: new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date()).replace(/\./g, ':') + ' WIB',
      source: 'direct',
      feedsOk,
      feedsTotal: reqs.length,
    };
  }

  async function fetchRealTimeMatches(force = false) {
    // 1) Utamakan proxy lokal server.py (/api/live) jika berjalan di http/https
    if (location.protocol === 'http:' || location.protocol === 'https:') {
      try {
        return await fetchFromLocalProxy(force);
      } catch {
        // Lanjut coba fetch langsung ke ESPN
      }
    }
    // 2) Fallback: coba fetch langsung ke ESPN dari browser
    return await fetchDirectESPN();
  }

  async function fetchMatchSummary(match) {
    if (!match?.leaguePath || !match?.eventId) return null;
    if (location.protocol !== 'http:' && location.protocol !== 'https:') return null;
    try {
      const url = `/api/summary?path=${encodeURIComponent(match.leaguePath)}&event=${encodeURIComponent(match.eventId)}`;
      const resp = await fetch(url, { cache: 'no-store' });
      if (!resp.ok) return null;
      const json = await resp.json();
      return json.ok ? json : null;
    } catch {
      return null;
    }
  }

  return {
    MAX_FINISHED_MS,
    fetchRealTimeMatches,
    fetchMatchSummary,
    americanToDecimal,
    parseEvent,
  };
})();

window.JackLive = JackLive;
