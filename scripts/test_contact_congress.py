#!/usr/bin/env python3
"""
Automated Chrome CDP test runner for examples/contact-congress.html.

Drives Google Chrome directly via the Chrome DevTools Protocol (CDP) with the
unpacked freedomJS extension (dist/chrome), tests either House or Senate
representatives, pauses for manual CAPTCHA solving when prompted, treats any
manualStep fallback as a failure, and appends one CSV row after every test.

Examples:
  .venv/bin/python scripts/test_contact_congress.py --chamber senate --browser chrome
  .venv/bin/python scripts/test_contact_congress.py --chamber house --browser chrome --state CA,NY
  .venv/bin/python scripts/test_contact_congress.py --chamber senate --address "200 E Santa Clara St, San Jose, CA, 95113"
"""

import argparse
import csv
import functools
import http.server
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

import websocket

ROOT = Path(__file__).resolve().parent.parent
DIST_CHROME = ROOT / "dist" / "chrome"
DEFAULT_SAMPLE_ADDRESSES = ROOT / "scripts" / "sample-addresses.csv"
DEFAULT_CSV = ROOT / "artifacts" / "contact-congress-results.csv"
DEFAULT_PROFILE_DIR = Path.home() / ".cache" / "freedomjs-cdp-chrome"

CSV_COLUMNS = [
    "timestamp",
    "browser",
    "chamber",
    "state",
    "district",
    "bioguide_id",
    "name",
    "party",
    "url",
    "working",
    "reason",
    "fields_filled",
    "pages_visited",
    "captcha_seen",
    "duration_s",
]


class CDPError(RuntimeError):
    pass


class CDPClient:
    """Minimal synchronous Chrome DevTools Protocol client over WebSocket."""

    def __init__(self, ws_url: str, timeout: float = 30.0):
        self.ws_url = ws_url
        self.ws = websocket.create_connection(ws_url, timeout=timeout, suppress_origin=True)
        self._seq = 0

    def close(self) -> None:
        try:
            self.ws.close()
        except Exception:
            pass

    def send(self, method: str, params: dict | None = None, timeout: float = 30.0) -> dict:
        self._seq += 1
        msg_id = self._seq
        payload = {"id": msg_id, "method": method}
        if params is not None:
            payload["params"] = params
        self.ws.settimeout(timeout)
        self.ws.send(json.dumps(payload))
        deadline = time.monotonic() + timeout
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise CDPError(f"CDP timeout waiting for {method}")
            self.ws.settimeout(remaining)
            raw = self.ws.recv()
            data = json.loads(raw)
            if data.get("id") == msg_id:
                if "error" in data:
                    raise CDPError(f"CDP {method} error: {data['error']}")
                return data.get("result", {})

    def evaluate(self, expression: str, await_promise: bool = False, timeout: float = 30.0):
        res = self.send(
            "Runtime.evaluate",
            {
                "expression": expression,
                "returnByValue": True,
                "awaitPromise": await_promise,
            },
            timeout=timeout,
        )
        if "exceptionDetails" in res:
            details = res["exceptionDetails"]
            desc = details.get("exception", {}).get("description") or details.get("text") or str(details)
            raise CDPError(f"JS exception: {desc}")
        return res.get("result", {}).get("value")

    def click_selector(self, selector: str, timeout: float = 10.0) -> bool:
        """Click an element using trusted CDP Input.dispatchMouseEvent (preserves userActivation)."""
        deadline = time.monotonic() + timeout
        coords = None
        while time.monotonic() < deadline:
            coords = self.evaluate(
                f"""(() => {{
                    const el = document.querySelector({json.dumps(selector)});
                    if (!el) return null;
                    if (el.disabled) return {{ disabled: true }};
                    el.scrollIntoView({{ block: 'center', inline: 'center' }});
                    const r = el.getBoundingClientRect();
                    if (r.width === 0 || r.height === 0) return null;
                    return {{ x: r.left + r.width / 2, y: r.top + r.height / 2, disabled: false }};
                }})()"""
            )
            if coords and not coords.get("disabled"):
                break
            time.sleep(0.15)

        if not coords or coords.get("disabled"):
            return False

        x = float(coords["x"])
        y = float(coords["y"])
        self.send("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": x, "y": y})
        self.send(
            "Input.dispatchMouseEvent",
            {"type": "mousePressed", "x": x, "y": y, "button": "left", "clickCount": 1},
        )
        self.send(
            "Input.dispatchMouseEvent",
            {"type": "mouseReleased", "x": x, "y": y, "button": "left", "clickCount": 1},
        )
        return True

    def set_input_value(self, selector: str, value: str) -> None:
        self.evaluate(
            f"""(() => {{
                const el = document.querySelector({json.dumps(selector)});
                if (!el) throw new Error('Input not found: ' + {json.dumps(selector)});
                el.value = {json.dumps(value)};
                el.dispatchEvent(new Event('input', {{ bubbles: true }}));
                el.dispatchEvent(new Event('change', {{ bubbles: true }}));
            }})()"""
        )


