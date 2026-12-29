#!/usr/bin/env python3
"""
Jack Analyst — Local Web Server + Real-Time Sports API Proxy
Mengambil jadwal & skor live secara real-time dari endpoint publik ESPN
(tanpa API key, bebas blokir CORS di browser) dan melayani file PWA statis.
"""

from __future__ import annotations

import concurrent.futures
import datetime as dt
import http.server
import json
import os
import socketserver
import sys
import threading
import time
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PORT = int(os.environ.get("PORT", "8080"))
HOST = os.environ.get("HOST", "0.0.0.0")
CACHE_TTL_SECONDS = 60
STANDINGS_TTL_SECONDS = 900  # Klasemen diperbarui tiap 15 menit
SUMMARY_TTL_SECONDS = 120    # Summary H2H/cedera/statistik tiap 2 menit

# Daftar liga real-time yang diambil dari ESPN Public Scoreboard API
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
_standings_cache: dict[str, object] = {"ts": 0.0, "data": {}}
_summary_cache: dict[str, dict[str, object]] = {}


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
    data = fetch_json(url)
    events = data.get("events", []) if isinstance(data, dict) else []
    return {
        "meta": feed,
        "date": date_str,
        "ok": data is not None,
        "events": events,
    }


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

            # Khusus basket, ESPN sering menyimpan avgPointsFor / avgPointsAgainst langsung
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

    # Ekstrak H2H nyata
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

    # Ekstrak ESPN Predictor (jika tersedia)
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

    # Ekstrak Pickcenter (Over/Under line & spread pasar nyata)
    market = None
    picks = raw.get("pickcenter", [])
    if isinstance(picks, list) and picks:
        p0 = picks[0]
        market = {
            "provider": p0.get("provider", {}).get("name") or "ESPN Consensus",
            "overUnder": p0.get("overUnder"),
            "details": p0.get("details"),
            "spread": p0.get("spread"),
        }

    # Ekstrak Cedera / Pemain Absen nyata
    injuries = []
    for grp in raw.get("injuries", [])[:2]:
        team_name = grp.get("team", {}).get("shortDisplayName") or grp.get("team", {}).get("displayName") or ""
        players = []
        for inj in grp.get("injuries", [])[:5]:
            ath = inj.get("athlete", {})
            players.append({
                "name": ath.get("shortName") or ath.get("displayName") or "",
                "status": inj.get("status") or "",
                "type": inj.get("type", {}).get("description") or "",
            })
        if players:
            injuries.append({"team": team_name, "players": players})

    # Ekstrak Statistik Boxscore nyata (bila laga live/selesai atau tersedia)
    box_stats = []
    box_teams = raw.get("boxscore", {}).get("teams", [])
    if isinstance(box_teams, list) and len(box_teams) == 2:
        t0, t1 = box_teams[0], box_teams[1]
        s0 = {x.get("name"): x.get("displayValue") for x in t0.get("statistics", []) if x.get("name")}
        s1 = {x.get("name"): x.get("displayValue") for x in t1.get("statistics", []) if x.get("name")}
        keys_of_interest = [
            ("possessionPct", "Penguasaan Bola %"),
            ("totalShots", "Total Tembakan"),
            ("shotsOnTarget", "Tembakan Tepat Sasaran"),
            ("wonCorners", "Tendangan Sudut"),
            ("foulsCommitted", "Pelanggaran"),
            ("fieldGoalPct", "FG %"),
            ("threePointFieldGoalPct", "3PT %"),
            ("rebounds", "Rebound"),
            ("turnovers", "Turnover"),
        ]
        for k, label in keys_of_interest:
            if k in s0 and k in s1:
                box_stats.append({"label": label, "away": s0[k], "home": s1[k]})

    result = {
        "ok": True,
        "h2h": h2h,
        "predictor": predictor,
        "market": market,
        "injuries": injuries,
        "boxStats": box_stats,
    }
    with _cache_lock:
        _summary_cache[cache_key] = {"ts": now, "data": result}
    return result


def get_live_payload(force: bool = False) -> dict:
    now = time.time()
    with _cache_lock:
        if not force and _cache["payload"] is not None and (now - float(_cache["ts"])) < CACHE_TTL_SECONDS:
            cached = dict(_cache["payload"])  # type: ignore[arg-type]
            cached["fromCache"] = True
            return cached

    # Ambil klasemen asli secara paralel bersama jadwal pertandingan
    standings_map = get_standings_map(force=force)

    # Ambil hari ini (WIB), kemarin (untuk laga dini hari / live lintas UTC), dan besok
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

    # Deduplikasi event per ID & sisipkan data klasemen asli tim home/away
    seen_ids: set[str] = set()
    bundled_events = []
    feeds_ok = 0
    for item in results:
        if item["ok"]:
            feeds_ok += 1
        meta = item["meta"]
        league_std = standings_map.get(meta["path"], {})
        std_teams = league_std.get("teams", {}) if isinstance(league_std, dict) else {}
        league_avg = league_std.get("leagueAvg") if isinstance(league_std, dict) else None

        for ev in item["events"]:
            ev_id = str(ev.get("id", ""))
            key = f"{meta['path']}::{ev_id}"
            if not ev_id or key in seen_ids:
                continue
            seen_ids.add(key)

            team_stats = {}
            comp = (ev.get("competitions") or [{}])[0]
            for c in comp.get("competitors") or []:
                side = c.get("homeAway")
                tid = str(c.get("team", {}).get("id", ""))
                if side in ("home", "away") and tid in std_teams:
                    team_stats[side] = std_teams[tid]

            bundled_events.append({
                "meta": meta,
                "event": ev,
                "teamStats": team_stats,
                "leagueAvg": league_avg,
            })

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


class JackAnalystHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def end_headers(self):
        # Cegah cache agresif pada sw.js dan API
        if self.path.startswith("/api/") or self.path.startswith("/sw.js"):
            self.send_header("Cache-Control", "no-store, max-age=0")
        super().end_headers()

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/live":
            qs = urllib.parse.parse_qs(parsed.query)
            force = qs.get("force", ["0"])[0] == "1"
            payload = get_live_payload(force=force)
            raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
            return

        if parsed.path == "/api/summary":
            qs = urllib.parse.parse_qs(parsed.query)
            path = qs.get("path", [""])[0]
            ev_id = qs.get("event", [""])[0]
            payload = fetch_event_summary(path, ev_id)
            raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(200 if payload.get("ok") else 404)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
            return

        if parsed.path == "/api/health":
            raw = json.dumps({"ok": True, "app": "Jack Analyst", "port": PORT}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
            return

        return super().do_GET()

    def log_message(self, format, *args):
        sys.stderr.write(f"[Jack Analyst] {self.address_string()} - {format % args}\n")


class ReusableTCPServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
    allow_reuse_address = True
    daemon_threads = True


def main():
    print("=" * 56)
    print("  JACK ANALYST — Real-Time Sports Analytics Server")
    print("=" * 56)
    print(f"  Folder  : {ROOT}")
    print(f"  Buka    : http://localhost:{PORT}")
    print("  API Live: /api/live (ESPN Real-Time, auto-cache 45 dtk)")
    print("  Stop    : Tekan Ctrl + C di jendela ini")
    print("=" * 56)
    with ReusableTCPServer((HOST, PORT), JackAnalystHandler) as httpd:
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\nServer dihentikan.")


if __name__ == "__main__":
    main()
