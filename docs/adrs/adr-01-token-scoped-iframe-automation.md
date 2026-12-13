# ADR-01: Token-Scoped MV3 Extension for Cross-Origin Iframe Automation

- **Status:** Accepted
- **Date:** 2026-12-13
- **Project:** freedomJS

## Context

Web browsers enforce two security mechanisms that prevent a web application from embedding and automating arbitrary third-party websites inside an `<iframe>`:

1. **Framing restrictions:** Sites such as `google.com` return `X-Frame-Options: SAMEORIGIN` and/or `Content-Security-Policy: frame-ancestors ...`, preventing them from rendering inside an `<iframe>`.
2. **Same-Origin Policy (SOP):** Parent page JavaScript cannot access `iframe.contentDocument` or execute DOM actions inside a cross-origin iframe.

Users who want their own web frontend to embed and automate third-party sites inside an iframe previously needed two separate extensions (e.g. an `X-Frame-Options` stripper + Violentmonkey with a custom userscript), which weakens framing protections globally across the browser and requires manual script setup.

## Decision

Build **freedomJS**, a single Manifest V3 browser extension targeting both **Chrome** and **Firefox** from one shared `src/` codebase (`build.py` emits browser-specific manifests and store zips), with the following architecture:

1. **Per-Origin Token Authorization with 24h Default Expiration:**
   - Sites are registered in `storage.local` keyed by exact `origin` (`{ origin, hostname, token, disabled, createdAt, expiresAt }`).
   - Default TTL is **24 hours** (`24 * 60 * 60 * 1000` ms).
   - Popup UI auto-detects the active tab's origin (auto-filling the add form if unregistered, or surfacing quick controls if registered) and renders a table of all configured sites with **+1h**, **+24h**, **Disable/Enable**, and **Delete** controls.
2. **Scoped Header Stripping (`declarativeNetRequest`):**
   - A single dynamic rule (`id: 1001`) strips `x-frame-options`, `content-security-policy`, and `content-security-policy-report-only` on `sub_frame` responses **only** when `initiatorDomains` matches an active, non-disabled, non-expired registered hostname.
3. **Scoped Page Bridge (`bridge.js`):**
   - Registered dynamically via `scripting.registerContentScripts` only on active registered hostnames (using port-free match patterns per the WebExtension spec, with exact origin+port verification enforced in `background.js`).
   - Relays `window.postMessage` (`FREEDOMJS_REQ` / `FREEDOMJS_RES`) between the frontend and `background.js`.
4. **Isolated-World Iframe Automation (`scripting.executeScript`):**
   - `background.js` verifies `sender.url` origin, token equality, `!disabled`, and `expiresAt > Date.now()`, resolves the target iframe via `webNavigation.getAllFrames`, and executes structured DOM primitives (`type`, `click`, `pressKey`, `submit`, `read`, `query`) in the iframe's isolated world without `eval`.
5. **Dual-Browser Packaging (`Makefile` + `build.py`):**
   - Chrome package uses `background.service_worker`.
   - Firefox package uses `background.scripts` + `browser_specific_settings.gecko`.

## Alternatives Considered

- **Pure website JS / DevTools console injection:** Impossible; browsers forbid web pages from opening DevTools or bypassing SOP.
- **Two third-party extensions (Ignore X-Frame-Options + Violentmonkey):** Works, but strips framing headers globally across all sites, requires manual userscript installation, and lacks built-in expiration/revocation UX.
- **Arbitrary JS `eval` / `userScripts`:** Blocked by target-site CSP in `MAIN` world, blocked by MV3 CSP in `ISOLATED` world, and complicates Chrome Web Store / Firefox AMO review. Structured DOM primitives bypass target CSP cleanly and pass store policies.

## Consequences

### Positive
- Single lightweight extension with zero runtime dependencies, working identically on Chrome and Firefox.
- Unregistered websites, wrong tokens, disabled entries, and expired tokens are completely blocked; rules and bridge scripts are automatically cleaned up.
- Fast UX: clicking the toolbar icon auto-fills the current domain or surfaces one-click `+1h` / `+24h` / `Disable` / `Delete` controls.

### Negative / Trade-offs
- Requires `<all_urls>` host permission so users can automate arbitrary target iframes.
- Any active registered website is trusted to embed and automate any target URL in its tab until disabled or expired (mitigatable in a future ADR via per-site target domain allowlists).
- Strips full `Content-Security-Policy` on subframes for active initiator domains rather than only `frame-ancestors`.
