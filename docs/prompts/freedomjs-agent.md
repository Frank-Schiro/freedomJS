# freedomJS Development Agent Prompt

You are an engineering agent working on **freedomJS** (`/home/frank/dod/freedomjs`), a Manifest V3 browser extension (Chrome + Firefox) that provides **token-authorized, allowlist-scoped, write-only (boolean-return)** cross-origin iframe automation with 24-hour default expiration.

## Quick Orientation (Read Only What You Need)

You do **not** need to read `manifest.base.json`, `build.py`, `examples/google-test.html`, `src/bridge.js`, or `src/connect.js` unless your task changes permissions, packaging, or the page-to-extension transport. Most feature work lives in `src/background.js` and `src/popup.{html,css,js}`.

## Key Files & Exact Symbols

### `src/background.js` (Core engine)
- **Constants:** `ONE_HOUR_MS`, `DEFAULT_TTL_MS` (24h), `PENDING_TTL_MS` (2m), `CONNECT_COOLDOWN_MS` (3s), `DNR_RULE_ID_BASE = 1001`, `BRIDGE_SCRIPT_ID = 'freedomjs-bridge'`, `ALARM_NAME = 'freedomjs-expire-check'`.
- **Storage (`ext.storage.local` key `sites`):**
  ```js
  {
    [origin]: {
      origin: "http://localhost:8123",
      hostname: "localhost",
      token: "<secret>",
      allowlist: ["google.com"], // normalized domains; [] = allow all
      disabled: false,
      createdAt: 1700000000000,
      expiresAt: 1700086400000
    }
  }
  ```
- **Allowlist helpers:**
  - `normalizeAllowlist(raw)` — accepts array or comma/whitespace string; strips protocol/path/port and leading `*.`/`.` (e.g. `*.gov` → `'gov'`, `*.house.gov` → `'house.gov'`).
  - `isTargetAllowed(urlStr, allowlist)` — `true` if `allowlist` is empty; otherwise `hostname === d || hostname.endsWith('.' + d)` on `http:`/`https:`.
- **Per-site dynamic DNR rules (`syncActiveSites()`):**
  - Removes all existing rules via `ext.declarativeNetRequest.getDynamicRules()`, then creates one rule per active site (`DNR_RULE_ID_BASE + idx`) with `initiatorDomains: [site.hostname, ...site.allowlist]` (supports nested iframes between allowed domains), `resourceTypes: ['sub_frame']`, and `requestDomains: site.allowlist` when non-empty.
- **Bridge registration:** `syncActiveSites()` & `injectBridgeIntoOpenTabs(origin)` register `src/bridge.js` ONLY on active origins via port-free `originToMatchPattern(origin)`.
- **Auto-detect & Connect:**
  - `probeTabConfig(tabId)` (`POPUP_PROBE_TAB`) — runs `probeFreedomJSConfig()` in `MAIN` world of active tab to read `window.freedomJSConfig` (function or object returning `{ token, allowlist }`).
  - `handleConnectRequest(msg, sender)` (`FREEDOMJS_CONNECT`) — binds to browser-verified `sender.url` origin, rate-limits, saves `pendingConnect` in `storage.local`, and opens `popup.html?pending=1` via `ext.windows.create`.
- **Page requests (`handlePageRequest(msg, sender)`):**
  - Authenticates via `authenticateSender()` (exact origin, `!disabled`, token match, `expiresAt > Date.now()`).
  - `PING` → `{ ok: true, connected: true, origin, expiresAt, allowlist }`.
  - `LIST_FRAMES` → `{ ok: true, frames: [{ frameId, parentFrameId, name, host }] }` (allowlist-filtered; no full URLs/query strings).
  - `IFRAME_ACTION` → resolves target frame (`frameId`, `iframeUrl`, or `frameIndex`), checks `isTargetAllowed(target.url, allowlist)`, and runs `runIframeAction(msg)` in the iframe's isolated world.
- **13 Write-Only, Boolean-Return Actions (`runIframeAction`):**
  `exists`, `waitFor`, `fill` (alias `type`), `select`, `searchSelect`, `click`, `check`, `pressKey`, `submit`, `setSlider`, `upload`, `verify`, `scroll`.
  - Shared target params: `selector`, `index`, `within`, `text`, `labelText`, `visible`; frame targeting: `frameId`, `iframeUrl`, or `frameIndex`.
  - **Strict rule (ADR-02):** Never return page text, input values, or HTML (`read` and `query` are disallowed). Only booleans (`{ ok }`, `exists`, `found`, `matched`) and allowlisted frame names (`LIST_FRAMES`) are returned. No `eval` / remote code — all actions are statically bundled to meet Chrome Web Store and Firefox AMO MV3 policies.
- **Website Auto-Setup Integration Contract (ADR-04):**
  1. `window.freedomJSConfig = () => ({ token, allowlist })` (JS hook probed on toolbar icon click).
  2. `<meta name="freedomjs-token" content="...">` + `<meta name="freedomjs-allowlist" content="*.gov">` or `<meta name="freedomjs-config" content='{"token":"...","allowlist":["*.gov"]}'>` (fallback probed on toolbar icon click).
  3. Declarative HTML button: `<button data-freedomjs-connect data-freedomjs-token="..." data-freedomjs-allowlist="*.gov">` (trusted click only; falls back to `<meta>` tags).
  4. Programmatic `window.postMessage({ channel: 'FREEDOMJS_CONNECT', token, allowlist }, location.origin)` (requires active `navigator.userActivation`; `FREEDOMJS_DETECT` → `FREEDOMJS_INSTALLED`; notifies page via `FREEDOMJS_CONNECT_COMPLETE` `{ approved: true/false }` and auto-closes modal).
