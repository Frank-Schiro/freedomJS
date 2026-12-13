#!/usr/bin/env python3
"""
Dual-origin local test harness reproducing the Nancy Pelosi (Drupal EVO)
cross-origin iframe SameSite=Strict/Lax multi-cookie wizard flow — with NO CAPTCHA.

Starts two servers in one process:
  1. Host page (HTTP):   http://localhost:8123/examples/cookie-wizard-test.html
  2. Mock EVO (HTTPS):   https://127.0.0.1:8443/address_authentication?form=/contact

Usage:
  python3 examples/cookie-test-server.py
"""

import html
import http.cookies
import http.server
import json
import secrets
import ssl
import subprocess
import sys
import threading
import urllib.parse
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CERT_PATH = Path("/tmp/freedomjs-cookie-test-cert.pem")
KEY_PATH = Path("/tmp/freedomjs-cookie-test-key.pem")

HTTP_HOST = "localhost"
HTTP_PORT = 8124
HTTPS_HOST = "127.0.0.1"
HTTPS_PORT = 8443


def ensure_self_signed_cert() -> None:
    if CERT_PATH.exists() and KEY_PATH.exists():
        return
    subprocess.run(
        [
            "openssl",
            "req",
            "-x509",
            "-newkey",
            "rsa:2048",
            "-keyout",
            str(KEY_PATH),
            "-out",
            str(CERT_PATH),
            "-days",
            "30",
            "-nodes",
            "-subj",
            "/CN=127.0.0.1",
            "-addext",
            "subjectAltName=IP:127.0.0.1",
        ],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


def render_page(title: str, body: str) -> bytes:
    doc = f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>{html.escape(title)}</title>
  <style>
    body {{ font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 20px; color: #111827; background: #f8fafc; }}
    .card {{ max-width: 560px; background: #fff; border: 1px solid #cbd5e1; border-radius: 10px; padding: 20px; box-shadow: 0 1px 3px rgba(0,0,0,0.06); }}
    h1 {{ margin: 0 0 8px; font-size: 18px; }}
    .badge {{ display: inline-block; padding: 3px 8px; border-radius: 999px; font-size: 12px; font-weight: 600; margin-bottom: 12px; }}
    .ok {{ background: #dcfce7; color: #166534; }}
    .warn {{ background: #fef3c7; color: #92400e; }}
    .err {{ background: #fee2e2; color: #991b1b; }}
    label {{ display: block; font-size: 13px; font-weight: 600; margin: 10px 0 4px; }}
    input[type="text"], input[type="email"], select, textarea {{ width: 100%; padding: 8px; border: 1px solid #94a3b8; border-radius: 6px; font-size: 14px; box-sizing: border-box; }}
    textarea {{ min-height: 70px; }}
    input[type="submit"], button {{ margin-top: 14px; padding: 9px 16px; border: 0; border-radius: 6px; background: #1d4ed8; color: #fff; font-weight: 600; cursor: pointer; }}
    .meta {{ font-size: 12px; color: #475569; margin-top: 8px; }}
  </style>
</head>
<body>
  <div class="card">
    {body}
  </div>
</body>
</html>"""
    return doc.encode("utf-8")


class MockDrupalEvoHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, fmt: str, *args) -> None:
        sys.stderr.write(f"[mock-evo https] {self.command} {self.path} -> {fmt % args}\n")

    def parse_cookies(self) -> dict[str, str]:
        raw = self.headers.get("Cookie", "")
        jar = http.cookies.SimpleCookie()
        try:
            jar.load(raw)
        except http.cookies.CookieError:
            pass
        return {k: m.value for k, m in jar.items()}

    def send_frame_blocking_headers(self) -> None:
        # Mirror real *.house.gov headers (stripped by freedomJS DNR rules)
        self.send_header("X-Frame-Options", "SAMEORIGIN")
        self.send_header("Content-Security-Policy", "frame-ancestors 'self'")
        self.send_header("Cache-Control", "no-store")

    def send_html(self, status: int, title: str, body: str, extra_cookies: list[str] | None = None) -> None:
        payload = render_page(title, body)
        self.send_response(status)
        self.send_frame_blocking_headers()
        if extra_cookies:
            for c in extra_cookies:
                self.send_header("Set-Cookie", c)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def send_redirect(self, location: str, extra_cookies: list[str] | None = None) -> None:
        self.send_response(302)
        self.send_frame_blocking_headers()
        if extra_cookies:
            for c in extra_cookies:
                self.send_header("Set-Cookie", c)
        self.send_header("Location", location)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def read_form_body(self) -> dict[str, str]:
        length = int(self.headers.get("Content-Length", "0") or "0")
        raw = self.rfile.read(length).decode("utf-8", errors="replace") if length > 0 else ""
        parsed = urllib.parse.parse_qs(raw)
        return {k: v[0] for k, v in parsed.items() if v}

    def do_GET(self) -> None:
        u = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(u.query)
        cookies = self.parse_cookies()

        if u.path in ("/", "/address_authentication"):
            bounced = qs.get("bounced", ["0"])[0] == "1"
            banner = (
                '<div id="bounced-banner" class="badge err">BOUNCED TO STAGE 1: Missing evo_address_auth or SSESSdrupal cookie on Page 1 POST!</div>'
                if bounced
                else '<div class="badge warn">Stage 1 · Address Authentication Gate (Mock Drupal EVO)</div>'
            )
            body = f"""
            <h1>Mock Rep. Contact — Address Lookup</h1>
            {banner}
            <form id="address-auth-form" method="POST" action="/address_authentication?form=/contact">
              <label for="edit-address-lookup-address-line1">Street Address</label>
              <input id="edit-address-lookup-address-line1" name="address_lookup[address_line1]" type="text" required>
              <label for="edit-address-lookup-locality">City</label>
              <input id="edit-address-lookup-locality" name="address_lookup[locality]" type="text" required>
              <label for="edit-address-lookup-administrative-area">State</label>
              <select id="edit-address-lookup-administrative-area" name="address_lookup[administrative_area]">
                <option value="">- Select -</option>
                <option value="CA">California</option>
                <option value="NY">New York</option>
                <option value="TX">Texas</option>
              </select>
              <label for="edit-address-lookup-postal-code">ZIP Code</label>
              <input id="edit-address-lookup-postal-code" name="address_lookup[postal_code]" type="text" required>
              <input id="edit-submit" type="submit" value="Go To Next Step">
            </form>
            <p class="meta">Submitting sets TWO cookies on a 302 redirect: <code>SSESSdrupal (SameSite=Lax)</code> + <code>evo_address_auth (SameSite=Strict)</code>.</p>
            """
            self.send_html(200, "Stage 1 - Address Authentication", body)
            return

        if u.path == "/contact/email-me":
            has_auth = "evo_address_auth" in cookies
            has_sess = "SSESSdrupal" in cookies
            badge_cls = "ok" if (has_auth and has_sess) else "warn"
            # Just like pelosi.house.gov, GET /contact/email-me returns 200 even if cookies were dropped!
            body = f"""
            <h1>Contact Form — Wizard Page 1 (No CAPTCHA)</h1>
            <div id="p1-cookie-status" class="badge {badge_cls}">
              GET cookies arrived: evo_address_auth={'YES' if has_auth else 'NO'} · SSESSdrupal={'YES' if has_sess else 'NO'}
            </div>
            <form id="webform-submission-contact" method="POST" action="/contact/email-me">
              <label for="edit-honorific-2">Prefix</label>
              <select id="edit-honorific-2" name="honorific">
                <option value="">- Select -</option>
                <option value="Dr.">Dr.</option>
                <option value="Ms.">Ms.</option>
                <option value="Mr.">Mr.</option>
              </select>
              <label for="edit-first-name-2">First Name</label>
              <input id="edit-first-name-2" name="first_name" type="text" required>
              <label for="edit-last-name-2">Last Name</label>
              <input id="edit-last-name-2" name="last_name" type="text" required>
              <input id="edit-wizard-next" type="submit" value="Next Page">
            </form>
            <p class="meta">POSTing Next Page requires BOTH <code>evo_address_auth</code> and <code>SSESSdrupal</code> cookies, or Drupal bounces 302 → <code>/address_authentication</code>.</p>
            """
            self.send_html(200, "Wizard Page 1", body)
            return

        self.send_html(404, "Not Found", "<h1>404 Not Found</h1>")

    def do_POST(self) -> None:
        u = urllib.parse.urlparse(self.path)
        cookies = self.parse_cookies()

        if u.path == "/address_authentication":
            form = self.read_form_body()
            zip5 = urllib.parse.quote(form.get("address_lookup[postal_code]", "94102"))
            sess_val = f"sess_{secrets.token_hex(8)}"
            auth_val = f"auth_{secrets.token_hex(8)}"
            # Emit TWO Set-Cookie headers on a 302 redirect (exact Drupal EVO + Firefox \n-join scenario)
            self.send_redirect(
                f"/contact/email-me?zip5={zip5}",
                extra_cookies=[
                    f"SSESSdrupal={sess_val}; Path=/; Secure; HttpOnly; SameSite=Lax",
                    f"evo_address_auth={auth_val}; Path=/; Secure; HttpOnly; SameSite=Strict",
                ],
            )
            return

        if u.path == "/contact/email-me":
            form = self.read_form_body()
            has_auth = "evo_address_auth" in cookies
            has_sess = "SSESSdrupal" in cookies
            if not (has_auth and has_sess):
                # Exact Nancy Pelosi Drupal EVO failure mode: 302 bounce back to Stage 1
                self.send_redirect("/address_authentication?form=/contact&bounced=1")
                return

            first = html.escape(form.get("first_name", ""))
            last = html.escape(form.get("last_name", ""))
            body = f"""
            <h1>Contact Form — Wizard Page 2</h1>
            <div id="page2-marker" class="badge ok">PAGE 2 REACHED ✓ (evo_address_auth + SSESSdrupal preserved)</div>
            <p class="meta">Constituent from Page 1: <strong>{first} {last}</strong></p>
            <form id="webform-page-2" onsubmit="return false;">
              <label for="edit-email">Email</label>
              <input id="edit-email" name="email" type="email">
              <label for="edit-topic">Issue / Topic</label>
              <select id="edit-topic" name="issue_topic">
                <option value="">- Select -</option>
                <option value="Other">Other</option>
                <option value="Technology">Technology</option>
              </select>
              <label for="edit-subject">Subject</label>
              <input id="edit-subject" name="subject" type="text">
              <label for="edit-message">Message</label>
              <textarea id="edit-message" name="message"></textarea>
              <button id="ajax-verify-btn" type="button">Verify AJAX (XHR) Cookie</button>
              <div id="ajax-result" class="meta"></div>
            </form>
            <script>
              document.getElementById('ajax-verify-btn').addEventListener('click', async () => {{
                const res = await fetch('/api/wizard-check', {{ method: 'POST', credentials: 'include' }});
                const data = await res.json();
                const el = document.getElementById('ajax-result');
                if (res.ok && data.ok) {{
                  el.innerHTML = '<span id="ajax-ok-marker" class="badge ok">AJAX XHR COOKIE CHECK PASSED ✓</span>';
                }} else {{
                  el.innerHTML = '<span class="badge err">AJAX XHR COOKIE CHECK FAILED</span>';
                }}
              }});
            </script>
            """
            self.send_html(
                200,
                "Wizard Page 2",
                body,
                extra_cookies=["evo_wizard_step=2; Path=/; Secure; HttpOnly; SameSite=Strict"],
            )
            return

        if u.path == "/api/wizard-check":
            ok = (
                "evo_address_auth" in cookies
                and "SSESSdrupal" in cookies
                and cookies.get("evo_wizard_step") == "2"
            )
            payload = json.dumps({"ok": ok}).encode("utf-8")
            self.send_response(200 if ok else 403)
            self.send_frame_blocking_headers()
            if ok:
                self.send_header(
                    "Set-Cookie",
                    "evo_ajax_ok=1; Path=/; Secure; HttpOnly; SameSite=Strict",
                )
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            return

        self.send_html(404, "Not Found", "<h1>404 Not Found</h1>")


class StaticHostHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, fmt: str, *args) -> None:
        sys.stderr.write(f"[host http] {self.command} {self.path} -> {fmt % args}\n")


def main() -> None:
    ensure_self_signed_cert()

    http.server.ThreadingHTTPServer.allow_reuse_address = True

    http_server = None
    try:
        http_server = http.server.ThreadingHTTPServer((HTTP_HOST, HTTP_PORT), StaticHostHandler)
        t_http = threading.Thread(target=http_server.serve_forever, daemon=True)
        t_http.start()
    except OSError:
        print(f"Note: http://{HTTP_HOST}:{HTTP_PORT} is already in use; reusing existing static server.", flush=True)

    https_server = http.server.ThreadingHTTPServer((HTTPS_HOST, HTTPS_PORT), MockDrupalEvoHandler)
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(certfile=str(CERT_PATH), keyfile=str(KEY_PATH))
    https_server.socket = ctx.wrap_socket(https_server.socket, server_side=True)

    t_https = threading.Thread(target=https_server.serve_forever, daemon=True)
    t_https.start()

    print(f"Host page:   http://{HTTP_HOST}:{HTTP_PORT}/examples/cookie-wizard-test.html", flush=True)
    print(f"Mock EVO:    https://{HTTPS_HOST}:{HTTPS_PORT}/address_authentication?form=/contact", flush=True)
    print("Press Ctrl+C to stop.", flush=True)

    try:
        t_https.join()
    except KeyboardInterrupt:
        if http_server:
            http_server.shutdown()
        https_server.shutdown()


if __name__ == "__main__":
    main()
