"""
Jack Analyst — Shared Real-Time Sports Data Engine (ESPN Scoreboard, Standings, Summary)
Dipakai oleh Vercel Serverless Functions (`api/*.py`) dan server lokal (`server.py`).
Menggunakan Python 3 standard library saja (tanpa dependensi eksternal).
"""

from __future__ import annotations

import concurrent.futures
import datetime as dt
import html
import json
import re
import threading
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

CACHE_TTL_SECONDS = 25
STANDINGS_TTL_SECONDS = 900  # Klasemen diperbarui tiap 15 menit
SUMMARY_TTL_SECONDS = 90     # Summary H2H/cedera/statistik/odds tiap 90 detik
LIVE_STATS_TTL_SECONDS = 25  # Kartu kuning/merah & corner kick live tiap 25 detik
FUTURE_TTL_SECONDS = 600     # Jadwal hari +2 s/d +7 diperbarui tiap 10 menit
SCHEDULE_DAYS_AHEAD = 7      # Tarik jadwal pertandingan hingga 7 hari ke depan
MAX_FINISHED_HOURS = 24      # Pertandingan selesai otomatis dihapus setelah maksimal 24 jam
SPORT_DURATION_HOURS = {
    "football": 2.0,
    "basketball": 2.5,
    "hockey": 2.5,
    "tennis": 3.0,
}

LEAGUE_FEEDS = [
    {"sport": "football", "league": "Premier League", "country": "Inggris", "path": "soccer/eng.1", "hasDraw": True},
    {"sport": "football", "league": "EFL Championship", "country": "Inggris", "path": "soccer/eng.2", "hasDraw": True},
    {"sport": "football", "league": "La Liga", "country": "Spanyol", "path": "soccer/esp.1", "hasDraw": True},
    {"sport": "football", "league": "LaLiga 2", "country": "Spanyol", "path": "soccer/esp.2", "hasDraw": True},
    {"sport": "football", "league": "Serie A", "country": "Italia", "path": "soccer/ita.1", "hasDraw": True},
    {"sport": "football", "league": "Bundesliga", "country": "Jerman", "path": "soccer/ger.1", "hasDraw": True},
    {"sport": "football", "league": "Ligue 1", "country": "Prancis", "path": "soccer/fra.1", "hasDraw": True},
    {"sport": "football", "league": "Liga Portugal", "country": "Portugal", "path": "soccer/por.1", "hasDraw": True},
    {"sport": "football", "league": "Liga 1 Indonesia", "country": "Indonesia", "path": "soccer/idn.1", "hasDraw": True},
    {"sport": "football", "league": "A-League Men", "country": "Australia", "path": "soccer/aus.1", "hasDraw": True},
    {"sport": "football", "league": "Egyptian Premier League", "country": "Mesir", "path": "soccer/egy.1", "hasDraw": True},
    {"sport": "football", "league": "Saudi Pro League", "country": "Arab Saudi", "path": "soccer/ksa.1", "hasDraw": True},
    {"sport": "football", "league": "Champions League", "country": "Eropa", "path": "soccer/uefa.champions", "hasDraw": True},
    {"sport": "football", "league": "Europa League", "country": "Eropa", "path": "soccer/uefa.europa", "hasDraw": True},
    {"sport": "basketball", "league": "NBA", "country": "AS", "path": "basketball/nba", "hasDraw": False},
    {"sport": "hockey", "league": "NHL", "country": "AS/Kanada", "path": "hockey/nhl", "hasDraw": False},
    {"sport": "tennis", "league": "ATP Tour", "country": "Internasional", "path": "tennis/atp", "hasDraw": False},
]

ALLOWED_PATHS = {f["path"] for f in LEAGUE_FEEDS}
USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) JackAnalyst/3.0"

_cache_lock = threading.Lock()
_cache: dict[str, object] = {"ts": 0.0, "payload": None}
_future_cache: dict[str, object] = {"ts": 0.0, "date_key": "", "items": []}
_standings_cache: dict[str, object] = {"ts": 0.0, "data": {}}
_summary_cache: dict[str, dict[str, object]] = {}
_live_stats_cache: dict[str, dict[str, object]] = {}


def fetch_json(url: str, timeout: float = 8.0) -> dict | None:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            if resp.status != 200:
                return None
            return json.loads(resp.read().decode("utf-8"))
    except Exception:
        return None


def fetch_feed_for_date(feed: dict, date_str: str) -> dict:
    url = f"https://site.api.espn.com/apis/site/v2/sports/{feed['path']}/scoreboard?dates={date_str}"
    data = fetch_json(url, timeout=6.5)
    events = data.get("events", []) if isinstance(data, dict) else []
    return {
        "meta": feed,
        "date": date_str,
        "ok": data is not None,
        "events": events,
    }


