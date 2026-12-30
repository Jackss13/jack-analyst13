"""Vercel Serverless Function — /api/ai
Jack AI: Asisten analisis olahraga berbasis data real-time.
Mendukung 2 mode:
1. Gemini AI Live (otomatis aktif jika environment variable GEMINI_API_KEY diisi di Vercel)
2. Jack AI Engine (analitik natural-language otomatis berbasis data real-time, aktif 100% tanpa API key)
Menggunakan Python 3 standard library saja.
"""

from __future__ import annotations

from http.server import BaseHTTPRequestHandler
import json
import os
import re
import urllib.error
import urllib.request

GEMINI_MODEL = os.environ.get("GEMINI_MODEL", "gemini-2.0-flash").strip() or "gemini-2.0-flash"


def _get_gemini_key() -> str:
    return (os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY") or "").strip()


def _call_gemini(system_prompt: str, user_prompt: str, api_key: str) -> tuple[bool, str]:
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{GEMINI_MODEL}:generateContent?key={api_key}"
    payload = {
        "system_instruction": {"parts": [{"text": system_prompt}]},
        "contents": [{"role": "user", "parts": [{"text": user_prompt}]}],
        "generationConfig": {
            "temperature": 0.45,
            "maxOutputTokens": 700,
        },
    }
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=18.0) as resp:
            body = json.loads(resp.read().decode("utf-8"))
            cands = body.get("candidates") or []
            if not cands:
                return False, "No candidates returned"
            parts = (cands[0].get("content") or {}).get("parts") or []
            text = "".join(str(p.get("text") or "") for p in parts).strip()
            if not text:
                return False, "Empty response"
            return True, text
    except urllib.error.HTTPError as e:
        return False, f"HTTP {e.code}"
    except Exception as e:
        return False, str(e)


def _fmt_num(val, digits: int = 2) -> str:
    try:
        return f"{float(val):.{digits}f}"
    except (TypeError, ValueError):
        return "-"


def _summarize_form(form_list) -> tuple[str, int]:
    if not isinstance(form_list, list) or not form_list:
        return "", 0
    clean = [str(x).upper() for x in form_list[-5:] if str(x).upper() in ("W", "D", "L")]
    if not clean:
        return "", 0
    w = clean.count("W")
    d = clean.count("D")
    l = clean.count("L")
    pts = w * 3 + d
    id_map = {"W": "M", "D": "S", "L": "K"}
    seq = "".join(id_map[x] for x in clean)
    return f"{seq} ({w}M-{d}S-{l}K, {pts} poin)", pts


def _summarize_h2h(h2h_list: list) -> str:
    if not isinstance(h2h_list, list) or not h2h_list:
        return ""
    w = sum(1 for h in h2h_list if str(h.get("result") or "").upper() == "W")
    d = sum(1 for h in h2h_list if str(h.get("result") or "").upper() in ("D", "T"))
    l = sum(1 for h in h2h_list if str(h.get("result") or "").upper() == "L")
    latest = h2h_list[0]
    latest_txt = f"terakhir {latest.get('score') or '-'} ({latest.get('date') or ''})" if latest.get("score") else ""
    parts = [f"{len(h2h_list)} pertemuan terakhir"]
    if (w + d + l) > 0:
        parts.append(f"rekor {w}M-{d}S-{l}K")
    if latest_txt:
        parts.append(latest_txt)
    return ", ".join(parts)