def cdp_list_targets(cdp_port: int) -> list[dict]:
    url = f"http://127.0.0.1:{cdp_port}/json/list"
    with urllib.request.urlopen(url, timeout=5) as resp:
        return json.loads(resp.read().decode("utf-8"))


def wait_for_cdp(cdp_port: int, timeout: float = 20.0) -> list[dict]:
    deadline = time.monotonic() + timeout
    last_err = None
    while time.monotonic() < deadline:
        try:
            targets = cdp_list_targets(cdp_port)
            if isinstance(targets, list):
                return targets
        except Exception as err:
            last_err = err
        time.sleep(0.25)
    raise RuntimeError(f"Chrome CDP did not become ready on port {cdp_port}: {last_err}")


def pick_free_port(preferred: int) -> int:
    for port in (preferred, 0):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                sock.bind(("127.0.0.1", port))
                return sock.getsockname()[1]
            except OSError:
                continue
    raise RuntimeError("Could not bind a local HTTP port")


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        pass


def start_static_server(preferred_port: int) -> tuple[http.server.ThreadingHTTPServer, int]:
    port = pick_free_port(preferred_port)
    handler = functools.partial(QuietHandler, directory=str(ROOT))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", port), handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, port


def find_chrome_binary() -> str:
    for candidate in ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser"):
        path = shutil.which(candidate)
        if path:
            return path
    raise RuntimeError("Could not find google-chrome / chromium on PATH")