def fetch_future_results(today_wib: dt.date, force: bool = False) -> list[dict]:
    """Mengambil jadwal hari +2 hingga +7 dengan cache 10 menit agar respons cepat."""
    date_key = today_wib.isoformat()
    now = time.time()
    with _cache_lock:
        if (
            not force
            and _future_cache["date_key"] == date_key
            and _future_cache["items"]
            and (now - float(_future_cache["ts"])) < FUTURE_TTL_SECONDS
        ):
            return list(_future_cache["items"])  # type: ignore[arg-type]

    tasks: list[tuple[dict, str]] = []
    # Rentang hari +2..+4 dan +5..+7 (2 batch agar sepak bola tidak kena limit 100 laga)
    r1 = f"{(today_wib + dt.timedelta(days=2)).strftime('%Y%m%d')}-{(today_wib + dt.timedelta(days=4)).strftime('%Y%m%d')}"
    r2 = f"{(today_wib + dt.timedelta(days=5)).strftime('%Y%m%d')}-{(today_wib + dt.timedelta(days=SCHEDULE_DAYS_AHEAD)).strftime('%Y%m%d')}"

    for feed in LEAGUE_FEEDS:
        if feed["sport"] == "football":
            tasks.append((feed, r1))
            tasks.append((feed, r2))
        elif feed["sport"] in ("basketball", "hockey"):
            # ESPN NBA/NHL memakai tanggal tunggal YYYYMMDD
            for offset in range(2, SCHEDULE_DAYS_AHEAD + 1):
                tasks.append((feed, (today_wib + dt.timedelta(days=offset)).strftime("%Y%m%d")))

    results = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=16) as pool:
        futs = [pool.submit(fetch_feed_for_date, feed, d) for feed, d in tasks]
        for fut in concurrent.futures.as_completed(futs):
            try:
                results.append(fut.result())
            except Exception:
                pass

    with _cache_lock:
        if any(r.get("ok") for r in results):
            _future_cache["ts"] = now
            _future_cache["date_key"] = date_key
            _future_cache["items"] = results
    return results


def _extract_stat(stats_list: list, *names: str) -> float | None:
    if not isinstance(stats_list, list):
        return None
    for name in names:
        for s in stats_list:
            if s.get("name") == name or s.get("type") == name:
                val = s.get("value")
                if val is not None:
                    try:
                        return float(val)
                    except (TypeError, ValueError):
                        return None
    return None


def _parse_standings_entries(data: dict, sport: str) -> dict:
    """Mengambil tabel klasemen + rata-rata gol/poin liga untuk model Attack/Defense."""
    teams: dict[str, dict] = {}
    children = data.get("children", []) if isinstance(data, dict) else []
    if not children and isinstance(data, dict) and data.get("standings"):
        children = [data]

    for ch in children:
        entries = ch.get("standings", {}).get("entries", [])
        for entry in entries:
            team = entry.get("team", {})
            tid = str(team.get("id", ""))
            if not tid:
                continue
            stats = entry.get("stats", [])
            gp = _extract_stat(stats, "gamesPlayed", "GP") or 0.0
            gf = _extract_stat(stats, "pointsFor", "goalsFor", "PF", "GF") or 0.0
            ga = _extract_stat(stats, "pointsAgainst", "goalsAgainst", "PA", "GA") or 0.0
            wins = _extract_stat(stats, "wins", "W") or 0.0
            ties = _extract_stat(stats, "ties", "draws", "T", "D") or 0.0
            losses = _extract_stat(stats, "losses", "L") or 0.0
            pts = _extract_stat(stats, "points", "PTS")
            rank = _extract_stat(stats, "rank", "playoffSeed")
            if gp <= 0:
                gp = wins + ties + losses
            if gp <= 0:
                continue

            avg_gf = _extract_stat(stats, "avgPointsFor")
            avg_ga = _extract_stat(stats, "avgPointsAgainst")
            gf_pg = round(avg_gf if avg_gf is not None else (gf / gp), 3)
            ga_pg = round(avg_ga if avg_ga is not None else (ga / gp), 3)

            teams[tid] = {
                "id": tid,
                "name": team.get("shortDisplayName") or team.get("displayName") or "",
                "gamesPlayed": int(gp),
                "wins": int(wins),
                "ties": int(ties),
                "losses": int(losses),
                "points": int(pts) if pts is not None else None,
                "rank": int(rank) if rank is not None else None,
                "goalsFor": round(gf, 1),
                "goalsAgainst": round(ga, 1),
                "gfPerGame": gf_pg,
                "gaPerGame": ga_pg,
            }

    if not teams:
        return {"teams": {}, "leagueAvg": None}

    avg_gf = sum(t["gfPerGame"] for t in teams.values()) / len(teams)
    return {
        "teams": teams,
        "leagueAvg": round(avg_gf, 3),
        "teamCount": len(teams),
    }


