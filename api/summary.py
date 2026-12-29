"""Vercel Serverless Function — /api/summary"""

from http.server import BaseHTTPRequestHandler
import json
import sys
import urllib.parse
from pathlib import Path

API_DIR = Path(__file__).resolve().parent
if str(API_DIR) not in sys.path:
    sys.path.insert(0, str(API_DIR))

from _engine import fetch_event_summary  # noqa: E402


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(parsed.query)
        path = qs.get("path", [""])[0]
        event_id = qs.get("event", [""])[0]

        payload = fetch_event_summary(path, event_id)
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")

        self.send_response(200 if payload.get("ok") else 404)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "s-maxage=90, stale-while-revalidate=120")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)
