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

GEMINI_MODEL = os.environ.get("GEMINI_MODEL", "").strip()
GEMINI_FALLBACK_MODELS = [
    m for m in (
        GEMINI_MODEL,
        "gemini-2.5-flash",
        "gemini-flash-latest",
        "gemini-2.0-flash",
    ) if m
]
# Deduplikasi sambil menjaga urutan prioritas
_seen_models: set[str] = set()
GEMINI_MODELS = [m for m in GEMINI_FALLBACK_MODELS if not (m in _seen_models or _seen_models.add(m))]


def _get_gemini_key() -> str:
    return (os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY") or "").strip()


def _call_gemini(system_prompt: str, user_prompt: str, api_key: str) -> tuple[bool, str, str]:
    payload = {
        "system_instruction": {"parts": [{"text": system_prompt}]},
        "contents": [{"role": "user", "parts": [{"text": user_prompt}]}],
        "generationConfig": {
            "temperature": 0.45,
            "maxOutputTokens": 900,
        },
    }
    data = json.dumps(payload).encode("utf-8")
    last_err = "Unknown error"

    for model_name in GEMINI_MODELS:
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent"
        req = urllib.request.Request(
            url,
            data=data,
            headers={
                "Content-Type": "application/json",
                "x-goog-api-key": api_key,
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=18.0) as resp:
                body = json.loads(resp.read().decode("utf-8"))
                cands = body.get("candidates") or []
                if not cands:
                    last_err = f"{model_name}: No candidates returned"
                    continue
                parts = (cands[0].get("content") or {}).get("parts") or []
                text = "".join(str(p.get("text") or "") for p in parts).strip()
                if not text:
                    last_err = f"{model_name}: Empty response"
                    continue
                return True, text, model_name
        except urllib.error.HTTPError as e:
            last_err = f"{model_name}: HTTP {e.code}"
            # Jika key salah/unauthorized (401/403), jangan buang waktu coba model lain
            if e.code in (401, 403):
                return False, last_err, model_name
            continue
        except Exception as e:
            last_err = f"{model_name}: {e}"
            continue

    return False, last_err, GEMINI_MODELS[0]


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


_TEAM_ALIASES = {
    "mu": ["man united", "manchester united", "man utd"],
    "man utd": ["man united", "manchester united"],
    "united": ["man united", "manchester united"],
    "city": ["man city", "manchester city"],
    "man city": ["man city", "manchester city"],
    "barca": ["barcelona"],
    "barça": ["barcelona"],
    "madrid": ["real madrid"],
    "atm": ["atletico", "atlético"],
    "atletico": ["atletico", "atlético"],
    "juve": ["juventus"],
    "inter": ["inter milan", "internazionale", "inter"],
    "milan": ["ac milan", "milan"],
    "psg": ["paris", "psg"],
    "spurs": ["tottenham"],
    "gunners": ["arsenal"],
    "the blues": ["chelsea"],
    "pool": ["liverpool"],
    "wolves": ["wolverhampton", "wolves"],
    "newcastle": ["newcastle"],
    "villa": ["aston villa"],
    "nassr": ["al-nassr", "al nassr"],
    "hilal": ["al-hilal", "al hilal"],
    "ittihad": ["al-ittihad", "al ittihad"],
    "ahli": ["al-ahli", "al ahli"],
    "ahly": ["al ahly", "al-ahly"],
    "lakers": ["lakers"],
    "celtics": ["celtics"],
    "warriors": ["warriors"],
    "bucks": ["bucks"],
    "nuggets": ["nuggets"],
    "heat": ["heat"],
    "bulls": ["bulls"],
}

_LEAGUE_PATTERNS = [
    (r"\b(premier league|liga inggris|epl|inggris)\b", "premier league", "Premier League"),
    (r"\b(championship|divisi 2 inggris|efl)\b", "championship", "EFL Championship"),
    (r"\b(la liga|laliga 2|laliga2|divisi 2 spanyol)\b", "laliga 2", "LaLiga 2"),
    (r"\b(la liga|laliga|liga spanyol|spanyol)\b", "la liga", "La Liga"),
    (r"\b(serie a|liga italia|italia)\b", "serie a", "Serie A"),
    (r"\b(bundesliga|liga jerman|jerman)\b", "bundesliga", "Bundesliga"),
    (r"\b(ligue 1|liga prancis|prancis|perancis)\b", "ligue 1", "Ligue 1"),
    (r"\b(liga portugal|portugal|primeira)\b", "portugal", "Liga Portugal"),
    (r"\b(liga indonesia|liga 1|idn|persib|persija|persebaya|arema)\b", "indonesia", "Liga 1 Indonesia"),
    (r"\b(a-league|australia|a league)\b", "a-league", "A-League Men"),
    (r"\b(liga arab|saudi|arab saudi|spl)\b", "saudi", "Saudi Pro League"),
    (r"\b(caf|mesir|afrika)\b", "caf", "CAF (Afrika & Mesir)"),
    (r"\b(ucl|champions league|liga champions)\b", "champions league", "Champions League"),
    (r"\b(uel|europa league|liga europa)\b", "europa league", "Europa League"),
    (r"\b(nba|basket|basketball)\b", "nba", "NBA"),
    (r"\b(nhl|hoki|hockey|ice hockey)\b", "nhl", "NHL"),
    (r"\b(atp|tenis|tennis)\b", "atp", "ATP Tour"),
]

_GLOSSARY = [
    (r"\b(xg|expected goals?)\b", "**xG (Expected Goals)** adalah perkiraan jumlah gol yang layak tercipta dari kualitas peluang sebuah tim. Di Jack Analyst, xG dihitung memakai model *Dixon-Coles* dari rata-rata gol/kebobolan klasemen asli, odds pasar, serta penyesuaian cedera/rotasi."),
    (r"\bbtts\b", "**BTTS (Both Teams To Score)** berarti *kedua tim sama-sama mencetak minimal 1 gol*. **BTTS Ya** cocok saat kedua tim produktif & pertahanan kurang rapat; **BTTS Tidak** cocok saat salah satu tim dominan clean sheet atau laga diprediksi minim gol."),
    (r"\b(1x|double chance)\b", "**1X** (*Double Chance Tuan Rumah*) menang jika **Tuan Rumah menang ATAU Seri**. Cocok saat tuan rumah lebih kuat tapi ada risiko imbang."),
    (r"\bx2\b", "**X2** (*Double Chance Tamu*) menang jika **Tim Tamu menang ATAU Seri**. Cocok saat tim tamu solid atau tuan rumah melemah karena cedera/rotasi."),
    (r"\b12\b", "**12** berarti *salah satu tim menang (tidak boleh seri)*. Cocok untuk laga terbuka atau saat peluang imbang kecil."),
    (r"\b(m1|m2)\b", "**M1** = Tuan Rumah (Home) menang. **M2** = Tim Tamu (Away) menang."),
    (r"\b(to\s*2[.,]5|over\s*2[.,]5|o\s*2[.,]5)\b", "**TO 2.5 / Over 2.5** berarti total gol pertandingan **minimal 3 gol** (contoh: 2-1, 3-0, 2-2)."),
    (r"\b(tu\s*2[.,]5|under\s*2[.,]5|u\s*2[.,]5)\b", "**TU 2.5 / Under 2.5** berarti total gol pertandingan **maksimal 2 gol** (contoh: 0-0, 1-0, 1-1, 2-0)."),
    (r"\b(dixon|poisson)\b", "**Model Dixon-Coles / Poisson** adalah rumus statistik sepak bola yang memprediksi probabilitas skor (0-0 sampai 6-6) berdasarkan kekuatan serangan & pertahanan masing-masing tim plus koreksi skor rendah."),
    (r"\b(fair odds|vig|margin|value edge)\b", "**Fair Odds** adalah odds murni tanpa margin/komisi bandar (*vig*). Jika odds pasar **lebih tinggi** dari Fair Odds model, secara matematis itu disebut **Value Edge**."),
]


def _match_score(m: dict) -> float:
    pick = m.get("pick") or {}
    conf = float(pick.get("confidence") or 0)
    prob = float(pick.get("probPct") or 0)
    risk = pick.get("risk") or ""
    bonus = 8.0 if risk == "Aman" else (4.0 if risk == "Value" else 0.0)
    return conf * 0.55 + prob * 0.45 + bonus


def _find_mentioned_matches(question_low: str, matches: list[dict]) -> list[dict]:
    """Mencari semua pertandingan yang cocok dengan nama tim / kode / alias dalam pertanyaan."""
    scored: list[tuple[int, dict]] = []
    q_padded = f" {re.sub(r'[^a-z0-9 ]+', ' ', question_low)} "
    skip_words = {"fc", "sc", "cf", "ac", "as", "al", "de", "la", "the", "city", "real", "club", "sporting", "athletic"}

    # Ekspansi alias bila pengguna pakai singkatan/julukan
    alias_targets: list[str] = []
    for key, targets in _TEAM_ALIASES.items():
        if re.search(rf"\b{re.escape(key)}\b", question_low):
            alias_targets.extend(targets)

    for m in matches:
        home = m.get("home") or {}
        away = m.get("away") or {}
        hn = str(home.get("name") or "").lower()
        an = str(away.get("name") or "").lower()
        hc = str(home.get("code") or "").lower()
        ac = str(away.get("code") or "").lower()
        score = 0

        for nm in (hn, an):
            if not nm:
                continue
            if len(nm) >= 3 and nm in question_low:
                score = max(score, 100 + len(nm))
            for tgt in alias_targets:
                if tgt in nm:
                    score = max(score, 90 + len(tgt))
            for tok in re.split(r"[^a-z0-9]+", nm):
                if len(tok) >= 4 and tok not in skip_words and f" {tok} " in q_padded:
                    score = max(score, 60 + len(tok))

        # Cocokkan kode 3 huruf jika disebut persis sebagai kata utuh
        for cd in (hc, ac):
            if len(cd) >= 3 and re.search(rf"\b{re.escape(cd)}\b", question_low):
                score = max(score, 40)

        if score > 0:
            scored.append((score, m))

    scored.sort(key=lambda x: x[0], reverse=True)
    # Jika ada match spesifik yang sangat cocok, utamakan itu
    if not scored:
        return []
    top_s = scored[0][0]
    return [m for sc, m in scored if sc >= max(40, top_s - 35)][:5]


def _detect_league_filter(ql: str) -> tuple[str | None, str | None]:
    for pat, needle, label in _LEAGUE_PATTERNS:
        if re.search(pat, ql):
            return needle, label
    return None, None


def _answer_focused_match_question(ql: str, m: dict) -> str:
    home = m.get("home") or {}
    away = m.get("away") or {}
    h_name = home.get("name") or "Home"
    a_name = away.get("name") or "Away"
    pick = m.get("pick") or {}
    odds = m.get("odds") or {}
    probs = m.get("probs") or {}
    bd = m.get("breakdown") or {}
    sd = m.get("summaryData") or {}
    wk = m.get("weaknessMeta") or {}
    ls = m.get("liveStats") or {}

    # 1. Pertanyaan spesifik skor
    if re.search(r"\b(skor|score|tebak skor|berapa skor|hasil)\b", ql):
        if m.get("status") == "LIVE":
            return f"Skor **LIVE** saat ini: **{h_name} {m.get('score') or '-'} {a_name}** ({m.get('clock') or 'LIVE'}). Rekomendasi model: **{pick.get('code') or ''} {pick.get('selection')}** @{_fmt_num(pick.get('odds'))}."
        if m.get("status") == "FINISHED":
            return f"Skor akhir resmi: **{h_name} {m.get('score') or '-'} {a_name}** ({m.get('clock') or 'FT'})."
        rat = pick.get("scoreRationale") or ""
        return (
            f"**Proyeksi Skor — {h_name} vs {a_name}**\n"
            f"• Skor paling realistis: **{pick.get('predictedScore') or '-'}** (xG {_fmt_num(home.get('xg'))} vs {_fmt_num(away.get('xg'))})\n"
            f"• Arah utama: **{pick.get('code') or ''} {pick.get('selection')}** @{_fmt_num(pick.get('odds'))}"
            + (f"\n• Dasar: {rat}" if rat else "")
        )

    # 2. Over / Under / BTTS / Gol
    if re.search(r"\b(over|under|gol|btts|kedua tim|hujan gol|o2|u2|to\s*2|tu\s*2)\b", ql):
        ou = bd.get("overUnder") or {}
        btts = bd.get("btts") or {}
        parts = [f"**Analisis Gol — {h_name} vs {a_name}**"]
        if home.get("xg") is not None and away.get("xg") is not None:
            parts.append(f"• Proyeksi xG: **{h_name} {_fmt_num(home.get('xg'))}** vs **{_fmt_num(away.get('xg'))} {a_name}** (total **{round(float(home['xg']) + float(away['xg']), 2)}**)")
        if ou:
            parts.append(f"• **{ou.get('verdict')} ({ou.get('pct')}%)** — {ou.get('reason') or ''}")
        if btts:
            parts.append(f"• **{btts.get('verdict')} ({btts.get('pct')}%)** — {btts.get('reason') or ''}")
        if m.get("marketOverUnder") is not None:
            over_o = m.get("marketOverOdds")
            over_txt = f" (Over @{_fmt_num(over_o)})" if over_o else ""
            parts.append(f"• Line Pasar O/U: **{m.get('marketOverUnder')}**{over_txt}")
        if len(parts) == 1:
            parts.append("Cabang olahraga ini tidak menggunakan analisis Over/Under 2.5 & BTTS standar sepak bola.")
        return "\n".join(parts)

    # 3. Cedera / Skorsing / Rotasi / Lineup / Media
    if re.search(r"\b(cedera|absen|skors|akumulasi|rotasi|pelapis|lineup|susunan|pemain|berita|media|lemah)\b", ql):
        parts = [f"**Kondisi Skuad — {h_name} vs {a_name}**"]
        hp = int((wk.get("home") or {}).get("penaltyPct") or 0)
        ap = int((wk.get("away") or {}).get("penaltyPct") or 0)
        parts.append(f"• Dampak pelemahan otomatis: {h_name} **-{hp}%** | {a_name} **-{ap}%**")
        inj_groups = sd.get("injuries") or []
        if inj_groups:
            for grp in inj_groups[:2]:
                pls = [f"{p.get('name')} ({p.get('status') or p.get('category') or 'absen'})" for p in (grp.get("players") or [])[:5] if p.get("name")]
                if pls:
                    parts.append(f"• **{grp.get('team')}:** {', '.join(pls)}")
        else:
            parts.append("• Daftar nama cedera resmi ESPN belum tersedia / belum dibuka. Buka modal **Analisis** laga ini agar data `/api/summary` termuat penuh.")
        lineups = sd.get("lineups") or {}
        if lineups.get("home") or lineups.get("away"):
            parts.append(f"• **Formasi/Lineup:** {h_name} `{(lineups.get('home') or {}).get('formation') or 'resmi'}` vs {a_name} `{(lineups.get('away') or {}).get('formation') or 'resmi'}`")
        media = sd.get("media") or []
        if media:
            parts.append(f"• **Berita Media:** \"{media[0].get('title')}\" ({media[0].get('source') or 'Media'})")
        return "\n".join(parts)

    # 4. Kartu / Corner / Statistik Live
    if re.search(r"\b(kartu|corner|sudut|statistik|kuning|merah|momentum)\b", ql):
        hl, al = ls.get("home") or {}, ls.get("away") or {}
        if m.get("status") != "LIVE":
            return f"Laga **{h_name} vs {a_name}** belum berstatus LIVE ({m.get('clock') or 'terjadwal'}). Kartu kuning/merah & corner kick akan tampil otomatis saat kickoff."
        return (
            f"**Pantauan LIVE — {h_name} vs {a_name}** (Skor **{m.get('score') or '-'}**, {m.get('clock') or 'LIVE'})\n"
            f"• **Kartu Kuning:** {h_name} {int(hl.get('yellow') or 0)} – {int(al.get('yellow') or 0)} {a_name}\n"
            f"• **Kartu Merah:** {h_name} {int(hl.get('red') or 0)} – {int(al.get('red') or 0)} {a_name}\n"
            f"• **Corner Kick:** {h_name} {hl.get('corners') if hl.get('corners') is not None else '-'} – {al.get('corners') if al.get('corners') is not None else '-'} {a_name}"
        )

    # 5. H2H
    if re.search(r"\b(h2h|head to head|pertemuan|rekor temu|sebelumnya)\b", ql):
        h2h_txt = _summarize_h2h(sd.get("h2h") or [])
        if h2h_txt:
            return f"**Head-to-Head Resmi — {h_name} vs {a_name}:** {h2h_txt}."
        return f"Data Head-to-Head resmi untuk **{h_name} vs {a_name}** belum tersedia di memori chat ini — buka modal **Analisis** laga ini agar `/api/summary` memuat H2H terbaru."

    # 6. Odds / Pasaran
    if re.search(r"\b(odds|pasaran|ref|koefisien|harga)\b", ql):
        lines = [f"**Odds Referensi — {h_name} vs {a_name}** ({m.get('marketProvider') or 'Fair Model'})"]
        if m.get("hasDraw"):
            lines.append(f"• {h_name} (1): **{_fmt_num(odds.get('home'))}** ({probs.get('home')}%) · Seri (X): **{_fmt_num(odds.get('draw'))}** ({probs.get('draw')}%) · {a_name} (2): **{_fmt_num(odds.get('away'))}** ({probs.get('away')}%)")
        else:
            lines.append(f"• {h_name} (1): **{_fmt_num(odds.get('home'))}** ({probs.get('home')}%) · {a_name} (2): **{_fmt_num(odds.get('away'))}** ({probs.get('away')}%)")
        if m.get("marketOverUnder") is not None:
            lines.append(f"• Line Pasar O/U: **{m.get('marketOverUnder')}** (Over @{_fmt_num(m.get('marketOverOdds'))} / Under @{_fmt_num(m.get('marketUnderOdds'))})")
        lines.append(f"• Rekomendasi paling proporsional: **{pick.get('code') or ''} {pick.get('selection')}** @**{_fmt_num(pick.get('odds'))}**")
        return "\n".join(lines)

    # 7. Siapa yang menang / aman gak / saran singkat / kenapa
    if re.search(r"\b(siapa|menang mana|unggulkan|favorit|aman gak|aman ga|layak|ambil apa|saran|pilih apa|m1|m2|1x|x2)\b", ql):
        return (
            f"**Jawaban Singkat — {h_name} vs {a_name}**\n"
            f"• Peluang model: **{h_name} {probs.get('home')}%**"
            + (f" · **Seri {probs.get('draw')}%**" if m.get("hasDraw") else "")
            + f" · **{a_name} {probs.get('away')}%**\n"
            f"• Saran paling aman: **{pick.get('code') or ''} {pick.get('selection')}** @**{_fmt_num(pick.get('odds'))}** (peluang **{pick.get('probPct')}%**, level **{pick.get('risk')}**, keyakinan **{pick.get('confidence')}%**)\n"
            f"• Alasan: {pick.get('recReason') or 'Kombinasi peluang & odds paling seimbang dari model Dixon-Coles.'}\n"
            f"• Skor proyeksi: **{pick.get('predictedScore') or '-'}** *(tetap ada risiko tak terduga seperti kartu/penalti).*"
        )

    # Default untuk laga terfokus: laporan lengkap pre-match / live
    return _build_local_match_analysis(m)


def _build_local_chat_reply(question: str, focused_match: dict | None, matches: list[dict]) -> str:
    q = (question or "").strip()
    ql = q.lower()

    # 0. Sapaan / perkenalan
    if re.fullmatch(r"(halo|hai|hi|hey|hello|p|tes|test|ping|assalamualaikum|pagi|siang|sore|malam|apa kabar|siapa kamu|kamu siapa)[\s!?.]*", ql):
        active_cnt = sum(1 for m in matches if m.get("status") in ("LIVE", "TODAY", "TOMORROW"))
        live_cnt = sum(1 for m in matches if m.get("status") == "LIVE")
        return (
            f"Halo! Saya **Jack AI**, pengamat pertandingan berbasis data real-time.\n"
            f"Saat ini tersedia **{active_cnt} laga aktif** (**{live_cnt} sedang LIVE**) dalam jadwal 7 hari ke depan.\n\n"
            "Coba tanyakan langsung dengan bahasa bebas, misalnya:\n"
            "• *\"Analisis Arsenal\"* atau *\"Skor Liverpool berapa?\"*\n"
            "• *\"Saran Liga Inggris\"* / *\"Jadwal NBA besok\"* / *\"Laga Liga Arab\"*\n"
            "• *\"Peluang Over 2.5\"* / *\"Under 2.5 paling aman\"* / *\"BTTS Ya\"*\n"
            "• *\"Kombinasi 3 laga\"* atau *\"Cek tim cedera/rotasi\"*\n"
            "• *\"Apa itu xG?\"* / *\"Arti 1X?\"*"
        )

    # 1. Penjelasan istilah (glosarium)
    if re.search(r"\b(apa itu|maksudnya|arti|pengertian|jelaskan|beda(?:nya)?)\b", ql):
        for pat, desc in _GLOSSARY:
            if re.search(pat, ql):
                return desc

    # 2. Jika sedang fokus ke satu laga (atau tidak menyebut tim lain secara eksplisit)
    if focused_match:
        return _answer_focused_match_question(ql, focused_match)

    active = [m for m in matches if m.get("status") in ("LIVE", "TODAY", "TOMORROW")]

    # 3. Cek apakah user menyebut nama tim / julukan tertentu di daftar laga
    if active:
        found = _find_mentioned_matches(ql, active)
        if found:
            if len(found) == 1:
                return _answer_focused_match_question(ql, found[0])
            # Jika cocok beberapa laga (misal 2 klub besar disebut atau jadwal tim sama)
            lines = [f"**Ditemukan {len(found)} laga yang cocok dengan pertanyaanmu:**"]
            for m in found[:4]:
                p = m.get("pick") or {}
                lines.append(
                    f"• **{m.get('home', {}).get('name')} vs {m.get('away', {}).get('name')}** ({m.get('league')}, {m.get('clock')})\n"
                    f"  → **{p.get('code') or ''} {p.get('selection')}** @{_fmt_num(p.get('odds'))} · Peluang {p.get('probPct')}% · Skor {p.get('predictedScore') or '-'}"
                )
            lines.append("\nPilih salah satu laga di dropdown **Fokus Analisis** di atas jika ingin dibahas lebih dalam.")
            return "\n".join(lines)

    if not active:
        return (
            "Belum ada pertandingan aktif yang dimuat saat ini. "
            "Klik **Refresh Live** di bar atas atau tambahkan laga manual lewat **+ Input Laga**, lalu tanyakan lagi ke saya!"
        )

    # 4. Deteksi filter liga & filter waktu dari pertanyaan
    league_needle, league_label = _detect_league_filter(ql)
    pool = active
    scope_bits = []
    if league_needle:
        filtered = [m for m in pool if league_needle in str(m.get("league") or "").lower() or league_needle in str(m.get("sport") or "").lower()]
        if not filtered:
            return (
                f"Saat ini belum ada pertandingan **{league_label}** dalam jadwal 7 hari ke depan yang dimuat di feed real-time. "
                "Coba cek liga lain atau tambahkan laga manual di **+ Input Laga**."
            )
        pool = filtered
        scope_bits.append(league_label)

    if re.search(r"\b(besok|tomorrow)\b", ql):
        tmr = [m for m in pool if "besok" in str(m.get("timeLabel") or m.get("clock") or "").lower()]
        if tmr:
            pool = tmr
            scope_bits.append("Besok")
        else:
            return f"Belum ada jadwal **{league_label or 'pertandingan'}** untuk **Besok** di data saat ini."
    elif re.search(r"\b(hari ini|nanti malam|malam ini|today)\b", ql):
        tdy = [m for m in pool if m.get("status") in ("LIVE", "TODAY")]
        if tdy:
            pool = tdy
            scope_bits.append("Hari Ini")

    scope_str = f" ({' • '.join(scope_bits)})" if scope_bits else ""

    # 5. Intent: Laga LIVE / Corner / Kartu live
    if re.search(r"\b(live|sedang main|berlangsung|sekarang|corner|kartu merah|kartu kuning)\b", ql):
        lives = [m for m in pool if m.get("status") == "LIVE"]
        if not lives:
            return f"Saat ini belum ada pertandingan **LIVE**{scope_str}. Coba tanya jadwal **hari ini**, **besok**, atau **laga paling aman**."
        lines = [f"**Pantauan {len(lives)} Laga LIVE{scope_str}:**"]
        for m in lives[:6]:
            h, a = (m.get("home") or {}).get("name"), (m.get("away") or {}).get("name")
            p = m.get("pick") or {}
            ls = m.get("liveStats") or {}
            hl, al = ls.get("home") or {}, ls.get("away") or {}
            extra = []
            if hl.get("corners") is not None or al.get("corners") is not None:
                extra.append(f"Corner {hl.get('corners') or 0}-{al.get('corners') or 0}")
            if (hl.get("yellow") or 0) or (al.get("yellow") or 0):
                extra.append(f"Kuning {hl.get('yellow') or 0}-{al.get('yellow') or 0}")
            if (hl.get("red") or 0) or (al.get("red") or 0):
                extra.append(f"Merah {hl.get('red') or 0}-{al.get('red') or 0}")
            extra_txt = f" ({', '.join(extra)})" if extra else ""
            lines.append(
                f"• **{h} vs {a}** [{m.get('score') or '-'}] {m.get('clock')}{extra_txt} → **{p.get('code') or ''} {p.get('selection')}** @{_fmt_num(p.get('odds'))}"
            )
        return "\n".join(lines)

    # 6. Intent: Under 2.5 / Gol sedikit / Laga ketat
    if re.search(r"\b(under|tu\s*2|u\s*2\.?5|gol sedikit|minim gol|ketat|defensif)\b", ql):
        u_list = [
            m for m in pool
            if m.get("sport") == "football" and (m.get("breakdown") or {}).get("overUnder", {}).get("pct")
            and "under" in str((m.get("breakdown") or {}).get("overUnder", {}).get("verdict") or "").lower()
        ]
        u_list.sort(key=lambda m: float((m.get("breakdown") or {}).get("overUnder", {}).get("pct") or 0), reverse=True)
        if not u_list:
            # Fallback urutkan berdasarkan total xG terendah
            fb = [m for m in pool if m.get("sport") == "football" and (m.get("home") or {}).get("xg") is not None]
            fb.sort(key=lambda m: float(m["home"]["xg"]) + float(m["away"]["xg"]))
            if not fb:
                return f"Belum ada laga sepak bola dengan kecenderungan **Under 2.5**{scope_str}."
            lines = [f"**5 Laga Sepak Bola Paling Ketat / Potensi Gol Rendah{scope_str}:**"]
            for m in fb[:5]:
                tot = float(m["home"]["xg"]) + float(m["away"]["xg"])
                lines.append(f"• **{m['home']['name']} vs {m['away']['name']}** ({m.get('league')}) — total xG **{tot:.2f}** · Skor proyeksi **{(m.get('pick') or {}).get('predictedScore') or '-'}**")
            return "\n".join(lines)
        lines = [f"**Top Peluang Under 2.5{scope_str}:**"]
        for m in u_list[:5]:
            ou = (m.get("breakdown") or {}).get("overUnder") or {}
            lines.append(f"• **{m['home']['name']} vs {m['away']['name']}** ({m.get('league')}) — **{ou.get('pct')}%** ({ou.get('verdict')}) · xG {_fmt_num(m['home'].get('xg'))} vs {_fmt_num(m['away'].get('xg'))}")
        return "\n".join(lines)

    # 7. Intent: Over 2.5 / Gol banyak
    if re.search(r"\b(over|gol banyak|hujan gol|o\s*2\.?5|to\s*2\.?5)\b", ql):
        ou_list = [
            m for m in pool
            if m.get("sport") == "football" and (m.get("breakdown") or {}).get("overUnder", {}).get("pct")
            and "over" in str((m.get("breakdown") or {}).get("overUnder", {}).get("verdict") or "").lower()
        ]
        ou_list.sort(key=lambda m: float((m.get("breakdown") or {}).get("overUnder", {}).get("pct") or 0), reverse=True)
        if not ou_list:
            return f"Belum ada laga sepak bola dengan kecenderungan **Over 2.5** yang cukup kuat{scope_str}."
        lines = [f"**Top Peluang Over 2.5{scope_str}:**"]
        for m in ou_list[:5]:
            ou = (m.get("breakdown") or {}).get("overUnder") or {}
            lines.append(f"• **{m['home']['name']} vs {m['away']['name']}** ({m.get('league')}) — **{ou.get('pct')}%** ({ou.get('verdict')}) · xG {_fmt_num(m['home'].get('xg'))} vs {_fmt_num(m['away'].get('xg'))}")
        lines.append("\nTetap perhatikan lineup resmi & jadwal padat jelang kickoff.")
        return "\n".join(lines)

    # 8. Intent: BTTS (Ya / Tidak)
    if re.search(r"\b(btts|kedua tim|balas gol)\b", ql):
        want_no = bool(re.search(r"\b(tidak|no|nggak|gak)\b", ql))
        target_word = "tidak" if want_no else "ya"
        btts_list = [
            m for m in pool
            if m.get("sport") == "football" and (m.get("breakdown") or {}).get("btts", {}).get("pct")
            and target_word in str((m.get("breakdown") or {}).get("btts", {}).get("verdict") or "").lower()
        ]
        btts_list.sort(key=lambda m: float((m.get("breakdown") or {}).get("btts", {}).get("pct") or 0), reverse=True)
        if not btts_list:
            return f"Belum ada kandidat **BTTS {'Tidak' if want_no else 'Ya'}** yang menonjol{scope_str}."
        lines = [f"**Top Peluang BTTS {'Tidak' if want_no else 'Ya'}{scope_str}:**"]
        for m in btts_list[:5]:
            b = (m.get("breakdown") or {}).get("btts") or {}
            lines.append(f"• **{m['home']['name']} vs {m['away']['name']}** ({m.get('league')}) — **{b.get('pct')}%** ({b.get('verdict')})")
        return "\n".join(lines)

    # 9. Intent: Cedera / Skorsing / Rotasi / Pelemahan Tim
    if re.search(r"\b(cedera|absen|skors|akumulasi|rotasi|pelapis|lemah|krisis|lelah)\b", ql):
        wk_list = []
        for m in pool:
            wm = m.get("weaknessMeta") or {}
            hp = int((wm.get("home") or {}).get("penaltyPct") or 0)
            ap = int((wm.get("away") or {}).get("penaltyPct") or 0)
            if hp > 0 or ap > 0:
                wk_list.append((max(hp, ap), hp, ap, m))
        wk_list.sort(key=lambda x: x[0], reverse=True)
        if not wk_list:
            return f"Belum ada sinyal **cedera/skorsing/rotasi** yang terdeteksi otomatis{scope_str}. Buka modal **Analisis** laga spesifik untuk memicu scan berita media & ESPN terbaru."
        lines = [f"**Tim dengan Sinyal Pelemahan Terbesar{scope_str}:**"]
        for _, hp, ap, m in wk_list[:6]:
            h, a = m["home"]["name"], m["away"]["name"]
            tags = []
            if hp > 0:
                tags.append(f"{h} **-{hp}%**")
            if ap > 0:
                tags.append(f"{a} **-{ap}%**")
            p = m.get("pick") or {}
            lines.append(f"• **{h} vs {a}** ({m.get('league')}): {', '.join(tags)} → Arah: **{p.get('code') or ''} {p.get('selection')}** @{_fmt_num(p.get('odds'))}")
        return "\n".join(lines)

    # 10. Intent: Parlay / Kombinasi
    if re.search(r"\b(parlay|kombinasi|akumulasi|paket|mix)\b", ql):
        num_m = re.search(r"\b([2-5])\b", ql)
        cnt = int(num_m.group(1)) if num_m else 3
        top_n = sorted(pool, key=_match_score, reverse=True)[:cnt]
        comb = 1.0
        lines = [f"**Saran Kombinasi {len(top_n)} Laga{scope_str}:**"]
        for i, m in enumerate(top_n, 1):
            p = m.get("pick") or {}
            o = float(p.get("odds") or 1.0)
            comb *= o
            lines.append(
                f"{i}. **{m['home']['name']} vs {m['away']['name']}** ({m.get('league')}) — **{p.get('code') or ''} {p.get('selection')}** @**{_fmt_num(o)}** (Peluang {p.get('probPct')}%)"
            )
        lines.append(f"\nRasio kombinasi referensi: **{_fmt_num(comb)}x**")
        lines.append("Catatan: Kombinasi melipatgandakan risiko — tetap jadikan referensi analitik, bukan jaminan.")
        return "\n".join(lines)

    # 11. Intent: Odds tinggi / Value
    if re.search(r"\b(odds tinggi|odds besar|value|underdog|kejutan|gede)\b", ql):
        val_list = sorted(
            [m for m in pool if float((m.get("pick") or {}).get("odds") or 0) >= 1.65],
            key=lambda m: (1 if (m.get("pick") or {}).get("risk") == "Value" else 0, float((m.get("pick") or {}).get("odds") or 0)),
            reverse=True,
        )[:5]
        if not val_list:
            return f"Belum ada pilihan dengan odds tinggi (>=1.65) yang cukup terukur{scope_str}."
        lines = [f"**Pilihan Odds Lebih Tinggi / Value{scope_str}:**"]
        for m in val_list:
            p = m.get("pick") or {}
            lines.append(f"• **{m['home']['name']} vs {m['away']['name']}** ({m.get('league')}) — **{p.get('code') or ''} {p.get('selection')}** @**{_fmt_num(p.get('odds'))}** (Peluang {p.get('probPct')}%, {p.get('risk')})")
        return "\n".join(lines)

    # 12. Intent: Rekomendasi aman / jadwal liga tertentu / daftar pertandingan
    if league_needle or re.search(r"\b(aman|terbaik|top|saran|rekomendasi|jadwal|pertandingan|main|ada apa|siapa main|hari ini|besok|m1|m2|1x|x2|prediksi|skor)\b", ql):
        top_safe = sorted(pool, key=_match_score, reverse=True)[:5]
        title = f"**Top {len(top_safe)} Laga Paling Terukur{scope_str}:**"
        lines = [title]
        for i, m in enumerate(top_safe, 1):
            p = m.get("pick") or {}
            lines.append(
                f"{i}. **{m['home']['name']} vs {m['away']['name']}** ({m.get('league')}, {m.get('clock')})\n"
                f"   → **{p.get('code') or ''} {p.get('selection')}** @**{_fmt_num(p.get('odds'))}** · Skor **{p.get('predictedScore') or '-'}** · Peluang **{p.get('probPct')}%**"
            )
        return "\n".join(lines)

    # 13. Jika pertanyaan di luar pola / tim tidak ada di jadwal — jawab JUJUR, jangan asal kasih 5 laga!
    return (
        f"Maaf, saya belum menemukan jawaban spesifik untuk pertanyaan: *\"{q[:120]}\"* di data **Jack AI Engine** (jadwal 7 hari ke depan).\n\n"
        "• Jika kamu menanyakan **tim tertentu**, pastikan tim tersebut sedang ada di jadwal 7 hari ke depan (atau cek ejaan nama timnya).\n"
        "• Untuk **percakapan bebas / pertanyaan umum** ala ChatGPT/Gemini, kamu bisa mengaktifkan **Gemini AI Live gratis** dengan mengisi `GEMINI_API_KEY` di pengaturan proyek Vercel lalu Redeploy.\n"
        "• Atau coba tanya: *\"laga paling aman\"*, *\"saran Liga Inggris\"*, *\"over 2.5\"*, *\"under 2.5\"*, *\"BTTS\"*, *\"cek cedera/rotasi\"*, atau *\"kombinasi 3 laga\"*."
    )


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
        # Pilih konteks pertandingan paling relevan agar Gemini melihat tim/liga yang ditanyakan user
        ql = question.lower()
        active_list = [x for x in matches if x.get("status") in ("LIVE", "TODAY", "TOMORROW")]
        relevant_ids: set[str] = set()
        relevant_matches: list[dict] = []

        def _add_rel(m_obj: dict):
            mid = str(m_obj.get("id") or f"{(m_obj.get('home') or {}).get('name')}-{(m_obj.get('away') or {}).get('name')}")
            if mid not in relevant_ids:
                relevant_ids.add(mid)
                relevant_matches.append(m_obj)

        if active_list and ql:
            for hit in _find_mentioned_matches(ql, active_list):
                _add_rel(hit)
            lg_needle, _ = _detect_league_filter(ql)
            if lg_needle:
                for m_obj in active_list:
                    if lg_needle in str(m_obj.get("league") or "").lower() or lg_needle in str(m_obj.get("sport") or "").lower():
                        _add_rel(m_obj)
                        if len(relevant_matches) >= 25:
                            break
        # Tambah laga LIVE & top picks sampai maks 35 laga
        for m_obj in sorted(active_list, key=lambda x: (1 if x.get("status") == "LIVE" else 0, _match_score(x)), reverse=True):
            _add_rel(m_obj)
            if len(relevant_matches) >= 35:
                break

        ctx = {
            "action": action,
            "totalActiveMatches": len(active_list),
            "focusedMatch": match,
            "relevantMatches": relevant_matches,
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
                f"Pertanyaan pengguna: {question or 'Berikan ringkasan laga paling aman hari ini.'}\n"
                "Jawab PERTANYAAN PENGGUNA secara langsung dan spesifik sesuai `relevantMatches` / `focusedMatch` / `recentConversation`.\n\n"
                "DATA JSON:\n" + json.dumps(ctx, ensure_ascii=False)
            )

        ok, reply_or_err, used_model = _call_gemini(system_prompt, user_prompt, api_key)
        if ok:
            return {
                "ok": True,
                "mode": "gemini",
                "engineLabel": f"Gemini AI ({used_model})",
                "reply": reply_or_err,
            }
        # Fallback jujur bila Gemini API error (misal quota habis / key invalid)
        fallback_reply = _build_local_match_analysis(match) if (action == "analyze" and match) else _build_local_chat_reply(question, match, matches)
        return {
            "ok": True,
            "mode": "local_engine",
            "engineLabel": "Jack AI Engine (Fallback)",
            "fallbackReason": reply_or_err,
            "reply": fallback_reply + f"\n\n*(Catatan: Gemini AI sedang gagal dihubungi — {reply_or_err})*",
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
        primary_model = GEMINI_MODELS[0]
        raw = json.dumps({
            "ok": True,
            "mode": "gemini" if has_key else "local_engine",
            "hasGeminiKey": has_key,
            "model": primary_model if has_key else "jack-ai-local-v1",
            "modelsFallback": GEMINI_MODELS if has_key else [],
            "engineLabel": f"Gemini AI ({primary_model})" if has_key else "Jack AI Engine (Data Real-Time)",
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
            body_raw = self.rfile.read(min(length, 600_000)) if length > 0 else b"{}"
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