def fetch_standings_for_league(feed: dict) -> tuple[str, dict]:
    path = feed["path"]
    if feed["sport"] == "tennis":
        return path, {"teams": {}, "leagueAvg": None}
    url = f"https://site.api.espn.com/apis/v2/sports/{path}/standings"
    data = fetch_json(url, timeout=8.0)
    if not data:
        return path, {"teams": {}, "leagueAvg": None}
    return path, _parse_standings_entries(data, feed["sport"])


def get_standings_map(force: bool = False) -> dict:
    now = time.time()
    with _cache_lock:
        if not force and _standings_cache["data"] and (now - float(_standings_cache["ts"])) < STANDINGS_TTL_SECONDS:
            return _standings_cache["data"]  # type: ignore[return-value]

    result: dict[str, dict] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as pool:
        futs = [pool.submit(fetch_standings_for_league, feed) for feed in LEAGUE_FEEDS if feed["sport"] != "tennis"]
        for fut in concurrent.futures.as_completed(futs):
            try:
                path, parsed = fut.result()
                if parsed.get("teams"):
                    result[path] = parsed
            except Exception:
                pass

    with _cache_lock:
        if result:
            _standings_cache["ts"] = now
            _standings_cache["data"] = result
    return result or (_standings_cache["data"] if isinstance(_standings_cache["data"], dict) else {})


_SIGNAL_PATTERNS = {
    "rotation": re.compile(
        r"\b(rotat(?:e|ed|ion|ing)|second[- ]string|reserve(?:s| team)?|b[- ]team|weakened|rest(?:ed|ing)|youth|fringe|wholesale changes|squad changes|pelapis|rotasi|cadangan|istirahatkan|simpan tenaga|tim kedua)\b",
        re.I,
    ),
    "suspension": re.compile(
        r"\b(suspend(?:ed|s)?|suspension|banned|ban\b|red card|yellow card|accumulat(?:ed|ion)|miss(?:es|ing)? .*card|skors|akumulasi|sanksi|kartu merah|kartu kuning)\b",
        re.I,
    ),
    "injury": re.compile(
        r"\b(injur(?:y|ed|ies)|ruled out|sidelined|miss(?:es|ing)? (?:the )?(?:match|game|clash|trip)|doubt(?:ful)?|hamstring|knee|ankle|fitness|blow|out for|cedera|absen|menepi|diragukan|tumbang|operasi)\b",
        re.I,
    ),
    "crisis": re.compile(
        r"\b(crisis|sacked|turmoil|unrest|dressing room|bust[- ]up|winless|losing streak|slump|krisis|dipecat|konflik|internal|puasa menang|terpuruk)\b",
        re.I,
    ),
}

_news_cache: dict[str, dict[str, object]] = {}
NEWS_TTL_SECONDS = 300


def _strip_html(text: str) -> str:
    return html.unescape(re.sub(r"<[^>]+>", " ", text or "")).strip()