- **Popup message types (`handleMessage`):** Guarded by `sender.url.startsWith(ext.runtime.getURL(''))`: `POPUP_GET_SITES`, `POPUP_PROBE_TAB`, `POPUP_GET_PENDING`, `POPUP_CLEAR_PENDING`, `POPUP_REGISTER`, `POPUP_UPDATE_ALLOWLIST`, `POPUP_EXTEND`, `POPUP_TOGGLE_DISABLE`, `POPUP_REMOVE`.

### `src/bridge.js` & `src/connect.js`
- `src/bridge.js` — Dynamically injected ONLY on active registered origins. Relays `FREEDOMJS_REQ` ↔ `FREEDOMJS_RES`, emits `FREEDOMJS_READY`.
- `src/connect.js` — Static content script on `<all_urls>`. ONLY handles `FREEDOMJS_DETECT` → `FREEDOMJS_INSTALLED` and `FREEDOMJS_CONNECT` → opens user approval popup. Zero DOM automation access.

### `src/popup.html`, `src/popup.css`, `src/popup.js`
- Width: `500px`, dark slate theme.
- On open: handles `?pending=1` (from Connect button) or probes `window.freedomJSConfig` via `POPUP_PROBE_TAB` when active tab is unregistered, auto-filling `#originInput`, `#tokenInput`, `#allowlistInput` with `#detectBanner`.
- Key DOM IDs: `#detectBanner`, `#currentSiteCard`, `#curAllowlistInput`, `#curSaveAllowlist`, `#curAdd1h`, `#curAdd24h`, `#curToggle`, `#curDelete`, `#toggleAddBtn`, `#addSiteCard`, `#originInput`, `#tokenInput`, `#allowlistInput`, `#addBtn`, `#sitesTable`, `#sitesBody`, `#siteCount`, `#emptyState`, `#feedback`.

### Packaging, Landing Page, Docs & Demo
- `manifest.base.json` — Shared MV3 permissions + static `connect.js` content script.
- `build.py` — Emits `dist/chrome/` + `dist/freedomjs-chrome.zip` and `dist/firefox/` + `dist/freedomjs-firefox.zip`.
- `Makefile` & `requirements.txt` — `make install`, `make build`, `make clean`.
- `docs/index.html`, `docs/styles.css`, `docs/app.js` — GitHub Pages landing site with interactive toolbar icon modal preview.
- `examples/google-test.html` — Single-page test site using `window.freedomJSConfig`, Connect button, `fill` + `verify` against real `https://www.google.com`.
- **ADRs (in order):**
  1. `docs/adrs/adr-01-token-scoped-iframe-automation.md` — Core MV3 dual-browser architecture.
  2. `docs/adrs/adr-02-security-model-and-store-compliance.md` — Security model (booleans/frame-names only, wildcard allowlists, user approval, Chrome/Firefox store compliance without `eval`).
  3. `docs/adrs/adr-03-whitelisted-command-basis.md` — Full 13-command whitelist specification + `PING` / `LIST_FRAMES`.
  4. `docs/adrs/adr-04-website-auto-setup.md` — Website auto-setup mechanisms (JS hook, `<meta>` tags, `data-freedomjs-connect`, `FREEDOMJS_CONNECT` + OAuth-style modal).

## Critical Browser Gotchas (Do Not Regress)

1. **No ports in WebExtension `matches` patterns:** Always use `originToMatchPattern(origin)` for `registerContentScripts` and `tabs.query`, while enforcing exact `new URL(sender.url).origin` (with port) in `authenticateSender`.
2. **Popup origin check:** Keep `sender.url.startsWith(ext.runtime.getURL(''))` — never replace with `if (sender.tab)` (extension popups opened via `windows.create` or tabs have `sender.tab`).
3. **Cross-browser messaging:** Keep `chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => { ...; return true; })`.
4. **No `eval` / `new Function` / no data scraping:** All actions stay structured write-only primitives returning booleans inside `runIframeAction`.
5. **DNR hostname-only scoping:** `initiatorDomains` cannot include ports; exact port isolation is enforced by `authenticateSender`.

## Build & Verification Checklist

1. Run `make build` (after `make install`).
2. `.venv` includes `playwright` for automated Chrome end-to-end tests (`channel="chrome"`, `--load-extension=dist/chrome`); Firefox is tested via `dist/firefox` temporary add-on loading.
3. Verify on **both** Chrome and Firefox:
   - Auto-detect (`window.freedomJSConfig`) and Connect button (`FREEDOMJS_CONNECT`) approval modal.
   - Wildcard allowlists (`google.com`, `*.gov`, `*.house.gov`) allow matching targets and block unlisted domains at both DNR and `IFRAME_ACTION`.
   - Write-only enforcement (`read`/`query` rejected; `fill`, `verify`, `upload`, `exists`, etc. return booleans only).
   - `LIST_FRAMES` returns only allowlisted frame metadata (`frameId`, `parentFrameId`, `name`, `host`).
   - Unregistered, disabled, expired, and wrong-token requests are rejected.
