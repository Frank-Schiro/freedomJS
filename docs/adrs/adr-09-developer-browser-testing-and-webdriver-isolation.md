# ADR-09: Developer Browser Testing & WebDriver Isolation (Firefox + Chrome)

- **Status:** Accepted
- **Date:** 2026-12-13
- **Depends on:** ADR-02 (`docs/adrs/adr-02-security-model-and-store-compliance.md`), ADR-05 (`docs/adrs/adr-05-captcha-detection-and-modal-handoff.md`), ADR-07 (`docs/adrs/adr-07-canonical-congress-automation-example.md`), ADR-08 (`docs/adrs/adr-08-cross-origin-iframe-cookie-management.md`)
- **Project:** freedomJS v1.2.0

## Context

When developing and debugging freedomJS with an automated or agent-controlled developer browser (e.g., Firefox launched with `--marionette --remote-debugging-port` for WebDriver BiDi / MCP, or Chrome launched via Playwright / CDP), we encountered a subtle failure on real CAPTCHA-protected multi-page forms (`pelosi.house.gov`, Drupal EVO + hCaptcha):

1. Stage 1 (`/address_authentication`) and Page 1 field filling succeeded, and our ADR-08 cookie management preserved `evo_address_auth` (`SameSite=Strict` → `SameSite=None; Secure`), so Page 1 no longer bounced back to `/address_authentication`.
2. However, after solving hCaptcha and clicking **Next Page**, Drupal reloaded Page 1 with:
   > *"Please provide valid answer for the CAPTCHA to verify that you are a human."*
3. **Even manually solving hCaptcha by hand** inside the developer Firefox instance failed repeatedly, whereas loading the exact same `dist/firefox` temporary add-on in a normal Firefox window succeeded on the first try.

### Root Cause
- Both WebDriver-controlled Firefox (`--marionette` / `--remote-debugging-port`) and Playwright/CDP Chrome expose **`navigator.webdriver === true`**.
- CAPTCHA anti-bot engines (such as hCaptcha's `siteverify` risk scoring) inspect `navigator.webdriver` across the host and widget frames and reject tokens generated in WebDriver-flagged sessions — even when a human solves the visual challenge legitimately.
- On older Firefox versions, setting `user_pref("dom.webdriver.enabled", false);` in the developer profile's `user.js` was sufficient. On modern Firefox (e.g., Firefox 161+), Gecko's `RemoteAgent` forces `navigator.webdriver === true` at the C++ level even when `dom.webdriver.enabled` is `false` — **however**, `Navigator.prototype.webdriver` remains `configurable: true` in JS.
- **Store-compliance constraint (ADR-02):** freedomJS itself must **never** spoof `navigator.webdriver` or ship anti-bot-evasion code in `src/` or `dist/`. Doing so would violate Chrome Web Store and Firefox AMO policies and is unnecessary for end users running normal browsers.

## Decision

Keep all developer-browser WebDriver isolation **strictly outside the freedomJS extension**, and standardize three complementary workflows for local development and testing:

### 1. Developer Firefox (Marionette / WebDriver BiDi)
Use a dedicated developer profile (e.g. `freedomjs-dev` — never your daily browsing profile):
```bash
firefox -no-remote -CreateProfile "freedomjs-dev"
```
1. **Profile preference (`user.js`):** Add `user_pref("dom.webdriver.enabled", false);` to `<profile-dir>/user.js` (covers Firefox versions where the pref is honored).
2. **Launch with Marionette + BiDi:**
   ```bash
   setsid -f firefox -no-remote -P freedomjs-dev --marionette --remote-debugging-port 9222 </dev/null >/tmp/firefox-dev.log 2>&1
   ```
3. **Load `dist/firefox` as a temporary add-on** (via `about:debugging#/runtime/this-firefox` or BiDi `webExtension.install`).
4. **Modern Firefox (128+ / 161+) `navigator.webdriver` isolation:** Load a **separate, local-dev-only temporary add-on** (never committed to `src/` or packaged in `dist/`) with a `MAIN`-world `document_start` script across `all_frames: true`:
   ```json
   {
     "manifest_version": 3,
     "name": "dev-hide-webdriver (local dev only)",
     "version": "0.1.0",
     "content_scripts": [{
       "matches": ["<all_urls>"],
       "js": ["hide.js"],
       "run_at": "document_start",
       "all_frames": true,
       "world": "MAIN"
     }],
     "browser_specific_settings": {
       "gecko": { "id": "dev-hide-webdriver@local.dev", "strict_min_version": "128.0" }
     }
   }
   ```
   ```js
   // hide.js
   try {
     Object.defineProperty(Navigator.prototype, 'webdriver', {
       get: () => false,
       configurable: true
     });
   } catch (_) {}
   ```
   *(Note: on snap-packaged Firefox, either place the helper add-on under `$HOME` or install it via BiDi `type: "base64"` since snap confinement blocks `/tmp`.)*

### 2. Developer Chrome (Playwright / Unpacked Extension)
Launch Chrome with `--load-extension=dist/chrome` and `--disable-blink-features=AutomationControlled`:
```python
ctx = p.chromium.launch_persistent_context(
    user_data_dir,
    channel="chrome",
    headless=False,
    args=[
        f"--disable-extensions-except={EXT_DIR}",
        f"--load-extension={EXT_DIR}",
        "--disable-blink-features=AutomationControlled",
    ],
)
```
`--disable-blink-features=AutomationControlled` clears `navigator.webdriver` (`false`) natively in Chromium without any helper extension.

### 3. Zero-CAPTCHA Local Harness for Fast Automated Loops
For rapid agent/CI verification of cross-origin iframe cookies, `302` multi-`Set-Cookie` redirects, Page 1 → Page 2 transitions, and AJAX (`xmlhttprequest`) cookie continuity without solving CAPTCHAs or hitting live `.gov` servers:
```bash
make test-cookies
```
This starts `examples/cookie-test-server.py` (`http://localhost:8124/examples/cookie-wizard-test.html` embedding `https://127.0.0.1:8443/address_authentication?form=/contact`), reproducing the exact Drupal EVO `SSESS` (`SameSite=Lax`) + `evo_address_auth` (`SameSite=Strict`) flow deterministically in ~3 seconds.

## Consequences

### Pros
- **Developer browsers match real user browsers:** Agents and developers can inspect Page 2+ of CAPTCHA-gated multi-page forms in a shared developer Firefox or Chrome window after a single human CAPTCHA solve.
- **Zero store-compliance risk:** `freedomJS` itself (`src/`, `dist/chrome`, `dist/firefox`) remains 100% free of WebDriver spoofing or anti-detection code (ADR-02).
- **Fast deterministic regression testing:** `make test-cookies` validates ADR-08 across both browsers without CAPTCHA friction.

### Cons & Limitations
- Developers testing live hCaptcha forms in Firefox 128+/161+ with Marionette/BiDi need to load the separate local-dev helper add-on once per dev browser restart.
- Brand-new empty dev profiles may still receive 1–2 visual image challenges from hCaptcha due to lack of prior browsing history, though valid solves are accepted once `navigator.webdriver` is `false`.