def fetch_media_intelligence(home_name: str, away_name: str) -> dict:
    """Mengambil berita media terbaru via Google News RSS (tanpa API key)
    untuk mendeteksi sinyal cedera, akumulasi kartu/skorsing, rotasi/tim pelapis, dan krisis tim."""
    if not home_name or not away_name:
        return {"items": [], "homeFlags": {}, "awayFlags": {}}

    cache_key = f"{home_name.lower()}::{away_name.lower()}"
    now = time.time()
    with _cache_lock:
        cached = _news_cache.get(cache_key)
        if cached and (now - float(cached.get("ts", 0.0))) < NEWS_TTL_SECONDS:
            return cached["data"]  # type: ignore[return-value]

    q_str = f'("{home_name}" OR "{away_name}") (injury OR suspended OR lineup OR rotated OR weakened OR rested OR cedera OR absen OR rotasi OR pelapis) when:4d'
    rss_url = f"https://news.google.com/rss/search?q={urllib.parse.quote(q_str)}&hl=en-US&gl=US&ceid=US:en"

    items = []
    home_flags = {"rotation": False, "badForm": False, "injuryHints": 0, "suspensionHints": 0}
    away_flags = {"rotation": False, "badForm": False, "injuryHints": 0, "suspensionHints": 0}

    try:
        req = urllib.request.Request(rss_url, headers={"User-Agent": USER_AGENT, "Accept": "application/rss+xml, application/xml, text/xml"})
        with urllib.request.urlopen(req, timeout=6.0) as resp:
            if resp.status == 200:
                xml_bytes = resp.read()
                root = ET.fromstring(xml_bytes)
                h_low = home_name.lower()
                a_low = away_name.lower()
                # Ambil kata kunci pendek nama tim (hindari kata umum seperti FC/United/City)
                skip_words = {"fc", "sc", "cf", "ac", "as", "al", "united", "city", "real", "club", "sporting", "athletic", "de", "la"}
                h_tokens = [t for t in re.split(r"\W+", h_low) if len(t) >= 4 and t not in skip_words] or [h_low]
                a_tokens = [t for t in re.split(r"\W+", a_low) if len(t) >= 4 and t not in skip_words] or [a_low]

                for node in root.findall("./channel/item")[:10]:
                    title = _strip_html(node.findtext("title") or "")
                    link = (node.findtext("link") or "").strip()
                    pub = (node.findtext("pubDate") or "").strip()
                    source_el = node.find("source")
                    source = _strip_html(source_el.text if source_el is not None and source_el.text else "")
                    if not title:
                        continue

                    # Bersihkan akhiran " - Nama Media" dari judul bila ada
                    if source and title.endswith(f" - {source}"):
                        title = title[: -(len(source) + 3)].strip()

                    t_low = title.lower()
                    matched_signals = [sig for sig, pat in _SIGNAL_PATTERNS.items() if pat.search(t_low)]
                    if not matched_signals:
                        continue

                    mentions_h = h_low in t_low or any(re.search(rf"\b{re.escape(tok)}\b", t_low) for tok in h_tokens)
                    mentions_a = a_low in t_low or any(re.search(rf"\b{re.escape(tok)}\b", t_low) for tok in a_tokens)
                    target = "both" if (mentions_h and mentions_a) else ("home" if mentions_h else ("away" if mentions_a else "match"))

                    # Update flag pelemahan hanya bila judul jelas menyebut salah satu tim secara spesifik
                    if target == "home":
                        if "rotation" in matched_signals:
                            home_flags["rotation"] = True
                        if "crisis" in matched_signals:
                            home_flags["badForm"] = True
                        if "injury" in matched_signals:
                            home_flags["injuryHints"] += 1
                        if "suspension" in matched_signals:
                            home_flags["suspensionHints"] += 1
                    elif target == "away":
                        if "rotation" in matched_signals:
                            away_flags["rotation"] = True
                        if "crisis" in matched_signals:
                            away_flags["badForm"] = True
                        if "injury" in matched_signals:
                            away_flags["injuryHints"] += 1
                        if "suspension" in matched_signals:
                            away_flags["suspensionHints"] += 1

                    items.append({
                        "title": title[:160],
                        "source": source or "Media",
                        "link": link,
                        "pubDate": pub[:16],
                        "signals": matched_signals,
                        "target": target,
                    })
                    if len(items) >= 6:
                        break
    except Exception:
        pass

    data = {
        "items": items,
        "homeFlags": home_flags,
        "awayFlags": away_flags,
    }
    with _cache_lock:
        _news_cache[cache_key] = {"ts": now, "data": data}
    return data


def _extract_rosters(raw: dict, home_team_id: str, away_team_id: str) -> dict:
    """Mengambil formasi & starting XI resmi bila sudah diumumkan oleh tim/ESPN."""
    out = {"home": None, "away": None}
    for r in raw.get("rosters", [])[:2]:
        team = r.get("team", {})
        tid = str(team.get("id", ""))
        side = r.get("homeAway") or ("home" if tid and tid == home_team_id else ("away" if tid and tid == away_team_id else ""))
        if side not in ("home", "away"):
            continue
        roster_list = r.get("roster") or []
        starters = []
        bench_cnt = 0
        for p in roster_list:
            ath = p.get("athlete", {})
            name = ath.get("shortName") or ath.get("displayName") or ""
            pos = (p.get("position") or ath.get("position") or {}).get("abbreviation") or ""
            if p.get("starter"):
                starters.append({"name": name, "pos": pos})
            else:
                bench_cnt += 1
        if starters:
            out[side] = {
                "formation": r.get("formation") or "",
                "starters": starters[:11],
                "benchCount": bench_cnt,
            }
    return out


def _extract_cards_from_details(comp: dict, home_team_id: str, away_team_id: str) -> dict:
    """Fallback cepat untuk kartu kuning/merah dari array `details` scoreboard ESPN."""
    out = {
        "home": {"yellow": 0, "red": 0, "corners": None},
        "away": {"yellow": 0, "red": 0, "corners": None},
    }
    for det in comp.get("details") or []:
        tid = str((det.get("team") or {}).get("id", ""))
        side = "home" if (tid and tid == home_team_id) else ("away" if (tid and tid == away_team_id) else "")
        if not side:
            continue
        type_txt = str((det.get("type") or {}).get("text") or "").lower()
        if det.get("redCard") or "red card" in type_txt:
            out[side]["red"] += 1
        elif det.get("yellowCard") or "yellow card" in type_txt:
            out[side]["yellow"] += 1
    return out


def _safe_int_stat(val) -> int | None:
    if val is None:
        return None
    try:
        return int(float(str(val).strip()))
    except (TypeError, ValueError):
        return None


