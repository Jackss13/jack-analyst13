/**
 * Jack Analyst — Engine Matematika Analisis Olahraga
 * Poisson scoreline model, fair odds (no-vig), dan kalkulator Value Edge.
 */

const EdgeMath = (() => {
  // Factorial helper dengan memoization kecil
  const factCache = [1, 1];
  function factorial(n) {
    if (factCache[n] !== undefined) return factCache[n];
    let res = factCache[factCache.length - 1];
    for (let i = factCache.length; i <= n; i++) {
      res *= i;
      factCache[i] = res;
    }
    return res;
  }

  // Distribusi Poisson P(X = k | lambda)
  function poissonPMF(k, lambda) {
    if (lambda <= 0) return k === 0 ? 1 : 0;
    return (Math.pow(lambda, k) * Math.exp(-lambda)) / factorial(k);
  }

  /**
   * Koreksi Dixon-Coles (tau) untuk skor rendah sepak bola (0-0, 1-0, 0-1, 1-1).
   * Menggunakan rho standar industri (-0.10) agar probabilitas seri/BTTS/O-U lebih realistis.
   */
  function dixonColesTau(h, a, hLambda, aLambda, rho = -0.10) {
    if (h === 0 && a === 0) return Math.max(0.1, 1 - hLambda * aLambda * rho);
    if (h === 0 && a === 1) return Math.max(0.1, 1 + hLambda * rho);
    if (h === 1 && a === 0) return Math.max(0.1, 1 + aLambda * rho);
    if (h === 1 && a === 1) return Math.max(0.1, 1 - rho);
    return 1;
  }

  /**
   * Menghitung matriks probabilitas skor 0..maxGoals untuk Home & Away.
   * Mendukung koreksi Dixon-Coles untuk sepak bola (default aktif bila lambda <= 4).
   */
  function analyzePoisson(homeXg, awayXg, maxGoals = 6, opts = {}) {
    const hLambda = Math.max(0.05, Math.min(8, Number(homeXg) || 0.1));
    const aLambda = Math.max(0.05, Math.min(8, Number(awayXg) || 0.1));
    const useDixonColes = opts.dixonColes !== undefined ? opts.dixonColes : (hLambda + aLambda <= 6.2);
    const rho = opts.rho !== undefined ? opts.rho : -0.10;

    const homeProbs = [];
    const awayProbs = [];
    for (let i = 0; i <= maxGoals; i++) {
      homeProbs.push(poissonPMF(i, hLambda));
      awayProbs.push(poissonPMF(i, aLambda));
    }

    let pHome = 0;
    let pDraw = 0;
    let pAway = 0;
    let pOver15 = 0;
    let pOver25 = 0;
    let pOver35 = 0;
    let pBttsYes = 0;
    let totalProb = 0;
    const scorelines = [];
    const matrix = [];

    for (let h = 0; h <= maxGoals; h++) {
      const row = [];
      for (let a = 0; a <= maxGoals; a++) {
        const tau = useDixonColes ? dixonColesTau(h, a, hLambda, aLambda, rho) : 1;
        const p = homeProbs[h] * awayProbs[a] * tau;
        row.push(p);
        totalProb += p;
        if (h > a) pHome += p;
        else if (h === a) pDraw += p;
        else pAway += p;

        if (h + a > 1.5) pOver15 += p;
        if (h + a > 2.5) pOver25 += p;
        if (h + a > 3.5) pOver35 += p;
        if (h > 0 && a > 0) pBttsYes += p;

        if (h <= 4 && a <= 4) {
          scorelines.push({ home: h, away: a, score: `${h}-${a}`, prob: p });
        }
      }
      matrix.push(row);
    }

    // Normalisasi agar jumlah 100%
    const norm = totalProb || 1;
    pHome /= norm;
    pDraw /= norm;
    pAway /= norm;
    pOver15 /= norm;
    pOver25 /= norm;
    pOver35 /= norm;
    pBttsYes /= norm;

    scorelines.sort((a, b) => b.prob - a.prob);
    const topScores = scorelines.slice(0, 6).map((s) => ({
      ...s,
      pct: +(s.prob / norm * 100).toFixed(1),
    }));

    return {
      homeXg: hLambda,
      awayXg: aLambda,
      probs: {
        home: pHome,
        draw: pDraw,
        away: pAway,
        homePct: +(pHome * 100).toFixed(1),
        drawPct: +(pDraw * 100).toFixed(1),
        awayPct: +(pAway * 100).toFixed(1),
        over15Pct: +(pOver15 * 100).toFixed(1),
        over25Pct: +(pOver25 * 100).toFixed(1),
        under25Pct: +((1 - pOver25) * 100).toFixed(1),
        over35Pct: +(pOver35 * 100).toFixed(1),
        bttsYesPct: +(pBttsYes * 100).toFixed(1),
        bttsNoPct: +((1 - pBttsYes) * 100).toFixed(1),
        dc1xPct: +((pHome + pDraw) * 100).toFixed(1),
        dcX2Pct: +((pDraw + pAway) * 100).toFixed(1),
        dc12Pct: +((pHome + pAway) * 100).toFixed(1),
      },
      fairOdds: {
        home: probToOdds(pHome),
        draw: probToOdds(pDraw),
        away: probToOdds(pAway),
        over25: probToOdds(pOver25),
        under25: probToOdds(1 - pOver25),
        bttsYes: probToOdds(pBttsYes),
        bttsNo: probToOdds(1 - pBttsYes),
      },
      topScores,
      matrix: matrix.slice(0, 5).map((row) => row.slice(0, 5).map((p) => p / norm)),
    };
  }

  function probToOdds(prob) {
    if (!prob || prob <= 0) return 0;
    return +(Math.min(99, 1 / prob)).toFixed(2);
  }

  function oddsToProb(odds) {
    const o = Number(odds);
    if (!o || o <= 1) return 0;
    return 1 / o;
  }

  /**
   * Menghilangkan margin (vig/overround) dari odds pasar 2-way atau 3-way.
   */
  function removeVig(oddsArray) {
    const valid = oddsArray.map((o) => Number(o)).filter((o) => o > 1);
    if (valid.length < 2) return null;
    const rawProbs = valid.map((o) => 1 / o);
    const overround = rawProbs.reduce((sum, p) => sum + p, 0);
    const marginPct = +((overround - 1) * 100).toFixed(2);
    const fairProbs = rawProbs.map((p) => p / overround);
    const fairOdds = fairProbs.map((p) => probToOdds(p));
    return {
      overroundPct: +(overround * 100).toFixed(2),
      marginPct,
      rawProbsPct: rawProbs.map((p) => +(p * 100).toFixed(1)),
      fairProbsPct: fairProbs.map((p) => +(p * 100).toFixed(1)),
      fairOdds,
    };
  }

  /**
   * Menghitung Value Edge dan Expected Value (EV) sebagai indikator edukatif analisis.
   */
  function calculateValueEdge(myProbPct, marketOdds) {
    const p = Math.max(0.01, Math.min(0.99, Number(myProbPct) / 100));
    const o = Number(marketOdds);
    if (!o || o <= 1) return null;

    const implied = 1 / o;
    const edgePct = +((p - implied) * 100).toFixed(2);
    const evPct = +(((p * o) - 1) * 100).toFixed(2);
    const fairOdds = probToOdds(p);

    // Quarter-Kelly sebagai indikator porsi keyakinan statistik (bukan saran uang)
    const b = o - 1;
    const q = 1 - p;
    const kellyFull = ((b * p) - q) / b;
    const kellyQuarterPct = +(Math.max(0, kellyFull * 0.25) * 100).toFixed(1);

    let verdict = 'Netral (Sesuai Pasar)';
    let level = 'neutral';
    if (edgePct >= 6) {
      verdict = 'Value Tinggi';
      level = 'strong';
    } else if (edgePct >= 2.5) {
      verdict = 'Value Menarik';
      level = 'good';
    } else if (edgePct <= -3) {
      verdict = 'Overvalued (Hindari)';
      level = 'avoid';
    }

    return {
      impliedPct: +(implied * 100).toFixed(1),
      fairOdds,
      edgePct,
      evPct,
      kellyQuarterPct,
      verdict,
      level,
    };
  }

  /**
   * Mengkalkulasi ringkasan gabungan untuk Slip Saran.
   */
  function summarizeSlip(items) {
    if (!items || items.length === 0) {
      return {
        count: 0,
        combinedProbPct: 0,
        combinedOdds: 0,
        avgConfidence: 0,
        riskLabel: '-',
        riskLevel: 'neutral',
      };
    }

    let combinedProb = 1;
    let combinedOdds = 1;
    let sumConf = 0;

    items.forEach((item) => {
      const p = Math.max(0.05, Math.min(0.95, Number(item.probPct) / 100));
      combinedProb *= p;
      combinedOdds *= Number(item.odds) > 1 ? Number(item.odds) : 1 / p;
      sumConf += Number(item.confidence) || 60;
    });

    const combinedProbPct = +(combinedProb * 100).toFixed(1);
    const avgConfidence = Math.round(sumConf / items.length);

    let riskLabel = 'Terkendali';
    let riskLevel = 'low';
    if (items.length >= 4 || combinedProbPct < 20) {
      riskLabel = 'Berisiko Tinggi';
      riskLevel = 'high';
    } else if (items.length >= 2 || combinedProbPct < 45) {
      riskLabel = 'Moderat';
      riskLevel = 'medium';
    }

    return {
      count: items.length,
      combinedProbPct,
      combinedOdds: +combinedOdds.toFixed(2),
      avgConfidence,
      riskLabel,
      riskLevel,
    };
  }

  /**
   * Memilih proyeksi skor realistis ala pengamat profesional.
   * Konsisten dengan rekomendasi (1 / 2 / 1X / X2 / BTTS / O2.5 / U2.5),
   * tidak terjebak pada skor default "1-1" akibat bias Poisson independen.
   */
  function pickRealisticScore(poisson, opts = {}) {
    if (!poisson || !Array.isArray(poisson.matrix)) {
      return { score: '2 - 1', altScores: [], reason: 'Estimasi standar berdasarkan keunggulan tipis.' };
    }

    const {
      pickType = '1',
      pHome = poisson.probs.homePct,
      pDraw = poisson.probs.drawPct,
      pAway = poisson.probs.awayPct,
      sport = 'football',
      hasMarketDiff = Math.abs(poisson.homeXg - poisson.awayXg),
    } = opts;

    const isHockey = sport === 'hockey';
    const maxIdx = poisson.matrix.length - 1;
    const candidates = [];

    for (let h = 0; h <= maxIdx; h++) {
      for (let a = 0; a <= maxIdx; a++) {
        // Hoki es NHL tidak berakhir seri (lanjut OT/SO)
        if (isHockey && h === a) continue;
        const baseProb = poisson.matrix[h][a] || 0;
        let weight = baseProb;

        // Penyesuaian korelasi tipis ala Dixon-Coles: hindari bias berlebihan pada 1-1 / 0-0 saat laga tidak benar-benar imbang
        if (!isHockey && h === 1 && a === 1 && (Math.abs(pHome - pAway) >= 8 || hasMarketDiff >= 0.25)) {
          weight *= 0.62;
        }
        if (!isHockey && h === 0 && a === 0 && (poisson.homeXg + poisson.awayXg) >= 2.2) {
          weight *= 0.68;
        }
        // Dorong skor kemenangan realistis yang lebih dekat ke ekspektasi gol (xG)
        const dist = Math.abs(h - poisson.homeXg) + Math.abs(a - poisson.awayXg);
        weight *= Math.max(0.55, 1.25 - dist * 0.16);

        candidates.push({
          h,
          a,
          score: `${h} - ${a}`,
          pct: +(baseProb * 100).toFixed(1),
          weight,
        });
      }
    }

    // Filter kandidat agar KONSISTEN dengan arah saran analis
    let filtered = candidates;
    if (pickType === '1') {
      filtered = candidates.filter((c) => c.h > c.a);
    } else if (pickType === '2') {
      filtered = candidates.filter((c) => c.a > c.h);
    } else if (pickType === '1X') {
      // Kalau peluang menang home lebih kuat dari seri, prioritaskan kemenangan home (mis. 2-1, 2-0, 1-0) dibanding 1-1
      const wantHomeWin = pHome >= pDraw * 1.15;
      filtered = candidates.filter((c) => (wantHomeWin ? c.h > c.a : c.h >= c.a));
    } else if (pickType === 'X2') {
      const wantAwayWin = pAway >= pDraw * 1.15;
      filtered = candidates.filter((c) => (wantAwayWin ? c.a > c.h : c.a >= c.h));
    } else if (pickType === 'O2.5') {
      filtered = candidates.filter((c) => c.h + c.a >= 3);
    } else if (pickType === 'U2.5') {
      filtered = candidates.filter((c) => c.h + c.a <= 2);
    } else if (pickType === 'BTTS') {
      filtered = candidates.filter((c) => c.h >= 1 && c.a >= 1);
    }

    if (filtered.length === 0) filtered = candidates;

    // Untuk hoki es, skor terlalu rendah (1-0) jarang terjadi; utamakan ritme gol NHL (3-2, 4-2, 4-3, dll)
    if (isHockey) {
      filtered.forEach((c) => {
        if (c.h + c.a >= 5 && c.h + c.a <= 8) c.weight *= 1.35;
      });
    }

    filtered.sort((x, y) => y.weight - x.weight);
    const primary = filtered[0];

    // Ambil 2 skor alternatif berbeda dari top kandidat keseluruhan agar sudut pandang analis kaya
    const altPool = [...candidates].sort((x, y) => y.weight - x.weight);
    const altScores = [];
    for (const c of altPool) {
      if (c.score === primary.score) continue;
      if (altScores.some((x) => x.score === c.score)) continue;
      altScores.push({ score: c.score, pct: c.pct });
      if (altScores.length >= 2) break;
    }

    const totalXg = +(poisson.homeXg + poisson.awayXg).toFixed(2);
    let reason = `Selaras dengan xG gabungan ${totalXg} (${poisson.homeXg} vs ${poisson.awayXg}).`;
    if (primary.h > primary.a) {
      reason = `Proyeksi condong ke kemenangan kandang (${primary.h - primary.a} gol) dengan xG ${poisson.homeXg} vs ${poisson.awayXg}.`;
    } else if (primary.a > primary.h) {
      reason = `Proyeksi condong ke kemenangan tandang (${primary.a - primary.h} gol) dengan xG ${poisson.homeXg} vs ${poisson.awayXg}.`;
    } else {
      reason = `Kedua tim sangat berimbang (xG ${poisson.homeXg} vs ${poisson.awayXg}) sehingga hasil seri berpeluang tinggi.`;
    }

    return {
      score: primary.score,
      primaryPct: primary.pct,
      altScores,
      reason,
    };
  }

  /**
   * Menyusun penjelasan analisis lengkap ala pengamat profesional:
   * - Kenapa Tim 1 menang
   * - Kenapa bisa Seri (jika olahraga mengenal seri)
   * - Kenapa Tim 2 menang / Tim 1 kalah
   * - Penjelasan Over/Under 2.5 Gol
   * - Penjelasan BTTS (Kedua Tim Cetak Gol)
   */
  function buildMatchBreakdown(params) {
    const {
      homeName = 'Tim Kandang',
      awayName = 'Tim Tandang',
      sport = 'football',
      hasDraw = true,
      homeRecord = '',
      awayRecord = '',
      homeXg = 1.4,
      awayXg = 1.1,
      pHome = 45,
      pDraw = 28,
      pAway = 27,
      poisson = null,
      status = 'TODAY',
      score = null,
    } = params;

    const totalXg = +(Number(homeXg) + Number(awayXg)).toFixed(2);
    const gap = +(Number(homeXg) - Number(awayXg)).toFixed(2);
    const hRecTxt = homeRecord ? ` (rekor ${homeRecord})` : '';
    const aRecTxt = awayRecord ? ` (rekor ${awayRecord})` : '';
    const liveNote = status === 'LIVE' && score ? ` Skor sementara ${score} juga memengaruhi momentum saat ini.` : '';

    // 1. Alasan Tim 1 Menang
    const homeWinReasons = [];
    if (gap >= 0.5) {
      homeWinReasons.push(`${homeName}${hRecTxt} unggul signifikan dalam kualitas serangan dengan proyeksi xG ${homeXg} dibanding ${awayName} (${awayXg}).`);
    } else if (gap > 0) {
      homeWinReasons.push(`${homeName}${hRecTxt} punya keunggulan tipis dari faktor kandang serta proyeksi peluang ${homeXg} xG vs ${awayXg} xG.`);
    } else {
      homeWinReasons.push(`Meski secara metrik tertinggal tipis (${homeXg} vs ${awayXg} xG), dukungan kandang dan transisi cepat tetap memberi ${homeName}${hRecTxt} peluang mencuri kemenangan (${pHome}%).`);
    }
    homeWinReasons.push(`Secara probabilitas model/pasar, peluang kemenangan ${homeName} berada di kisaran ${pHome}%.${liveNote}`);

    // 2. Alasan Bisa Seri (hanya untuk olahraga 3-arah seperti sepak bola)
    let drawReason = null;
    if (hasDraw) {
      if (Math.abs(pHome - pAway) <= 10) {
        drawReason = `Kekuatan kedua tim sangat berimbang (selisih peluang hanya ${Math.abs(pHome - pAway).toFixed(1)}%). Probabilitas hasil seri mencapai ${pDraw}%, sehingga duel lini tengah yang ketat sangat mungkin berakhir berbagi poin.`;
      } else if (totalXg <= 2.45) {
        drawReason = `Tempo pertandingan diproyeksikan cukup hati-hati (total xG ${totalXg}). Saat peluang bersih minim, tim yang lebih bertahan berpotensi memaksakan hasil seri (peluang ${pDraw}%).`;
      } else {
        drawReason = `Walau ada tim unggulan, sepak bola tetap menyisakan peluang seri sebesar ${pDraw}% jika penyelesaian akhir tuan rumah tidak klinis atau terjadi gol balasan di babak kedua.`;
      }
    }

    // 3. Alasan Tim 2 Menang / Tim 1 Kalah
    const awayWinReasons = [];
    if (gap <= -0.4) {
      awayWinReasons.push(`${awayName}${aRecTxt} tampil lebih tajam dan efisien secara statistik (${awayXg} xG vs ${homeXg} xG), sehingga sangat berpeluang mengalahkan ${homeName} meski bermain tandang.`);
    } else if (gap < 0) {
      awayWinReasons.push(`${awayName}${aRecTxt} sedikit lebih unggul dalam kualitas performa (${awayXg} vs ${homeXg} xG) dan bisa mendominasi transisi.`);
    } else {
      awayWinReasons.push(`Skenario ${homeName} kalah (${pAway}%) bisa terjadi jika lini belakang lengah terhadap serangan balik cepat atau bola mati milik ${awayName}${aRecTxt}, terutama bila gagal memanfaatkan peluang awal.`);
    }
    awayWinReasons.push(`Peluang kemenangan ${awayName} tercatat sebesar ${pAway}% berdasarkan kombinasi data saat ini.`);

    // 4. Analisis Over / Under 2.5 Gol (untuk Sepak Bola; Over/Under total untuk Hoki Es & Basket)
    let overUnder = null;
    if (sport === 'football' && poisson) {
      const o25 = poisson.probs.over25Pct;
      const u25 = poisson.probs.under25Pct;
      if (o25 >= 57) {
        overUnder = {
          label: 'Over 2.5 Gol',
          verdict: 'Layak Over 2.5',
          level: 'strong',
          pct: o25,
          altPct: u25,
          fairOdds: poisson.fairOdds.over25,
          reason: `Kombinasi ekspektasi gol mencapai ${totalXg} xG (${homeXg} + ${awayXg}), menghasilkan peluang ${o25}% untuk tercipta minimal 3 gol (Under 2.5: ${u25}%). Kedua tim punya potensi ofensif yang cukup terbuka sehingga Over 2.5 lebih masuk akal.`,
        };
      } else if (u25 >= 55) {
        overUnder = {
          label: 'Under 2.5 Gol',
          verdict: 'Cenderung Under 2.5',
          level: 'good',
          pct: u25,
          altPct: o25,
          fairOdds: poisson.fairOdds.under25,
          reason: `Total ekspektasi gol relatif rendah (${totalXg} xG: ${homeXg} + ${awayXg}), sehingga peluang laga berakhir maksimal 2 gol mencapai ${u25}% (Over 2.5 hanya ${o25}%). Lebih aman menghindari Over 2.5 dan mempertimbangkan Under 2.5.`,
        };
      } else {
        overUnder = {
          label: 'Over / Under 2.5 Gol',
          verdict: 'Netral (50/50)',
          level: 'neutral',
          pct: o25,
          altPct: u25,
          fairOdds: poisson.fairOdds.over25,
          reason: `Total xG ${totalXg} berada tepat di ambang batas 2.5 gol (Over 2.5: ${o25}% vs Under 2.5: ${u25}%). Sebaiknya pantau susunan pemain & ritme 15 menit awal sebelum memilih opsi gol.`,
        };
      }
    } else if (sport === 'hockey') {
      const over55 = totalXg >= 5.8;
      overUnder = {
        label: 'Total Gol Hoki Es (5.5)',
        verdict: over55 ? 'Cenderung Over 5.5' : 'Cenderung Under 5.5',
        level: over55 ? 'strong' : 'good',
        pct: Math.min(78, Math.max(46, Math.round(50 + (totalXg - 5.5) * 14))),
        altPct: Math.max(22, Math.min(54, Math.round(50 - (totalXg - 5.5) * 14))),
        fairOdds: 1.90,
        reason: `Proyeksi total gol gabungan berada di kisaran ${totalXg} gol (${homeXg} + ${awayXg}). Tempo serangan & power play mendukung ${over55 ? 'skenario skor tinggi (Over 5.5)' : 'laga ketat kiper solid (Under 5.5)'}.`,
      };
    }

    // 5. Analisis BTTS (Kedua Tim Cetak Gol) — khusus Sepak Bola
    let btts = null;
    if (sport === 'football' && poisson) {
      const yesPct = poisson.probs.bttsYesPct;
      const noPct = poisson.probs.bttsNoPct;
      const bothActive = homeXg >= 1.05 && awayXg >= 1.05;
      if (yesPct >= 56 && bothActive) {
        btts = {
          verdict: 'BTTS — Ya',
          level: 'strong',
          pct: yesPct,
          altPct: noPct,
          fairOdds: poisson.fairOdds.bttsYes,
          reason: `Baik ${homeName} (${homeXg} xG) maupun ${awayName} (${awayXg} xG) sama-sama di atas ambang 1.0 xG per laga. Probabilitas kedua tim mencetak gol mencapai ${yesPct}% (Tidak: ${noPct}%), sehingga BTTS Ya cukup rasional.`,
        };
      } else if (noPct >= 54 || Math.min(homeXg, awayXg) < 0.85) {
        btts = {
          verdict: 'BTTS — Tidak',
          level: 'good',
          pct: noPct,
          altPct: yesPct,
          fairOdds: poisson.fairOdds.bttsNo,
          reason: `Salah satu tim punya proyeksi gol rendah (${homeName} ${homeXg} xG vs ${awayName} ${awayXg} xG), membuat peluang salah satu tim gagal mencetak gol / clean sheet naik menjadi ${noPct}% (BTTS Ya: ${yesPct}%).`,
        };
      } else {
        btts = {
          verdict: 'BTTS — Berimbang',
          level: 'neutral',
          pct: yesPct,
          altPct: noPct,
          fairOdds: poisson.fairOdds.bttsYes,
          reason: `Peluang kedua tim mencetak gol cukup ketat (Ya: ${yesPct}% vs Tidak: ${noPct}%). Faktor gol pertama akan sangat menentukan apakah tim yang tertinggal membuka pertahanan.`,
        };
      }
    }

    return {
      homeWin: homeWinReasons.join(' '),
      draw: drawReason,
      awayWin: awayWinReasons.join(' '),
      overUnder,
      btts,
      totalXg,
    };
  }

  /**
   * Model Attack-Defense Maher / Dixon-Coles dari data klasemen asli (GF/GA per laga vs rata-rata liga).
   * Menggunakan Bayesian shrinkage (priorWeight) agar tim dengan sedikit laga tidak menghasilkan angka ekstrem.
   */
  function estimateAttackDefenseXg(homeStats, awayStats, leagueAvg, sport = 'football') {
    if (!homeStats || !awayStats || !leagueAvg || leagueAvg <= 0) return null;
    const gpH = Math.max(0, Number(homeStats.gamesPlayed) || 0);
    const gpA = Math.max(0, Number(awayStats.gamesPlayed) || 0);
    if (gpH < 2 || gpA < 2) return null;

    const priorGames = sport === 'basketball' ? 6 : 5;
    // Shrinkage: (actual + prior * leagueAvg) / (gp + prior)
    const hGfAdj = (Number(homeStats.gfPerGame) * gpH + leagueAvg * priorGames) / (gpH + priorGames);
    const hGaAdj = (Number(homeStats.gaPerGame) * gpH + leagueAvg * priorGames) / (gpH + priorGames);
    const aGfAdj = (Number(awayStats.gfPerGame) * gpA + leagueAvg * priorGames) / (gpA + priorGames);
    const aGaAdj = (Number(awayStats.gaPerGame) * gpA + leagueAvg * priorGames) / (gpA + priorGames);

    const hAtk = hGfAdj / leagueAvg;
    const hDef = hGaAdj / leagueAvg;
    const aAtk = aGfAdj / leagueAvg;
    const aDef = aGaAdj / leagueAvg;

    // Faktor keunggulan kandang standar per cabang olahraga
    const homeAdv = sport === 'basketball' ? 1.028 : sport === 'hockey' ? 1.06 : 1.11;
    const awayPen = sport === 'basketball' ? 0.972 : sport === 'hockey' ? 0.94 : 0.91;

    if (sport === 'basketball') {
      const hPts = +(Math.max(96, Math.min(134, leagueAvg * hAtk * aDef * homeAdv))).toFixed(1);
      const aPts = +(Math.max(94, Math.min(132, leagueAvg * aAtk * hDef * awayPen))).toFixed(1);
      return {
        homeXg: hPts,
        awayXg: aPts,
        homeAtk: +hAtk.toFixed(2),
        homeDef: +hDef.toFixed(2),
        awayAtk: +aAtk.toFixed(2),
        awayDef: +aDef.toFixed(2),
      };
    }

    const minG = sport === 'hockey' ? 1.5 : 0.45;
    const maxG = sport === 'hockey' ? 4.8 : 3.2;
    const hXg = +(Math.max(minG, Math.min(maxG, leagueAvg * hAtk * aDef * homeAdv))).toFixed(2);
    const aXg = +(Math.max(minG, Math.min(maxG, leagueAvg * aAtk * hDef * awayPen))).toFixed(2);
    return {
      homeXg: hXg,
      awayXg: aXg,
      homeAtk: +hAtk.toFixed(2),
      homeDef: +hDef.toFixed(2),
      awayAtk: +aAtk.toFixed(2),
      awayDef: +aDef.toFixed(2),
    };
  }

  /**
   * Menghitung dampak faktor pelemahan tim terhadap proyeksi xG / kekuatan:
   * - Cedera pemain inti (injuries)
   * - Skorsing / akumulasi kartu (suspensions)
   * - Diragukan tampil (doubtful)
   * - Kartu merah live (redCards)
   * - Jadwal padat / kelelahan (restDays <= 3 atau fatigued)
   * - Rotasi / krisis performa / isu ruang ganti (rotation, badForm)
   */
  function computeWeaknessAdjustment(factors = {}) {
    const injuries = Math.max(0, Math.min(10, Number(factors.injuries) || 0));
    const suspensions = Math.max(0, Math.min(10, Number(factors.suspensions) || 0));
    const doubtful = Math.max(0, Math.min(10, Number(factors.doubtful) || 0));
    const redCards = Math.max(0, Math.min(3, Number(factors.redCards) || 0));
    const restDays = factors.restDays !== undefined && factors.restDays !== null && factors.restDays !== '' ? Number(factors.restDays) : null;
    const fatigued = Boolean(factors.fatigued) || (restDays !== null && restDays <= 3);
    const rotation = Boolean(factors.rotation);
    const badForm = Boolean(factors.badForm);

    let penaltyPct = 0;
    const reasons = [];

    if (injuries > 0) {
      const p = Math.min(20, injuries * 5.0);
      penaltyPct += p;
      reasons.push(`${injuries} cedera (-${p.toFixed(0)}%)`);
    }
    if (suspensions > 0) {
      const p = Math.min(22, suspensions * 6.5);
      penaltyPct += p;
      reasons.push(`${suspensions} skorsing/akumulasi kartu (-${p.toFixed(1).replace(/\.0$/, '')}%)`);
    }
    if (doubtful > 0) {
      const p = Math.min(8, doubtful * 2.0);
      penaltyPct += p;
      reasons.push(`${doubtful} diragukan tampil (-${p.toFixed(0)}%)`);
    }
    if (redCards > 0) {
      const p = Math.min(38, redCards * 20.0);
      penaltyPct += p;
      reasons.push(`${redCards} kartu merah live (-${p.toFixed(0)}%)`);
    }
    if (fatigued) {
      const p = restDays !== null && restDays <= 2 ? 7.0 : 4.5;
      penaltyPct += p;
      reasons.push(restDays !== null ? `Jadwal padat (istirahat ${restDays} hr, -${p}%)` : `Kelelahan / jadwal padat (-${p}%)`);
    }
    if (rotation) {
      penaltyPct += 6.0;
      reasons.push('Rotasi skuad berat (-6%)');
    }
    if (badForm) {
      penaltyPct += 5.0;
      reasons.push('Momentum / ruang ganti buruk (-5%)');
    }

    // Batasi penalti maksimum agar model tetap realistis
    penaltyPct = +Math.min(42, penaltyPct).toFixed(1);
    const xgFactor = +(Math.max(0.58, 1 - penaltyPct / 100)).toFixed(3);
    // Saat tim lemah (cedera bek/kiper/akumulasi kartu), kebobolan juga naik (boost untuk xG lawan)
    const oppBoost = +(1 + Math.min(0.28, (penaltyPct / 100) * 0.45)).toFixed(3);

    let level = 'solid';
    let label = 'Skuad Fit';
    if (penaltyPct >= 18) {
      level = 'critical';
      label = 'Krisis / Sangat Lemah';
    } else if (penaltyPct >= 9) {
      level = 'warn';
      label = 'Melemah Signifikan';
    } else if (penaltyPct > 0) {
      level = 'mild';
      label = 'Terganggu Ringan';
    }

    return { penaltyPct, xgFactor, oppBoost, level, label, reasons };
  }

  /**
   * Menghitung ulang seluruh prediksi laga berdasarkan faktor pelemahan Home & Away.
   */
  function recalculateWithWeakness(match, homeFactors = {}, awayFactors = {}) {
    const baseHomeXg = Number(match.baseHomeXg ?? match.home.xg) || 1.4;
    const baseAwayXg = Number(match.baseAwayXg ?? match.away.xg) || 1.1;
    const hw = computeWeaknessAdjustment(homeFactors);
    const aw = computeWeaknessAdjustment(awayFactors);
    const isBasket = match.sport === 'basketball';
    const isHockey = match.sport === 'hockey';

    const adjHomeXg = isBasket
      ? +(Math.max(92, baseHomeXg * (1 - hw.penaltyPct / 260) * (1 + aw.penaltyPct / 500))).toFixed(1)
      : +(Math.max(0.35, Math.min(isHockey ? 5.2 : 3.6, baseHomeXg * hw.xgFactor * aw.oppBoost))).toFixed(2);
    const adjAwayXg = isBasket
      ? +(Math.max(90, baseAwayXg * (1 - aw.penaltyPct / 260) * (1 + hw.penaltyPct / 500))).toFixed(1)
      : +(Math.max(0.30, Math.min(isHockey ? 4.9 : 3.4, baseAwayXg * aw.xgFactor * hw.oppBoost))).toFixed(2);

    const poisson = (match.sport === 'football' || isHockey)
      ? analyzePoisson(adjHomeXg, adjAwayXg, isHockey ? 7 : 6)
      : null;

    let pHome;
    let pDraw = 0;
    let pAway;
    if (poisson) {
      pHome = poisson.probs.homePct;
      pDraw = match.hasDraw ? poisson.probs.drawPct : 0;
      pAway = poisson.probs.awayPct;
    } else {
      const gap = isBasket ? (adjHomeXg - adjAwayXg) / 14 : (adjHomeXg - adjAwayXg);
      const rawH = 1 / (1 + Math.exp(-gap * 1.4));
      pHome = +(rawH * 100).toFixed(1);
      pAway = +(100 - pHome).toFixed(1);
    }

    const oHome = probToOdds(pHome / 100);
    const oDraw = match.hasDraw ? probToOdds(pDraw / 100) : null;
    const oAway = probToOdds(pAway / 100);

    let selection = `${match.home.name} Menang (1)`;
    let pickType = '1';
    let pickProb = pHome;
    let pickOdds = oHome;

    if (pAway > pHome + 3) {
      selection = `${match.away.name} Menang (2)`;
      pickType = '2';
      pickProb = pAway;
      pickOdds = oAway;
    } else if (match.hasDraw && pHome >= 38 && pHome < 55) {
      selection = `${match.home.name} / Seri (1X)`;
      pickType = '1X';
      pickProb = +(pHome + pDraw).toFixed(1);
      pickOdds = +(Math.max(1.18, probToOdds(pickProb / 100))).toFixed(2);
    } else if (match.hasDraw && pAway >= 38 && pAway < 52 && pAway >= pHome) {
      selection = `${match.away.name} / Seri (X2)`;
      pickType = 'X2';
      pickProb = +(pAway + pDraw).toFixed(1);
      pickOdds = +(Math.max(1.18, probToOdds(pickProb / 100))).toFixed(2);
    }

    const confidence = Math.round(Math.max(52, Math.min(91, 44 + pickProb * 0.52)));
    let risk = 'Pantau';
    if (confidence >= 79) risk = 'Aman';
    else if (confidence >= 70 && pickOdds >= 1.55) risk = 'Value';
    else if (confidence < 63) risk = 'Berisiko';

    const scoreRes = isBasket
      ? { score: `${Math.round(adjHomeXg)} - ${Math.round(adjAwayXg)}`, altScores: [], reason: `Disesuaikan faktor kondisi skuad (${hw.penaltyPct}% vs ${aw.penaltyPct}%).` }
      : pickRealisticScore(poisson, { pickType, pHome, pDraw, pAway, sport: match.sport });

    const breakdown = buildMatchBreakdown({
      homeName: match.home.name,
      awayName: match.away.name,
      sport: match.sport,
      hasDraw: match.hasDraw,
      homeRecord: match.home.record || '',
      awayRecord: match.away.record || '',
      homeXg: adjHomeXg,
      awayXg: adjAwayXg,
      pHome: Math.round(pHome),
      pDraw: Math.round(pDraw),
      pAway: Math.round(pAway),
      poisson,
      status: match.status,
      score: match.score,
    });

    // Sisipkan catatan faktor pelemahan ke penjelasan tim menang/kalah
    if (hw.reasons.length) {
      breakdown.awayWin += ` Faktor pelemahan ${match.home.name}: ${hw.reasons.join(', ')}.`;
    }
    if (aw.reasons.length) {
      breakdown.homeWin += ` Faktor pelemahan ${match.away.name}: ${aw.reasons.join(', ')}.`;
    }

    return {
      homeXg: adjHomeXg,
      awayXg: adjAwayXg,
      homeWeakness: hw,
      awayWeakness: aw,
      probs: { homePct: +pHome.toFixed(1), drawPct: +pDraw.toFixed(1), awayPct: +pAway.toFixed(1) },
      odds: { home: oHome, draw: oDraw, away: oAway },
      pick: {
        selection,
        type: pickType,
        odds: pickOdds,
        probPct: Math.round(pickProb),
        confidence,
        risk,
        predictedScore: match.status === 'LIVE' || match.status === 'FINISHED' ? match.score : scoreRes.score,
        scoreAlternatives: scoreRes.altScores,
        scoreRationale: scoreRes.reason,
      },
      poisson,
      breakdown,
    };
  }

  return {
    poissonPMF,
    analyzePoisson,
    estimateAttackDefenseXg,
    computeWeaknessAdjustment,
    recalculateWithWeakness,
    pickRealisticScore,
    buildMatchBreakdown,
    probToOdds,
    oddsToProb,
    removeVig,
    calculateValueEdge,
    summarizeSlip,
  };
})();

window.EdgeMath = EdgeMath;