def _build_local_match_analysis(m: dict) -> str:
    home = m.get("home") or {}
    away = m.get("away") or {}
    h_name = home.get("name") or "Tuan Rumah"
    a_name = away.get("name") or "Tamu"
    league = m.get("league") or "Liga"
    status = m.get("status") or "TODAY"
    score = m.get("score")
    pick = m.get("pick") or {}
    odds = m.get("odds") or {}
    probs = m.get("probs") or {}
    bd = m.get("breakdown") or {}
    wk = m.get("weaknessMeta") or {}
    ls = m.get("liveStats") or {}
    sd = m.get("summaryData") or {}
    sport = m.get("sport") or "football"

    header_tag = "Briefing Live AI Scout" if status == "LIVE" else ("Review Hasil AI Scout" if status == "FINISHED" else "Laporan Pre-Match AI Scout")
    lines = [
        f"**{header_tag} — {h_name} vs {a_name}** ({league})",
    ]

    if status == "LIVE":
        lines.append(
            f"• **Kondisi Live:** Berjalan ({m.get('clock') or 'LIVE'}) dengan skor sementara **{score or '-'}**."
        )
        h_ls = ls.get("home") or {}
        a_ls = ls.get("away") or {}
        if sport == "football" and (h_ls.get("corners") is not None or a_ls.get("corners") is not None):
            hc = h_ls.get("corners") if h_ls.get("corners") is not None else 0
            ac = a_ls.get("corners") if a_ls.get("corners") is not None else 0
            press = h_name if hc > ac + 1 else (a_name if ac > hc + 1 else "cukup berimbang")
            lines.append(
                f"• **Momentum Corner Kick:** {h_name} **{hc}** – **{ac}** {a_name} (tekanan serangan cenderung ke **{press}**)."
            )
        hy, hr = int(h_ls.get("yellow") or 0), int(h_ls.get("red") or 0)
        ay, ar = int(a_ls.get("yellow") or 0), int(a_ls.get("red") or 0)
        if hy or hr or ay or ar:
            card_note = []
            if hr > 0:
                card_note.append(f"{h_name} kehilangan pemain (**{hr} kartu merah**)")
            if ar > 0:
                card_note.append(f"{a_name} kehilangan pemain (**{ar} kartu merah**)")
            extra = f" — {' & '.join(card_note)} sehingga dinamika laga bisa bergeser." if card_note else "."
            lines.append(
                f"• **Disiplin & Kartu:** {h_name} ({hy}K/{hr}M) vs {a_name} ({ay}K/{ar}M){extra}"
            )
    elif status == "FINISHED":
        lines.append(f"• **Hasil Akhir:** Skor resmi **{score or '-'}** ({m.get('clock') or 'FT'}).")
    else:
        lines.append(f"• **Jadwal Kickoff:** {m.get('timeLabel') or m.get('clock') or 'Akan bertanding'}.")

    # 1. Klasemen & Tren Form Terkini
    h_rank, a_rank = home.get("rank"), away.get("rank")
    h_rec, a_rec = home.get("record") or "", away.get("record") or ""
    h_form_txt, h_pts = _summarize_form(home.get("form"))
    a_form_txt, a_pts = _summarize_form(away.get("form"))
    if h_rank or a_rank or h_rec or a_rec:
        bits = []
        h_lbl = f"#{h_rank} " if h_rank else ""
        a_lbl = f"#{a_rank} " if a_rank else ""
        bits.append(f"{h_lbl}{h_name}{f' ({h_rec})' if h_rec else ''}")
        bits.append(f"{a_lbl}{a_name}{f' ({a_rec})' if a_rec else ''}")
        lines.append(f"• **Posisi & Rekor Musim:** {' vs '.join(bits)}.")
    if h_form_txt or a_form_txt:
        momentum = ""
        if h_form_txt and a_form_txt:
            diff_p = h_pts - a_pts
            if diff_p >= 4:
                momentum = f" Momentum jelas memihak **{h_name}**."
            elif diff_p <= -4:
                momentum = f" Momentum jelas memihak **{a_name}**."
            else:
                momentum = " Tren 5 laga terakhir relatif berimbang."
        lines.append(
            f"• **Tren Form Terakhir:** {h_name}: {h_form_txt or '-'} | {a_name}: {a_form_txt or '-'}.{momentum}"
        )

    # 2. Kekuatan, Peluang & Proyeksi xG
    p_h = probs.get("home")
    p_d = probs.get("draw")
    p_a = probs.get("away")
    if p_h is not None and p_a is not None:
        if m.get("hasDraw") and p_d is not None:
            lines.append(
                f"• **Peluang Model (tanpa margin):** {h_name} **{p_h}%** (Ref {_fmt_num(odds.get('home'))}) · Seri **{p_d}%** (Ref {_fmt_num(odds.get('draw'))}) · {a_name} **{p_a}%** (Ref {_fmt_num(odds.get('away'))})."
            )
        else:
            lines.append(
                f"• **Peluang Model (tanpa margin):** {h_name} **{p_h}%** (Ref {_fmt_num(odds.get('home'))}) · {a_name} **{p_a}%** (Ref {_fmt_num(odds.get('away'))})."
            )

    if home.get("xg") is not None and away.get("xg") is not None:
        total_xg = round(float(home["xg"]) + float(away["xg"]), 2)
        h_gf = home.get("goalsFor")
        a_gf = away.get("goalsFor")
        gf_note = f" (rata-rata cetak {_fmt_num(h_gf)} vs {_fmt_num(a_gf)}/laga)" if (h_gf is not None and a_gf is not None) else ""
        lines.append(
            f"• **Proyeksi xG / Produktivitas:** {h_name} **{_fmt_num(home['xg'])}** vs {a_name} **{_fmt_num(away['xg'])}** (total **{total_xg}**){gf_note}."
        )

    # 3. Cross-Check Model vs ESPN Win Predictor & Line Pasar
    pred = sd.get("predictor") or {}
    if pred.get("homePct") is not None and p_h is not None:
        eh = round(float(pred["homePct"]), 1)
        ea = round(float(pred["awayPct"]), 1) if pred.get("awayPct") is not None else None
        gap = eh - float(p_h)
        if abs(gap) <= 6:
            sync_txt = "sejalan (sinyal konfirmasi kuat)"
        elif gap > 6:
            sync_txt = f"ESPN lebih condong ke {h_name} (+{abs(gap):.1f}%)"
        else:
            sync_txt = f"model kita lebih percaya {h_name} (+{abs(gap):.1f}% vs ESPN)"
        lines.append(
            f"• **Validasi ESPN Predictor:** {h_name} **{eh}%**{f' vs {a_name} **{ea}%**' if ea is not None else ''} — {sync_txt}."
        )

    mkt = sd.get("market") or {}
    mkt_ou = mkt.get("overUnder") if mkt.get("overUnder") is not None else m.get("marketOverUnder")
    if mkt_ou is not None or mkt.get("details"):
        prov = mkt.get("provider") or m.get("marketProvider") or "Konsensus Pasar"
        mkt_bits = []
        if mkt.get("details"):
            mkt_bits.append(f"spread **{mkt.get('details')}**")
        if mkt_ou is not None:
            over_o = mkt.get("overOdds") if mkt.get("overOdds") is not None else m.get("marketOverOdds")
            mkt_bits.append(f"O/U **{mkt_ou}**{f' (@{_fmt_num(over_o)})' if over_o else ''}")
        lines.append(f"• **Pembacaan Pasar ({prov}):** {', '.join(mkt_bits)}.")

    # 4. H2H Resmi
    h2h_summary = _summarize_h2h(sd.get("h2h") or [])
    if h2h_summary:
        lines.append(f"• **Head-to-Head Resmi:** {h2h_summary}.")

    # 5. Skuad, Cedera, Skorsing, Lineup & Intelijen Media
    h_pen = int((wk.get("home") or {}).get("penaltyPct") or 0)
    a_pen = int((wk.get("away") or {}).get("penaltyPct") or 0)
    if h_pen > 0 or a_pen > 0:
        wk_parts = []
        if h_pen > 0:
            wk_parts.append(f"{h_name} (-{h_pen}%)")
        if a_pen > 0:
            wk_parts.append(f"{a_name} (-{a_pen}%)")
        lines.append(
            f"• **Pelemahan Skuad Otomatis:** {' & '.join(wk_parts)} karena cedera/skorsing/rotasi/krisis/jadwal padat."
        )

    inj_groups = sd.get("injuries") or []
    if inj_groups:
        inj_bits = []
        for grp in inj_groups[:2]:
            pls = [str(p.get("name") or "").strip() for p in (grp.get("players") or [])[:3] if p.get("name")]
            if pls:
                inj_bits.append(f"{grp.get('team') or 'Tim'}: {', '.join(pls)}")
        if inj_bits:
            lines.append(f"• **Pemain Absen / Diragukan:** {' | '.join(inj_bits)}.")

    lineups = sd.get("lineups") or {}
    if lineups.get("home") or lineups.get("away"):
        hf = (lineups.get("home") or {}).get("formation") or "resmi"
        af = (lineups.get("away") or {}).get("formation") or "resmi"
        lines.append(f"• **Status Starting XI:** Lineup sudah diumumkan ({h_name} `{hf}` vs {a_name} `{af}`).")
    elif status in ("TODAY", "TOMORROW"):
        lines.append("• **Status Starting XI:** Belum diumumkan resmi — cek ulang ±45–60 menit jelang kickoff untuk antisipasi rotasi.")

    media_items = sd.get("media") or []
    if media_items:
        top_news = media_items[0]
        sigs = ", ".join(top_news.get("signals") or [])
        lines.append(
            f"• **Pantauan Media ({top_news.get('source') or 'Berita'}):** \"{str(top_news.get('title') or '')[:95]}\"{f' [{sigs}]' if sigs else ''}."
        )

    # 6. Gol & BTTS
    ou = bd.get("overUnder")
    btts = bd.get("btts")
    if ou or btts:
        gol_bits = []
        if ou:
            gol_bits.append(f"**{ou.get('verdict')}** ({ou.get('pct')}%)")
        if btts:
            gol_bits.append(f"**{btts.get('verdict')}** ({btts.get('pct')}%)")
        lines.append(f"• **Arah Gol & BTTS:** {' · '.join(gol_bits)}.")

    # 7. Titik Pengamatan Taktis Pre-Match
    watch = []
    if sport == "football":
        if home.get("xg") is not None and away.get("xg") is not None:
            tot = float(home["xg"]) + float(away["xg"])
            if tot >= 3.0:
                watch.append("Tempo cenderung terbuka — peluang gol bisa datang di kedua babak")
            elif tot <= 2.15:
                watch.append("Berpotensi ketat & minim peluang bersih; gol pertama sangat menentukan")
        if h_pen >= 10 or a_pen >= 10:
            weak_tm = h_name if h_pen >= a_pen else a_name
            watch.append(f"Perhatikan kedalaman skuad {weak_tm} terutama setelah menit ke-60")
        if status == "LIVE" and (int((ls.get("home") or {}).get("red") or 0) or int((ls.get("away") or {}).get("red") or 0)):
            watch.append("Efek kartu merah membuat tim unggul jumlah pemain dominan penguasaan & corner")
    if watch:
        lines.append(f"• **Titik Amati AI:** {'; '.join(watch)}.")

    # 8. Rekomendasi Utama
    sel = pick.get("selection") or "-"
    code = pick.get("code") or ""
    p_odds = _fmt_num(pick.get("odds"))
    p_prob = pick.get("probPct") or "-"
    p_conf = pick.get("confidence") or "-"
    reason = pick.get("recReason") or ""
    pred_sc = pick.get("predictedScore") or ""
    lines.append(
        f"\n**Rekomendasi Utama:** {f'[{code}] ' if code else ''}**{sel}** @ **{p_odds}** (peluang **{p_prob}%**, keyakinan **{p_conf}%**{f', skor proyeksi **{pred_sc}**' if pred_sc else ''})."
    )
    if reason:
        lines.append(f"Alasan: {reason}")

    # 9. Catatan Risiko Jujur
    risk = pick.get("risk") or "Pantau"
    if risk == "Berisiko":
        risk_msg = "Margin tipis & variansi tinggi — cocok dipantau saja atau jangan dipaksakan."
    elif h_pen >= 12 or a_pen >= 12:
        risk_msg = "Ada sinyal pelemahan skuad cukup besar; pastikan lineup resmi sudah sesuai sebelum mengacu penuh."
    elif status == "LIVE":
        risk_msg = "Laga sedang berlangsung; kartu, penalti, dan pergantian pemain bisa mengubah arah laga kapan saja."
    else:
        risk_msg = "Olahraga selalu punya faktor tak terduga (kartu merah dini, penalti, rotasi mendadak). Gunakan sebagai bahan analisis, bukan jaminan pasti."
    lines.append(f"\n**Catatan Risiko:** {risk_msg}")
    return "\n".join(lines)