def _extract_live_box_stats(raw: dict, home_team_id: str = "", away_team_id: str = "") -> dict | None:
    """Mengambil kartu kuning, kartu merah, dan corner kick dari boxscore summary ESPN."""
    box_teams = raw.get("boxscore", {}).get("teams", [])
    if not isinstance(box_teams, list) or len(box_teams) < 2:
        return None
    home_box = next((t for t in box_teams if t.get("homeAway") == "home"), None)
    away_box = next((t for t in box_teams if t.get("homeAway") == "away"), None)
    if not home_box and home_team_id:
        home_box = next((t for t in box_teams if str((t.get("team") or {}).get("id", "")) == home_team_id), None)
    if not away_box and away_team_id:
        away_box = next((t for t in box_teams if str((t.get("team") or {}).get("id", "")) == away_team_id), None)
    if not home_box or not away_box:
        home_box, away_box = box_teams[1], box_teams[0]

    sh = {x.get("name"): x.get("displayValue") for x in home_box.get("statistics", []) if x.get("name")}
    sa = {x.get("name"): x.get("displayValue") for x in away_box.get("statistics", []) if x.get("name")}

    def _pack(smap: dict) -> dict:
        return {
            "yellow": _safe_int_stat(smap.get("yellowCards")) or 0,
            "red": _safe_int_stat(smap.get("redCards")) or 0,
            "corners": _safe_int_stat(smap.get("wonCorners")),
        }

    return {"home": _pack(sh), "away": _pack(sa)}


def fetch_live_stats_for_event(path: str, event_id: str, comp: dict, home_team_id: str, away_team_id: str) -> dict:
    """Mengambil kartu kuning/merah & corner kick real-time untuk laga yang sedang LIVE."""
    fallback = _extract_cards_from_details(comp, home_team_id, away_team_id)
    if path not in ALLOWED_PATHS or not event_id.isdigit():
        return fallback

    cache_key = f"{path}::{event_id}"
    now = time.time()
    with _cache_lock:
        cached = _live_stats_cache.get(cache_key)
        if cached and (now - float(cached.get("ts", 0.0))) < LIVE_STATS_TTL_SECONDS:
            return cached["data"]  # type: ignore[return-value]

    url = f"https://site.api.espn.com/apis/site/v2/sports/{path}/summary?event={event_id}"
    raw = fetch_json(url, timeout=5.0)
    stats = _extract_live_box_stats(raw, home_team_id, away_team_id) if raw else None
    if stats:
        # Pastikan tidak menurunkan hitungan kartu bila details lebih update sesaat
        for side in ("home", "away"):
            stats[side]["yellow"] = max(int(stats[side]["yellow"] or 0), int(fallback[side]["yellow"] or 0))
            stats[side]["red"] = max(int(stats[side]["red"] or 0), int(fallback[side]["red"] or 0))
        result = stats
    else:
        result = fallback

    with _cache_lock:
        _live_stats_cache[cache_key] = {"ts": now, "data": result}
    return result


