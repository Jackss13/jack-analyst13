#!/usr/bin/env python3
"""
Jack Analyst — Local Web Server Wrapper
Hanya untuk menjalankan secara lokal lewat `Jalankan Jack Analyst.bat`.
Di Vercel, fungsi API dijalankan langsung dari folder `api/*.py`.
"""

from __future__ import annotations

import http.server
import json
import os
import socketserver
import sys
import urllib.parse
from pathlib import Path

ROOT = Path(__file__).resolve().parent
API_DIR = ROOT / "api"
if str(API_DIR) not in sys.path:
    sys.path.insert(0, str(API_DIR))

from _engine import LEAGUE_FEEDS, _parse_standings_entries, fetch_event_summary, get_live_payload  # noqa: E402,F401

PORT = int(os.environ.get("PORT", "8080"))
HOST = os.environ.get("HOST", "0.0.0.0")


class JackAnalystHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def end_headers(self):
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
    print("  JACK ANALYST — Local Real-Time Server")
    print("=" * 56)
    print(f"  Folder  : {ROOT}")
    print(f"  Buka    : http://localhost:{PORT}")
    print("  Stop    : Tekan Ctrl + C")
    print("=" * 56)
    with ReusableTCPServer((HOST, PORT), JackAnalystHandler) as httpd:
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\nServer dihentikan.")


if __name__ == "__main__":
    main()