def _match_score(m: dict) -> float:
    pick = m.get("pick") or {}
    conf = float(pick.get("confidence") or 0)
    prob = float(pick.get("probPct") or 0)
    risk = pick.get("risk") or ""
    bonus = 8.0 if risk == "Aman" else (4.0 if risk == "Value" else 0.0)
    return conf * 0.55 + prob * 0.45 + bonus


def _find_mentioned_match(question_low: str, matches: list[dict]) -> dict | None:
    best = None
    best_len = 0
    for m in matches:
        hn = str((m.get("home") or {}).get("name") or "").lower()
        an = str((m.get("away") or {}).get("name") or "").lower()
        for nm in (hn, an):
            if len(nm) >= 4 and nm in question_low and len(nm) > best_len:
                best = m
                best_len = len(nm)
    return best


def _build_local_chat_reply(question: str, focused_match: dict | None, matches: list[dict]) -> str:
    q = (question or "").strip()
    ql = q.lower()

    # Jika pengguna menanyakan tim spesifik yang ada di daftar laga
    if not focused_match and matches:
        mentioned = _find_mentioned_match(ql, matches)
        if mentioned and any(k in ql for k in ("analisis", "gimana", "bagaimana", "prediksi", "menang", "kenapa", "saran", "odds", "skor", "vs", "kartu", "corner")):
            return _build_local_match_analysis(mentioned)

    # Jika sedang fokus ke satu laga
    if focused_match:
        h_name = (focused_match.get("home") or {}).get("name") or "Home"
        a_name = (focused_match.get("away") or {}).get("name") or "Away"
        if any(k in ql for k in ("over", "under", "gol", "btts", "kedua tim")):
            bd = focused_match.get("breakdown") or {}
            ou = bd.get("overUnder") or {}
            btts = bd.get("btts") or {}
            parts = [f"**Analisis Gol — {h_name} vs {a_name}**"]
            if ou:
                parts.append(f"• **{ou.get('verdict')} ({ou.get('pct')}%)** — {ou.get('reason') or ''}")
            if btts:
                parts.append(f"• **{btts.get('verdict')} ({btts.get('pct')}%)** — {btts.get('reason') or ''}")
            if len(parts) == 1:
                parts.append("Cabang olahraga ini tidak menggunakan analisis Over/Under 2.5 & BTTS standar sepak bola.")
            return "\n".join(parts)
        if any(k in ql for k in ("kartu", "corner", "sudut", "statistik", "live", "skor")):
            ls = focused_match.get("liveStats") or {}
            hl, al = ls.get("home") or {}, ls.get("away") or {}
            if focused_match.get("status") != "LIVE":
                return f"Laga **{h_name} vs {a_name}** belum berstatus LIVE ({focused_match.get('clock') or 'terjadwal'}). Statistik kartu & corner live akan otomatis muncul begitu kickoff."
            return (
                f"**Pantauan LIVE — {h_name} vs {a_name}** (Skor **{focused_match.get('score') or '-'}**, {focused_match.get('clock') or 'LIVE'})\n"
                f"• **Kartu Kuning:** {h_name} {int(hl.get('yellow') or 0)} – {int(al.get('yellow') or 0)} {a_name}\n"
                f"• **Kartu Merah:** {h_name} {int(hl.get('red') or 0)} – {int(al.get('red') or 0)} {a_name}\n"
                f"• **Corner Kick:** {h_name} {hl.get('corners') if hl.get('corners') is not None else '-'} – {al.get('corners') if al.get('corners') is not None else '-'} {a_name}"
            )
        return _build_local_match_analysis(focused_match)

    # Filter aktif (tanpa selesai)
    active = [m for m in matches if m.get("status") in ("LIVE", "TODAY", "TOMORROW")]
    if not active:
        return (
            "Belum ada pertandingan aktif yang dimuat saat ini. "
            "Klik **Refresh Live** di bar atas atau tambahkan laga manual lewat **+ Input Laga**, lalu tanyakan lagi ke saya!"
        )

    # Intent 1: Laga LIVE
    if re.search(r"\b(live|sedang main|berlangsung|sekarang)\b", ql):
        lives = [m for m in active if m.get("status") == "LIVE"]
        if not lives:
            return "Saat ini belum ada pertandingan yang berstatus **LIVE**. Coba cek **jadwal 7 hari ke depan** atau tanyakan *\"laga paling aman hari ini\"*."
        lines = [f"**Pantauan {len(lives)} Laga LIVE Saat Ini:**"]
        for m in lives[:6]:
            h = (m.get("home") or {}).get("name")
            a = (m.get("away") or {}).get("name")
            p = m.get("pick") or {}
            ls = m.get("liveStats") or {}
            hl, al = ls.get("home") or {}, ls.get("away") or {}
            extra = []
            if hl.get("corners") is not None or al.get("corners") is not None:
                extra.append(f"Corner {hl.get('corners') or 0}-{al.get('corners') or 0}")
            if (hl.get("red") or 0) or (al.get("red") or 0):
                extra.append(f"Merah {hl.get('red') or 0}-{al.get('red') or 0}")
            extra_txt = f" ({', '.join(extra)})" if extra else ""
            lines.append(
                f"• **{h} vs {a}** [{m.get('score') or '-'}] {m.get('clock')}{extra_txt} → **{p.get('code') or ''} {p.get('selection')}** @{_fmt_num(p.get('odds'))}"
            )
        return "\n".join(lines)

    # Intent 2: Over 2.5 / Gol Banyak
    if re.search(r"\b(over|gol banyak|hujan gol|o2\.?5|to 2\.?5)\b", ql):
        ou_list = [
            m for m in active
            if m.get("sport") == "football" and (m.get("breakdown") or {}).get("overUnder", {}).get("pct")
            and "over" in str((m.get("breakdown") or {}).get("overUnder", {}).get("verdict") or "").lower()
        ]
        ou_list.sort(key=lambda m: float((m.get("breakdown") or {}).get("overUnder", {}).get("pct") or 0), reverse=True)
        if not ou_list:
            return "Dari daftar laga yang dimuat, belum ada laga sepak bola dengan kecenderungan **Over 2.5** yang cukup kuat. Cek kembali setelah refresh atau pilih laga spesifik."
        lines = ["**Top Peluang Over 2.5 (Berdasarkan Model xG):**"]
        for m in ou_list[:5]:
            h, a = (m.get("home") or {}).get("name"), (m.get("away") or {}).get("name")
            ou = (m.get("breakdown") or {}).get("overUnder") or {}
            lines.append(f"• **{h} vs {a}** ({m.get('league')}) — **{ou.get('pct')}%** ({ou.get('verdict')}) · xG {_fmt_num((m.get('home') or {}).get('xg'))} vs {_fmt_num((m.get('away') or {}).get('xg'))}")
        lines.append("\nTetap perhatikan susunan pemain utama & kondisi cuaca/jadwal padat sebelum mengambil keputusan.")
        return "\n".join(lines)

    # Intent 3: BTTS
    if re.search(r"\b(btts|kedua tim|balas gol)\b", ql):
        btts_list = [
            m for m in active
            if m.get("sport") == "football" and (m.get("breakdown") or {}).get("btts", {}).get("pct")
            and "ya" in str((m.get("breakdown") or {}).get("btts", {}).get("verdict") or "").lower()
        ]
        btts_list.sort(key=lambda m: float((m.get("breakdown") or {}).get("btts", {}).get("pct") or 0), reverse=True)
        if not btts_list:
            return "Belum ada kandidat **BTTS Ya** yang menonjol di daftar laga aktif saat ini."
        lines = ["**Top Peluang BTTS (Kedua Tim Cetak Gol):**"]
        for m in btts_list[:5]:
            h, a = (m.get("home") or {}).get("name"), (m.get("away") or {}).get("name")
            b = (m.get("breakdown") or {}).get("btts") or {}
            lines.append(f"• **{h} vs {a}** ({m.get('league')}) — **{b.get('pct')}%** ({b.get('verdict')})")
        return "\n".join(lines)

    # Intent 4: Cedera / Skorsing / Rotasi / Pelemahan Tim
    if re.search(r"\b(cedera|absen|skors|akumulasi|rotasi|pelapis|lemah|krisis|lelah)\b", ql):
        wk_list = []
        for m in active:
            wm = m.get("weaknessMeta") or {}
            hp = int((wm.get("home") or {}).get("penaltyPct") or 0)
            ap = int((wm.get("away") or {}).get("penaltyPct") or 0)
            if hp > 0 or ap > 0:
                wk_list.append((max(hp, ap), hp, ap, m))
        wk_list.sort(key=lambda x: x[0], reverse=True)
        if not wk_list:
            return "Belum ada sinyal **cedera/skorsing/rotasi** yang terdeteksi otomatis di laga aktif saat ini. Buka detail analisis sebuah laga untuk memicu pemindaian media & ESPN terbaru."
        lines = ["**Tim dengan Sinyal Pelemahan Terbesar (Cedera / Skorsing / Rotasi):**"]
        for _, hp, ap, m in wk_list[:6]:
            h, a = (m.get("home") or {}).get("name"), (m.get("away") or {}).get("name")
            tags = []
            if hp > 0:
                tags.append(f"{h} **-{hp}%**")
            if ap > 0:
                tags.append(f"{a} **-{ap}%**")
            p = m.get("pick") or {}
            lines.append(f"• **{h} vs {a}** ({m.get('league')}): {', '.join(tags)} → Arah: **{p.get('code') or ''} {p.get('selection')}** @{_fmt_num(p.get('odds'))}")
        return "\n".join(lines)

    # Intent 5: Parlay / Kombinasi 3 laga
    if re.search(r"\b(parlay|kombinasi|akumulasi|paket|mix)\b", ql):
        top3 = sorted(active, key=_match_score, reverse=True)[:3]
        comb = 1.0
        lines = ["**Saran Kombinasi 3 Laga (Prioritas Keamanan & Odds Proporsional):**"]
        for i, m in enumerate(top3, 1):
            p = m.get("pick") or {}
            o = float(p.get("odds") or 1.0)
            comb *= o
            lines.append(
                f"{i}. **{m.get('home', {}).get('name')} vs {m.get('away', {}).get('name')}** ({m.get('league')}) — **{p.get('code') or ''} {p.get('selection')}** @**{_fmt_num(o)}** (Peluang {p.get('probPct')}%)"
            )
        lines.append(f"\nRasio kombinasi referensi: **{_fmt_num(comb)}x**")
        lines.append("Catatan: Kombinasi menggandakan risiko secara eksponensial — tetap perlakukan ini sebagai bahan diskusi analitik, bukan jaminan.")
        return "\n".join(lines)

    # Default / Safest Picks today
    top_safe = sorted(active, key=_match_score, reverse=True)[:5]
    lines = ["**5 Laga Paling Menarik & Terukur Menurut Jack AI:**"]
    for i, m in enumerate(top_safe, 1):
        p = m.get("pick") or {}
        lines.append(
            f"{i}. **{m.get('home', {}).get('name')} vs {m.get('away', {}).get('name')}** ({m.get('league')}, {m.get('clock')})\n"
            f"   → **{p.get('code') or ''} {p.get('selection')}** @**{_fmt_num(p.get('odds'))}** · Peluang **{p.get('probPct')}%** · Keyakinan **{p.get('confidence')}%**"
        )
    lines.append("\nKamu bisa tanya lebih spesifik misalnya: *\"over 2.5 terbaik\"*, *\"cek tim cedera/rotasi\"*, *\"kombinasi 3 laga\"*, atau pilih satu laga di dropdown untuk analisis mendalam.")
    return "\n".join(lines)