def fetch_event_summary(path: str, event_id: str) -> dict:
    if path not in ALLOWED_PATHS or not event_id.isdigit():
        return {"ok": False, "error": "Parameter tidak valid"}

    cache_key = f"{path}::{event_id}"
    now = time.time()
    with _cache_lock:
        cached = _summary_cache.get(cache_key)
        if cached and (now - float(cached.get("ts", 0.0))) < SUMMARY_TTL_SECONDS:
            return cached["data"]  # type: ignore[return-value]

    url = f"https://site.api.espn.com/apis/site/v2/sports/{path}/summary?event={event_id}"
    raw = fetch_json(url, timeout=8.0)
    if not raw:
        return {"ok": False, "error": "Ringkasan pertandingan tidak tersedia"}

    h2h = []
    for block in raw.get("headToHeadGames", [])[:1]:
        for ev in block.get("events", [])[:5]:
            dt_str = (ev.get("gameDate") or "")[:10]
            h2h.append({
                "date": dt_str,
                "score": ev.get("score") or "",
                "opponent": ev.get("opponent", {}).get("abbreviation") or "",
                "atVs": ev.get("atVs") or "vs",
                "result": ev.get("gameResult") or "",
            })

    predictor = None
    pred_raw = raw.get("predictor")
    if isinstance(pred_raw, dict):
        hp = pred_raw.get("homeTeam", {}).get("gameProjection")
        ap = pred_raw.get("awayTeam", {}).get("gameProjection")
        if hp is not None or ap is not None:
            predictor = {
                "homePct": float(hp) if hp is not None else None,
                "awayPct": float(ap) if ap is not None else None,
            }

    market = None
    picks = raw.get("pickcenter", [])
    if isinstance(picks, list) and picks:
        p0 = picks[0]
        def _am_to_dec(val):
            try:
                num = float(val)
            except (TypeError, ValueError):
                return None
            if num == 0:
                return None
            return round(1 + num / 100, 2) if num > 0 else round(1 + 100 / abs(num), 2)

        market = {
            "provider": p0.get("provider", {}).get("name") or "ESPN Consensus",
            "overUnder": p0.get("overUnder"),
            "overOdds": _am_to_dec(p0.get("overOdds")),
            "underOdds": _am_to_dec(p0.get("underOdds")),
            "details": p0.get("details"),
            "spread": p0.get("spread"),
            "homeOdds": _am_to_dec((p0.get("homeTeamOdds") or {}).get("moneyLine")),
            "awayOdds": _am_to_dec((p0.get("awayTeamOdds") or {}).get("moneyLine")),
            "drawOdds": _am_to_dec((p0.get("drawOdds") or {}).get("moneyLine")),
        }

    # Ekstrak Cedera, Akumulasi Kartu / Skorsing, & Pemain Absen nyata
    injuries = []
    header_comps = (raw.get("header", {}).get("competitions") or [{}])[0].get("competitors") or []
    home_team_id = ""
    away_team_id = ""
    home_team_name = ""
    away_team_name = ""
    for hc in header_comps:
        side = hc.get("homeAway")
        t_obj = hc.get("team", {})
        if side == "home":
            home_team_id = str(t_obj.get("id", ""))
            home_team_name = t_obj.get("shortDisplayName") or t_obj.get("displayName") or ""
        elif side == "away":
            away_team_id = str(t_obj.get("id", ""))
            away_team_name = t_obj.get("shortDisplayName") or t_obj.get("displayName") or ""

    def _classify_absence(status_txt: str, type_txt: str, comment_txt: str) -> str:
        blob = f"{status_txt} {type_txt} {comment_txt}".lower()
        if any(k in blob for k in ("suspend", "suspension", "red card", "yellow card", "card", "ban", "skors", "akumulasi")):
            return "suspension"
        if any(k in blob for k in ("questionable", "doubt", "day-to-day", "probable", "gtd", "50/50")):
            return "doubtful"
        return "injury"

    weakness = {
        "home": {"injuries": 0, "suspensions": 0, "doubtful": 0, "yellowCards": 0, "redCards": 0, "restDays": None},
        "away": {"injuries": 0, "suspensions": 0, "doubtful": 0, "yellowCards": 0, "redCards": 0, "restDays": None},
    }

    for grp in raw.get("injuries", [])[:2]:
        team_obj = grp.get("team", {})
        tid = str(team_obj.get("id", ""))
        team_name = team_obj.get("shortDisplayName") or team_obj.get("displayName") or ""
        side = "home" if (tid and tid == home_team_id) else ("away" if (tid and tid == away_team_id) else "")
        if not side and team_name:
            if home_team_name and team_name.lower() == home_team_name.lower():
                side = "home"
            elif away_team_name and team_name.lower() == away_team_name.lower():
                side = "away"

        players = []
        for inj in grp.get("injuries", [])[:8]:
            ath = inj.get("athlete", {})
            st = inj.get("status") or ""
            tp = (inj.get("type") or {}).get("description") or ""
            cm = (inj.get("details") or {}).get("type") or inj.get("shortComment") or inj.get("longComment") or ""
            cat = _classify_absence(st, tp, cm)
            if side in weakness:
                if cat == "suspension":
                    weakness[side]["suspensions"] += 1
                elif cat == "doubtful":
                    weakness[side]["doubtful"] += 1
                else:
                    weakness[side]["injuries"] += 1
            players.append({
                "name": ath.get("shortName") or ath.get("displayName") or "",
                "status": st,
                "type": tp,
                "comment": str(cm)[:80],
                "category": cat,
            })
        if players:
            injuries.append({"team": team_name, "side": side, "players": players})

    # Ekstrak hari istirahat (fatigue / jadwal padat) dari lastFiveGames bila tersedia
    event_date_str = ((raw.get("header", {}).get("competitions") or [{}])[0].get("date") or "")[:10]
    event_dt = None
    if event_date_str:
        try:
            event_dt = dt.date.fromisoformat(event_date_str)
        except ValueError:
            event_dt = None

    for lfg in raw.get("lastFiveGames", [])[:2]:
        tid = str(lfg.get("team", {}).get("id", ""))
        side = "home" if (tid and tid == home_team_id) else ("away" if (tid and tid == away_team_id) else "")
        if not side or not event_dt:
            continue
        evs = lfg.get("events", [])
        best_gap = None
        for ev in evs:
            dstr = (ev.get("gameDate") or "")[:10]
            if not dstr:
                continue
            try:
                ed = dt.date.fromisoformat(dstr)
            except ValueError:
                continue
            gap = (event_dt - ed).days
            if 0 < gap <= 30 and (best_gap is None or gap < best_gap):
                best_gap = gap
        if best_gap is not None:
            weakness[side]["restDays"] = best_gap

    # Ekstrak statistik boxscore & kartu kuning/merah live
    box_stats = []
    live_stats = _extract_live_box_stats(raw, home_team_id, away_team_id)
    box_teams = raw.get("boxscore", {}).get("teams", [])
    if isinstance(box_teams, list) and len(box_teams) == 2:
        # Pastikan mapping home/away benar dari atribut homeAway bila ada
        home_box = next((t for t in box_teams if t.get("homeAway") == "home"), box_teams[1])
        away_box = next((t for t in box_teams if t.get("homeAway") == "away"), box_teams[0])
        sh = {x.get("name"): x.get("displayValue") for x in home_box.get("statistics", []) if x.get("name")}
        sa = {x.get("name"): x.get("displayValue") for x in away_box.get("statistics", []) if x.get("name")}

        for side_key, smap in (("home", sh), ("away", sa)):
            for ck, wk in (("yellowCards", "yellowCards"), ("redCards", "redCards")):
                if ck in smap:
                    try:
                        weakness[side_key][wk] = int(float(str(smap[ck]).strip()))
                    except ValueError:
                        pass

        keys_of_interest = [
            ("possessionPct", "Penguasaan Bola %"),
            ("totalShots", "Total Tembakan"),
            ("shotsOnTarget", "Tembakan Tepat Sasaran"),
            ("wonCorners", "Tendangan Sudut"),
            ("foulsCommitted", "Pelanggaran"),
            ("yellowCards", "Kartu Kuning"),
            ("redCards", "Kartu Merah"),
            ("fieldGoalPct", "FG %"),
            ("threePointFieldGoalPct", "3PT %"),
            ("rebounds", "Rebound"),
            ("turnovers", "Turnover"),
        ]
        for k, label in keys_of_interest:
            if k in sh and k in sa:
                box_stats.append({"label": label, "away": sa[k], "home": sh[k]})

    # Ekstrak lineup / starting XI & formasi resmi (jika sudah diumumkan)
    lineups = _extract_rosters(raw, home_team_id, away_team_id)

    # Ekstrak intelijen media otomatis via Google News RSS (cedera, skorsing, rotasi/pelapis, krisis)
    media = fetch_media_intelligence(home_team_name, away_team_name)
    for side_key, flag_key in (("home", "homeFlags"), ("away", "awayFlags")):
        mf = media.get(flag_key, {})
        weakness[side_key]["rotation"] = bool(mf.get("rotation"))
        weakness[side_key]["badForm"] = bool(mf.get("badForm"))
        weakness[side_key]["mediaInjuryHints"] = int(mf.get("injuryHints") or 0)
        weakness[side_key]["mediaSuspensionHints"] = int(mf.get("suspensionHints") or 0)
        # Jika ESPN belum punya daftar resmi absen/skors tapi media jelas memberitakan, catat konservatif (maks +2/+1)
        if weakness[side_key]["injuries"] == 0 and mf.get("injuryHints"):
            weakness[side_key]["injuries"] = min(2, int(mf["injuryHints"]))
        if weakness[side_key]["suspensions"] == 0 and mf.get("suspensionHints"):
            weakness[side_key]["suspensions"] = min(1, int(mf["suspensionHints"]))

    result = {
        "ok": True,
        "h2h": h2h,
        "predictor": predictor,
        "market": market,
        "injuries": injuries,
        "boxStats": box_stats,
        "liveStats": live_stats,
        "lineups": lineups,
        "media": media.get("items", []),
        "weakness": weakness,
    }
    with _cache_lock:
        _summary_cache[cache_key] = {"ts": now, "data": result}
        if live_stats:
            _live_stats_cache[cache_key] = {"ts": now, "data": live_stats}
    return result