def launch_chrome(cdp_port: int, profile_dir: Path) -> subprocess.Popen:
    if not DIST_CHROME.is_dir():
        raise RuntimeError(f"Missing {DIST_CHROME}. Run 'make build' first.")
    chrome_bin = find_chrome_binary()
    profile_dir.mkdir(parents=True, exist_ok=True)
    args = [
        chrome_bin,
        f"--remote-debugging-port={cdp_port}",
        "--remote-allow-origins=*",
        f"--user-data-dir={profile_dir}",
        f"--disable-extensions-except={DIST_CHROME}",
        f"--load-extension={DIST_CHROME}",
        "--disable-blink-features=AutomationControlled",
        "--no-first-run",
        "--no-default-browser-check",
        "--window-size=1440,960",
        "about:blank",
    ]
    return subprocess.Popen(
        args,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


def approve_pending_popup_if_present(cdp_port: int) -> bool:
    """Auto-approve freedomJS popup.html?pending=1 if open."""
    try:
        targets = cdp_list_targets(cdp_port)
    except Exception:
        return False

    for t in targets:
        url = t.get("url", "")
        ws_url = t.get("webSocketDebuggerUrl")
        if not ws_url:
            continue
        if "popup.html" in url and "pending=1" in url:
            popup = None
            try:
                popup = CDPClient(ws_url, timeout=10.0)
                if popup.click_selector("#addBtn", timeout=5.0):
                    print("[chrome] Auto-approved freedomJS connection popup.")
                    time.sleep(0.5)
                    return True
            except Exception as err:
                print(f"[chrome] Warning: could not click #addBtn in approval popup: {err}")
            finally:
                if popup:
                    popup.close()
    return False


OBSERVER_JS = r"""
(() => {
  if (!window.__fjsTestObserver) {
    window.__fjsTestObserver = true;
    window.__fjsTestState = {
      manualWaiting: false,
      manualEvents: [],
      captchaState: null,
      captchaProvider: null,
      captchaSeen: false,
      captchaEvents: []
    };
    window.addEventListener('message', event => {
      if (event.source !== window) return;
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.channel === 'FREEDOMJS_MANUAL_EVENT') {
        window.__fjsTestState.manualEvents.push({ state: msg.state, host: msg.host || '', ts: Date.now() });
        if (msg.state === 'waiting') {
          window.__fjsTestState.manualWaiting = true;
        }
      } else if (msg.channel === 'FREEDOMJS_CAPTCHA_EVENT') {
        window.__fjsTestState.captchaEvents.push({ state: msg.state, provider: msg.provider || '', ts: Date.now() });
        window.__fjsTestState.captchaState = msg.state || null;
        if (msg.provider) window.__fjsTestState.captchaProvider = msg.provider;
        if (msg.state === 'waiting') {
          window.__fjsTestState.captchaSeen = true;
        }
      }
    });
  }
  window.__fjsResetTestState = () => {
    window.__fjsTestState = {
      manualWaiting: false,
      manualEvents: [],
      captchaState: null,
      captchaProvider: null,
      captchaSeen: false,
      captchaEvents: []
    };
  };
  return true;
})()
"""


def wait_for_document_ready(client: CDPClient, timeout: float = 20.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            ready = client.evaluate("document.readyState === 'complete' && !!document.getElementById('findRepsBtn')")
            if ready:
                client.evaluate(OBSERVER_JS)
                return
        except Exception:
            pass
        time.sleep(0.2)
    raise RuntimeError("contact-congress.html did not finish loading")


def navigate_and_prepare(client: CDPClient, page_url: str, cdp_port: int) -> None:
    client.send("Page.enable")
    client.send("Runtime.enable")
    client.send("Page.navigate", {"url": page_url})
    wait_for_document_ready(client)
    # Give auto-detect a brief moment to open the approval popup on first load
    time.sleep(0.8)
    approve_pending_popup_if_present(cdp_port)


def reload_and_prepare(client: CDPClient, cdp_port: int) -> None:
    client.send("Page.reload", {"ignoreCache": False})
    time.sleep(0.5)
    wait_for_document_ready(client)
    time.sleep(0.5)
    approve_pending_popup_if_present(cdp_port)


def resolve_address_on_page(client: CDPClient, address: dict | None, cdp_port: int) -> tuple[str | None, list[dict]]:
    """Fill optional address, click Find My Representatives, and return (district_key, REP_SLOTS)."""
    # Ensure landing view is visible
    on_landing = client.evaluate("!document.getElementById('landing').hidden")
    if not on_landing:
        client.click_selector("#editFormBtn", timeout=5.0)
        time.sleep(0.2)

    if address is not None:
        client.set_input_value("#profStreet", address["street"])
        client.set_input_value("#profAddress2", address.get("address2", ""))
        client.set_input_value("#profCity", address["city"])
        client.set_input_value("#profState", address["state"])
        client.set_input_value("#profZip", address["zip"])
        client.set_input_value("#profZip4", address.get("zip4", "0000"))

    if not client.click_selector("#findRepsBtn", timeout=10.0):
        raise RuntimeError("Could not click #findRepsBtn")

    deadline = time.monotonic() + 25.0
    while time.monotonic() < deadline:
        approve_pending_popup_if_present(cdp_port)
        state = client.evaluate(
            """(() => ({
                workspaceVisible: !document.getElementById('workspace').hidden,
                lookupError: (document.getElementById('lookupError')?.textContent || '').trim(),
                districtKey: typeof currentDistrictKey === 'string' ? currentDistrictKey : null,
                slots: typeof REP_SLOTS !== 'undefined' ? REP_SLOTS : []
            }))()"""
        )
        if state["workspaceVisible"]:
            return state["districtKey"], state["slots"]
        if state["lookupError"]:
            raise RuntimeError(f"Representative lookup failed: {state['lookupError']}")
        time.sleep(0.3)

    raise RuntimeError("Timed out waiting for representative lookup")


def extract_failure_reason(steps: list[dict], status_text: str, prefix: str = "") -> str:
    # Prefer the most recent warn/error step meta or label
    for step in reversed(steps):
        cls = step.get("cls", "")
        if "error" in cls or "warn" in cls:
            label = step.get("label", "").strip()
            meta = step.get("meta", "").strip()
            detail = f"{label}: {meta}" if (label and meta) else (meta or label)
            if detail:
                return f"{prefix}{detail}" if prefix else detail
    # Fallback to manual step title
    for step in reversed(steps):
        if "manualStep" in (step.get("val") or ""):
            label = step.get("label", "").strip()
            meta = step.get("meta", "").strip()
            detail = f"{label}: {meta}" if (label and meta) else (label or "manualStep")
            return f"{prefix}{detail}" if prefix else detail
    clean_status = (status_text or "").strip()
    if clean_status:
        return f"{prefix}{clean_status}" if prefix else clean_status
    return f"{prefix}unknown" if prefix else "unknown"


def parse_counts(steps: list[dict], progress_text: str) -> tuple[int, int]:
    fields_filled = 0
    m = re.search(r"(\d+)\s+filled", progress_text or "")
    if m:
        fields_filled = int(m.group(1))

    pages_visited = 0
    for step in steps:
        for txt in (step.get("label", ""), step.get("val", "")):
            pm = re.search(r"Page\s+(\d+)", txt)
            if pm:
                pages_visited = max(pages_visited, int(pm.group(1)))
            am = re.search(r"(\d+)\s+field\(s\)\s+filled\s+across\s+(\d+)\s+page", txt)
            if am:
                fields_filled = max(fields_filled, int(am.group(1)))
                pages_visited = max(pages_visited, int(am.group(2)))
    return fields_filled, pages_visited


def run_member_test(
    client: CDPClient,
    cdp_port: int,
    slot_idx: int,
    member: dict,
    district_key: str | None,
    browser: str,
    run_timeout: float,
    captcha_timeout: float,
) -> tuple[dict, bool]:
    """
    Execute Automate on #repBtn{slot_idx}.
    Returns (csv_row_dict, needs_reload).
    """
    client.evaluate("window.__fjsResetTestState && window.__fjsResetTestState()")
    start_ts = time.monotonic()

    btn_sel = f"#repBtn{slot_idx}"
    if not client.click_selector(btn_sel, timeout=10.0):
        row = make_row(
            browser=browser,
            member=member,
            district_key=district_key,
            working=False,
            reason=f"could_not_click_{btn_sel}",
            fields_filled=0,
            pages_visited=0,
            captcha_seen=False,
            duration_s=time.monotonic() - start_ts,
        )
        return row, False

    saw_started = False
    active_elapsed = 0.0
    captcha_wait_elapsed = 0.0
    captcha_prompted = False
    last_tick = time.monotonic()

    while True:
        time.sleep(0.5)
        now = time.monotonic()
        dt = now - last_tick
        last_tick = now

        approve_pending_popup_if_present(cdp_port)

        snap = client.evaluate(
            f"""(() => {{
                const btn = document.querySelector({json.dumps(btn_sel)});
                const steps = [...document.querySelectorAll('#stepList li.step')].map(li => ({{
                    cls: li.className || '',
                    label: (li.querySelector('.step-label')?.textContent || '').trim(),
                    val: (li.querySelector('.step-val')?.textContent || '').trim(),
                    meta: (li.querySelector('.step-meta')?.textContent || '').trim()
                }}));
                return {{
                    isRunning: typeof isRunning === 'boolean' ? isRunning : false,
                    isConnecting: typeof isConnecting === 'boolean' ? isConnecting : false,
                    btnDone: btn ? btn.classList.contains('is-done') : false,
                    btnActive: btn ? btn.classList.contains('is-active') : false,
                    statusText: (document.getElementById('status')?.textContent || '').trim(),
                    progressText: (document.getElementById('progressText')?.textContent || '').trim(),
                    observer: window.__fjsTestState || {{}},
                    steps
                }};
            }})()"""
        )

        obs = snap.get("observer") or {}
        steps = snap.get("steps") or []
        status_text = snap.get("statusText") or ""
        progress_text = snap.get("progressText") or ""
        is_running = bool(snap.get("isRunning"))
        is_connecting = bool(snap.get("isConnecting"))
        captcha_seen = bool(obs.get("captchaSeen"))
        captcha_state = obs.get("captchaState")

        if is_running or is_connecting or len(steps) > 1:
            saw_started = True

        # 1. Manual fallback check -> immediate FAIL (fallback to manual is a fail)
        manual_step_in_log = any("manualStep" in (s.get("val") or "") for s in steps)
        if obs.get("manualWaiting") or manual_step_in_log:
            fields_filled, pages_visited = parse_counts(steps, progress_text)
            reason = extract_failure_reason(steps, status_text, prefix="manual_fallback: ")
            row = make_row(
                browser=browser,
                member=member,
                district_key=district_key,
                working=False,
                reason=reason,
                fields_filled=fields_filled,
                pages_visited=pages_visited,
                captcha_seen=captcha_seen,
                duration_s=time.monotonic() - start_ts,
            )
            return row, True

        # 2. CAPTCHA waiting -> pause run timeout & poll for human completion
        if captcha_state == "waiting":
            if not captcha_prompted:
                provider = obs.get("captchaProvider") or "CAPTCHA"
                print(
                    f"[{browser}] CAPTCHA ({provider}) detected for {member.get('name')} "
                    f"— please solve it in the Chrome window (timeout {int(captcha_timeout)}s)...",
                    flush=True,
                )
                captcha_prompted = True
            captcha_wait_elapsed += dt
            if captcha_wait_elapsed >= captcha_timeout:
                fields_filled, pages_visited = parse_counts(steps, progress_text)
                row = make_row(
                    browser=browser,
                    member=member,
                    district_key=district_key,
                    working=False,
                    reason=f"captcha_timeout_{int(captcha_timeout)}s",
                    fields_filled=fields_filled,
                    pages_visited=pages_visited,
                    captcha_seen=True,
                    duration_s=time.monotonic() - start_ts,
                )
                return row, True
            continue
        else:
            if captcha_prompted and captcha_state == "solved":
                print(f"[{browser}] CAPTCHA solved for {member.get('name')} — resuming automation.", flush=True)
                captcha_prompted = False
            elif captcha_state in ("cancelled", "timeout"):
                fields_filled, pages_visited = parse_counts(steps, progress_text)
                row = make_row(
                    browser=browser,
                    member=member,
                    district_key=district_key,
                    working=False,
                    reason=f"captcha_{captcha_state}",
                    fields_filled=fields_filled,
                    pages_visited=pages_visited,
                    captcha_seen=True,
                    duration_s=time.monotonic() - start_ts,
                )
                return row, False

        active_elapsed += dt

        # 3. Normal completion check
        if saw_started and not is_running and not is_connecting:
            fields_filled, pages_visited = parse_counts(steps, progress_text)
            has_error = any("error" in (s.get("cls") or "") for s in steps)
            all_complete = any(
                s.get("label") == "All Fields Complete" and "done" in (s.get("cls") or "")
                for s in steps
            )
            if all_complete and not has_error and not obs.get("manualWaiting"):
                row = make_row(
                    browser=browser,
                    member=member,
                    district_key=district_key,
                    working=True,
                    reason="ok",
                    fields_filled=fields_filled,
                    pages_visited=pages_visited,
                    captcha_seen=captcha_seen,
                    duration_s=time.monotonic() - start_ts,
                )
                return row, False
            else:
                reason = extract_failure_reason(steps, status_text)
                row = make_row(
                    browser=browser,
                    member=member,
                    district_key=district_key,
                    working=False,
                    reason=reason,
                    fields_filled=fields_filled,
                    pages_visited=pages_visited,
                    captcha_seen=captcha_seen,
                    duration_s=time.monotonic() - start_ts,
                )
                return row, False

        # 4. Run timeout (excluding CAPTCHA pause time)
        if active_elapsed >= run_timeout:
            fields_filled, pages_visited = parse_counts(steps, progress_text)
            reason = f"timeout_{int(run_timeout)}s: {status_text or progress_text or 'stalled'}"
            row = make_row(
                browser=browser,
                member=member,
                district_key=district_key,
                working=False,
                reason=reason,
                fields_filled=fields_filled,
                pages_visited=pages_visited,
                captcha_seen=captcha_seen,
                duration_s=time.monotonic() - start_ts,
            )
            return row, True


def make_row(
    *,
    browser: str,
    member: dict,
    district_key: str | None,
    working: bool,
    reason: str,
    fields_filled: int,
    pages_visited: int,
    captcha_seen: bool,
    duration_s: float,
) -> dict:
    return {
        "timestamp": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "browser": browser,
        "chamber": member.get("chamber", ""),
        "state": member.get("state", ""),
        "district": district_key if member.get("chamber") == "House" and district_key else "",
        "bioguide_id": member.get("bioguideId", ""),
        "name": member.get("name", ""),
        "party": member.get("party", ""),
        "url": member.get("url", ""),
        "working": "true" if working else "false",
        "reason": reason,
        "fields_filled": fields_filled,
        "pages_visited": pages_visited,
        "captcha_seen": "true" if captcha_seen else "false",
        "duration_s": round(duration_s, 1),
    }


def append_csv_row(csv_path: Path, row: dict) -> None:
    csv_path.parent.mkdir(parents=True, exist_ok=True)
    needs_header = not csv_path.exists() or csv_path.stat().st_size == 0
    with csv_path.open("a", newline="", encoding="utf-8") as fh:
        writer = csv.DictWriter(fh, fieldnames=CSV_COLUMNS)
        if needs_header:
            writer.writeheader()
        writer.writerow(row)
        fh.flush()


def load_tested_keys(csv_path: Path) -> set[tuple[str, str]]:
    if not csv_path.exists():
        return set()
    tested: set[tuple[str, str]] = set()
    with csv_path.open("r", newline="", encoding="utf-8") as fh:
        for row in csv.DictReader(fh):
            ident = row.get("bioguide_id") or row.get("url") or row.get("name") or ""
            browser = row.get("browser", "")
            if ident and browser:
                tested.add((ident, browser))
    return tested


def parse_address_string(raw: str) -> dict:
    parts = [p.strip() for p in raw.split(",")]
    if len(parts) < 4:
        raise ValueError(f"Expected 'Street, City, ST, ZIP' for --address, got: {raw!r}")
    return {
        "street": parts[0],
        "city": parts[1],
        "state": parts[2].upper(),
        "zip": parts[3],
    }


def load_addresses(args: argparse.Namespace) -> list[dict | None]:
    """Return list of address dicts, or [None] to use contact-congress.html's built-in default."""
    addresses: list[dict] = []

    if args.address:
        for raw in args.address:
            addresses.append(parse_address_string(raw))

    csv_source: Path | None = None
    if args.addresses:
        csv_source = Path(args.addresses)
    elif args.state and not args.address:
        csv_source = DEFAULT_SAMPLE_ADDRESSES

    if csv_source is not None:
        if not csv_source.is_file():
            raise FileNotFoundError(f"Address CSV not found: {csv_source}")
        with csv_source.open("r", newline="", encoding="utf-8") as fh:
            for row in csv.DictReader(fh):
                st = (row.get("state") or "").strip().upper()
                if not st:
                    continue
                addresses.append(
                    {
                        "street": (row.get("street") or "").strip(),
                        "city": (row.get("city") or "").strip(),
                        "state": st,
                        "zip": (row.get("zip") or "").strip(),
                    }
                )

    if args.state:
        wanted = {s.strip().upper() for s in args.state.split(",") if s.strip()}
        addresses = [a for a in addresses if a["state"] in wanted]
        if not addresses:
            raise ValueError(f"No addresses matched --state {args.state!r}")

    if not addresses:
        return [None]
    return addresses


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Automated Chrome CDP test runner for examples/contact-congress.html."
    )
    parser.add_argument(
        "--chamber",
        required=True,
        choices=["senate", "house"],
        help="Chamber to test: 'senate' or 'house'.",
    )
    parser.add_argument(
        "--browser",
        default="chrome",
        choices=["chrome", "firefox"],
        help="Browser to test (default: chrome; firefox not supported yet).",
    )
    parser.add_argument(
        "--address",
        action="append",
        help="Constituent address as 'Street, City, ST, ZIP' (repeatable). Defaults to the page's pre-filled address.",
    )
    parser.add_argument(
        "--addresses",
        help="Path to CSV of addresses (columns: street,city,state,zip).",
    )
    parser.add_argument(
        "--state",
        help="Comma-separated 2-letter state codes to filter addresses (uses scripts/sample-addresses.csv if --addresses is omitted).",
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=None,
        help="Maximum number of member tests to run.",
    )
    parser.add_argument(
        "--skip-tested",
        action="store_true",
        help="Skip members already recorded for this browser in --csv.",
    )
    parser.add_argument(
        "--csv",
        default=str(DEFAULT_CSV),
        help=f"Output CSV path (default: {DEFAULT_CSV.relative_to(ROOT)}).",
    )
    parser.add_argument(
        "--cdp-port",
        type=int,
        default=9222,
        help="Chrome remote debugging port (default: 9222).",
    )
    parser.add_argument(
        "--attach",
        action="store_true",
        help="Attach to an already-running Chrome instance on --cdp-port instead of launching one.",
    )
    parser.add_argument(
        "--profile-dir",
        default=str(DEFAULT_PROFILE_DIR),
        help=f"Persistent Chrome user-data-dir when launching Chrome (default: {DEFAULT_PROFILE_DIR}).",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=8126,
        help="Preferred local HTTP port for serving examples/contact-congress.html (default: 8126).",
    )
    parser.add_argument(
        "--run-timeout",
        type=float,
        default=120.0,
        help="Per-member automation timeout in seconds, excluding CAPTCHA pauses (default: 120).",
    )
    parser.add_argument(
        "--captcha-timeout",
        type=float,
        default=300.0,
        help="Max seconds to wait for manual CAPTCHA solve (default: 300).",
    )
    return parser


def main() -> int:
    parser = build_arg_parser()
    args = parser.parse_args()

    if args.browser == "firefox":
        print("Firefox testing is not supported yet. Use --browser chrome.", file=sys.stderr)
        return 2

    addresses = load_addresses(args)
    csv_path = Path(args.csv)
    tested_keys = load_tested_keys(csv_path) if args.skip_tested else set()
    target_chamber = "Senate" if args.chamber == "senate" else "House"

    server, http_port = start_static_server(args.port)
    page_url = f"http://127.0.0.1:{http_port}/examples/contact-congress.html"
    chrome_proc = None
    client = None

    passed = 0
    failed = 0
    total_run = 0

    try:
        if not args.attach:
            print(f"[chrome] Launching Chrome with dist/chrome on CDP port {args.cdp_port}...", flush=True)
            chrome_proc = launch_chrome(args.cdp_port, Path(args.profile_dir))

        targets = wait_for_cdp(args.cdp_port)
        page_target = next(
            (t for t in targets if t.get("type") == "page" and t.get("webSocketDebuggerUrl")),
            None,
        )
        if not page_target:
            raise RuntimeError("No debuggable Chrome page target found")

        client = CDPClient(page_target["webSocketDebuggerUrl"])
        print(f"[chrome] Opening {page_url}", flush=True)
        navigate_and_prepare(client, page_url, args.cdp_port)

        for addr_idx, addr in enumerate(addresses):
            if args.limit is not None and total_run >= args.limit:
                break

            label = (
                f"{addr['street']}, {addr['city']}, {addr['state']} {addr['zip']}"
                if addr
                else "default page address"
            )
            print(f"\n=== Address {addr_idx + 1}/{len(addresses)}: {label} ===", flush=True)
            try:
                district_key, slots = resolve_address_on_page(client, addr, args.cdp_port)
            except Exception as err:
                print(f"[chrome] Address lookup error: {err}", flush=True)
                continue

            matching_indices = [
                i
                for i, m in enumerate(slots)
                if m and not m.get("vacant") and m.get("url") and m.get("chamber") == target_chamber
            ]
            if not matching_indices:
                print(f"[chrome] No active {target_chamber} members resolved for {label}.", flush=True)
                continue

            for pos, slot_idx in enumerate(matching_indices):
                if args.limit is not None and total_run >= args.limit:
                    break

                member = slots[slot_idx]
                ident = member.get("bioguideId") or member.get("url") or member.get("name") or ""
                if args.skip_tested and (ident, args.browser) in tested_keys:
                    print(f"[chrome] Skipping already-tested {member.get('name')} ({ident})", flush=True)
                    continue

                print(
                    f"[chrome] Testing {member.get('chamber')} · {member.get('name')} "
                    f"({member.get('party')}-{member.get('state')}) · {member.get('url')}",
                    flush=True,
                )
                row, needs_reload = run_member_test(
                    client=client,
                    cdp_port=args.cdp_port,
                    slot_idx=slot_idx,
                    member=member,
                    district_key=district_key,
                    browser=args.browser,
                    run_timeout=args.run_timeout,
                    captcha_timeout=args.captcha_timeout,
                )
                append_csv_row(csv_path, row)
                tested_keys.add((ident, args.browser))
                total_run += 1

                if row["working"] == "true":
                    passed += 1
                    print(
                        f"  -> PASS (working=true) | {row['fields_filled']} filled, "
                        f"{row['pages_visited']} page(s), {row['duration_s']}s",
                        flush=True,
                    )
                else:
                    failed += 1
                    print(
                        f"  -> FAIL (working=false) | {row['reason']} "
                        f"({row['fields_filled']} filled, {row['duration_s']}s)",
                        flush=True,
                    )

                if needs_reload:
                    reload_and_prepare(client, args.cdp_port)
                    has_more_for_addr = (
                        pos + 1 < len(matching_indices)
                        and (args.limit is None or total_run < args.limit)
                    )
                    if has_more_for_addr:
                        district_key, slots = resolve_address_on_page(client, addr, args.cdp_port)

        print(
            f"\nDone: {total_run} tested ({passed} working, {failed} failed). CSV: {csv_path}",
            flush=True,
        )
        return 0
    finally:
        if client:
            client.close()
        if chrome_proc:
            chrome_proc.terminate()
            try:
                chrome_proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                chrome_proc.kill()
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    raise SystemExit(main())