def handle_ai_request(body: dict) -> dict:
    action = str(body.get("action") or "chat").lower()
    question = str(body.get("question") or "").strip()[:800]
    match = body.get("match") if isinstance(body.get("match"), dict) else None
    matches = body.get("matches") if isinstance(body.get("matches"), list) else []
    history = body.get("history") if isinstance(body.get("history"), list) else []

    api_key = _get_gemini_key()
    if api_key:
        system_prompt = (
            "Kamu adalah Jack AI, pengamat & analis olahraga profesional kelas atas berbahasa Indonesia di aplikasi Jack Analyst. "
            "Kamu handal mengamati laga sebelum kickoff (pre-match scout) maupun saat berlangsung (live). "
            "Jawab ringkas, tajam, objektif, dan terstruktur dengan bullet point. "
            "GUNAKAN HANYA data real-time yang diberikan pada konteks JSON (jangan mengarang skor, cedera, lineup, berita, atau odds yang tidak ada). "
            "Periksa secara cermat: posisi klasemen & tren form 5 laga, proyeksi xG vs rata-rata gol, perbandingan model vs ESPN Predictor & odds pasar, "
            "Head-to-Head, daftar cedera/skorsing/rotasi/krisis dari media, status starting XI, serta momentum kartu & corner bila LIVE. "
            "Jelaskan alasan statistik di balik rekomendasi (M1, 1X, X2, 12, TO 2.5, BTTS Ya, dll.), titik amati taktis di lapangan, "
            "dan selalu sertakan catatan risiko secara jujur tanpa pernah menjanjikan hasil pasti."
        )
        ctx = {
            "action": action,
            "focusedMatch": match,
            "topActiveMatches": matches[:25],
            "recentConversation": history[-6:],
        }
        if action == "analyze" and match:
            user_prompt = (
                "Susun Laporan Pre-Match / Live AI Scout lengkap untuk `focusedMatch` mencakup:\n"
                "1. Pengamatan Form, Klasemen & Proyeksi xG\n"
                "2. Validasi ESPN Predictor, Line Pasar & Head-to-Head (bila tersedia)\n"
                "3. Sinyal Skuad (cedera, skorsing, rotasi/pelapis, lineup, media) atau Momentum Live (kartu & corner)\n"
                "4. Arah Gol (Over/Under & BTTS) & Titik Amati Taktis di lapangan\n"
                "5. Rekomendasi Utama + Catatan Risiko Jujur\n\nDATA JSON:\n"
                + json.dumps(ctx, ensure_ascii=False)
            )
        else:
            user_prompt = (
                f"Pertanyaan pengguna: {question or 'Berikan ringkasan laga paling aman hari ini.'}\n\n"
                "DATA JSON:\n" + json.dumps(ctx, ensure_ascii=False)
            )

        ok, reply_or_err = _call_gemini(system_prompt, user_prompt, api_key)
        if ok:
            return {
                "ok": True,
                "mode": "gemini",
                "engineLabel": f"Gemini AI ({GEMINI_MODEL})",
                "reply": reply_or_err,
            }

    # Built-in Jack AI Local Engine (selalu aktif meski belum ada GEMINI_API_KEY)
    if action == "analyze" and match:
        reply = _build_local_match_analysis(match)
    else:
        reply = _build_local_chat_reply(question, match, matches)

    return {
        "ok": True,
        "mode": "local_engine",
        "engineLabel": "Jack AI Engine (Data Real-Time)",
        "reply": reply,
    }


class handler(BaseHTTPRequestHandler):
    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def do_GET(self):
        has_key = bool(_get_gemini_key())
        raw = json.dumps({
            "ok": True,
            "mode": "gemini" if has_key else "local_engine",
            "hasGeminiKey": has_key,
            "model": GEMINI_MODEL if has_key else "jack-ai-local-v1",
            "engineLabel": f"Gemini AI ({GEMINI_MODEL})" if has_key else "Jack AI Engine (Data Real-Time)",
        }, ensure_ascii=False).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_POST(self):
        try:
            length = int(self.headers.get("Content-Length") or 0)
            body_raw = self.rfile.read(min(length, 250_000)) if length > 0 else b"{}"
            body = json.loads(body_raw.decode("utf-8"))
        except Exception:
            body = {}

        payload = handle_ai_request(body if isinstance(body, dict) else {})
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)