def get_live_payload(force: bool = False) -> dict:
    now = time.time()
    with _cache_lock:
        if not force and _cache["payload"] is not None and (now - float(_cache["ts"])) < CACHE_TTL_SECONDS:
            cached = dict(_cache["payload"])  # type: ignore[arg-type]
            cached["fromCache"] = True
            return cached

    standings_map = get_standings_map(force=force)

    wib = dt.timezone(dt.timedelta(hours=7))
    today_wib = dt.datetime.now(wib).date()
    date_list = [
        (today_wib - dt.timedelta(days=1)).strftime("%Y%m%d"),
        today_wib.strftime("%Y%m%d"),
        (today_wib + dt.timedelta(days=1)).strftime("%Y%m%d"),
    ]

    tasks = [(feed, d) for feed in LEAGUE_FEEDS for d in date_list]
    results = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=16) as pool:
        futures = [pool.submit(fetch_feed_for_date, feed, d) for feed, d in tasks]
        for fut in concurrent.futures.as_completed(futures):
            try:
                results.append(fut.result())
            except Exception:
                pass

    # Gabungkan jadwal 5-7 hari ke depan (di-cache 10 menit agar tetap cepat)
    future_results = fetch_future_results(today_wib, force=force)
    results.extend(future_results)

    seen_ids: set[str] = set()
    bundled_events = []
    feeds_ok = 0
    now_utc = dt.datetime.now(dt.timezone.utc)
    max_finished_sec = MAX_FINISHED_HOURS * 3600
    max_ahead_sec = (SCHEDULE_DAYS_AHEAD + 1) * 86400

    def _parse_iso_utc(date_str: str) -> dt.datetime | None:
        if not date_str:
            return None
        try:
            parsed = dt.datetime.fromisoformat(str(date_str).replace("Z", "+00:00"))
            return parsed if parsed.tzinfo else parsed.replace(tzinfo=dt.timezone.utc)
        except ValueError:
            return None

    for item in results:
        if item["ok"]:
            feeds_ok += 1
        meta = item["meta"]
        league_std = standings_map.get(meta["path"], {})
        std_teams = league_std.get("teams", {}) if isinstance(league_std, dict) else {}
        league_avg = league_std.get("leagueAvg") if isinstance(league_std, dict) else None
        dur_hours = SPORT_DURATION_HOURS.get(meta.get("sport", "football"), 2.0)

        for ev in item["events"]:
            ev_id = str(ev.get("id", ""))
            key = f"{meta['path']}::{ev_id}"
            if not ev_id or key in seen_ids:
                continue
            seen_ids.add(key)

            team_stats = {}
            comp = (ev.get("competitions") or [{}])[0]
            ev_state = ((comp.get("status") or ev.get("status") or {}).get("type") or {}).get("state")
            est_finish_iso = None
            if ev_state == "post":
                kickoff_dt = _parse_iso_utc(ev.get("date") or comp.get("date") or "")
                if kickoff_dt is not None:
                    est_finish_dt = min(now_utc, kickoff_dt + dt.timedelta(hours=dur_hours))
                    if (now_utc - est_finish_dt).total_seconds() >= max_finished_sec:
                        continue
                    est_finish_iso = est_finish_dt.isoformat()
            elif ev_state == "pre":
                kickoff_dt = _parse_iso_utc(ev.get("date") or comp.get("date") or "")
                if kickoff_dt is not None and (kickoff_dt - now_utc).total_seconds() > max_ahead_sec:
                    continue

            home_tid = ""
            away_tid = ""
            for c in comp.get("competitors") or []:
                side = c.get("homeAway")
                tid = str(c.get("team", {}).get("id", ""))
                if side == "home":
                    home_tid = tid
                elif side == "away":
                    away_tid = tid
                if side in ("home", "away") and tid in std_teams:
                    team_stats[side] = std_teams[tid]

            bundled_events.append({
                "meta": meta,
                "event": ev,
                "teamStats": team_stats,
                "leagueAvg": league_avg,
                "finishedAtEstimate": est_finish_iso,
                "_isLive": ev_state == "in",
                "_homeTid": home_tid,
                "_awayTid": away_tid,
                "_comp": comp,
            })

    # Ambil kartu kuning/merah & corner kick real-time khusus laga yang sedang LIVE (maks 12 laga paralel)
    live_items = [it for it in bundled_events if it.get("_isLive")][:12]
    if live_items:
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            fut_map = {
                pool.submit(
                    fetch_live_stats_for_event,
                    it["meta"]["path"],
                    str(it["event"].get("id", "")),
                    it["_comp"],
                    it["_homeTid"],
                    it["_awayTid"],
                ): it
                for it in live_items
            }
            for fut, it in fut_map.items():
                try:
                    it["liveStats"] = fut.result()
                except Exception:
                    it["liveStats"] = _extract_cards_from_details(it["_comp"], it["_homeTid"], it["_awayTid"])

    for it in bundled_events:
        it.pop("_isLive", None)
        it.pop("_homeTid", None)
        it.pop("_awayTid", None)
        it.pop("_comp", None)

    payload = {
        "source": "ESPN Live Scoreboard + Standings (Dixon-Coles Model)",
        "updatedAt": dt.datetime.now(wib).isoformat(),
        "updatedWib": dt.datetime.now(wib).strftime("%H:%M:%S WIB"),
        "datesQueried": date_list,
        "feedsTotal": len(tasks),
        "feedsOk": feeds_ok,
        "standingsLeaguesOk": len(standings_map),
        "eventCount": len(bundled_events),
        "items": bundled_events,
        "fromCache": False,
    }

    with _cache_lock:
        _cache["ts"] = now
        _cache["payload"] = payload

    return payload
