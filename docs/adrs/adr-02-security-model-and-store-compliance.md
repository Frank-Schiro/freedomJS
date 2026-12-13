# ADR-02: Security Model, Write-Only Boundary & Browser Store Compliance

- **Status:** Accepted
- **Date:** 2026-12-13
- **Extends:** ADR-01 (`docs/adrs/adr-01-token-scoped-iframe-automation.md`)
- **Followed by:** ADR-03 (`docs/adrs/adr-03-whitelisted-command-basis.md`)
- **Project:** freedomJS v1.1.0

## Context

An extension that strips `X-Frame-Options` / `Content-Security-Policy` headers and runs DOM automation inside cross-origin iframes sits on a sensitive security boundary. Two distinct problems must be solved simultaneously:

1. **Protecting the user from abuse and data scraping:** If a registered website can run arbitrary JavaScript or read DOM content back from any framed site, a compromised or overly broad website could silently embed a user's email, bank, or internal tools in a hidden iframe and exfiltrate private data.
2. **Meeting Chrome Web Store and Firefox Add-ons (AMO) review policies:** Under Manifest V3, both Google and Mozilla strictly forbid **Remotely Hosted Code (RHC)** — extensions cannot download or receive arbitrary JavaScript strings from a website at runtime and execute them via `eval`, `new Function`, or dynamic `<script>` injection.

## Decision

Adopt a layered, **write-only, allowlist-scoped security model** built around five enforced boundaries:

### 1. Browser-Verified Origin + Secret Token + 24h Expiration
Every request from a website (`FREEDOMJS_REQ`) is authenticated in `background.js` against:
- `new URL(sender.url).origin` (enforced by the browser; cannot be spoofed by another website),
- exact `token` match against the user-registered secret for that origin,
- `!entry.disabled`, and
- `entry.expiresAt > Date.now()` (24-hour default TTL, swept every 5 minutes by `chrome.alarms`, with 1-click `+1h`, `+24h`, `Disable`, and `Delete` controls in the popup).

### 2. Explicit User Approval on Every Setup Path
A website can never silently register itself. Both setup flows — **toolbar icon auto-detect** (`window.freedomJSConfig()`) and the **website Connect button** (`FREEDOMJS_CONNECT` via `src/connect.js`) — only pre-fill an extension-controlled approval UI (`popup.html`) showing the browser-verified origin and requested target domains. Nothing activates until the user explicitly clicks **Approve & Add Website (24h)**.

### 3. Per-Site Wildcard Target Domain Allowlist
Each registered site can be restricted to specific target domains (including wildcards like `*.gov`, `*.house.gov`, or `google.com`; blank = all domains for backwards compatibility).
- **Framing layer (`declarativeNetRequest`):** Each active site gets its own dynamic rule scoped by `initiatorDomains` (the registered site + its allowed targets for nested iframes) and `requestDomains` (the allowlist). Unlisted domains never have `X-Frame-Options` or `CSP` stripped.
- **Execution layer (`handlePageRequest`):** Before any iframe action runs, `isTargetAllowed(target.url, entry.allowlist)` verifies the target frame's hostname matches the allowlist.

### 4. Write-Only Return Contract (Booleans, Match Counts & Allowlisted Frame Names Only)
To prevent scraping and data exfiltration, freedomJS enforces a strict return-value boundary:
- All DOM-reading commands (`read`, text-returning `query`) are **forbidden**.
- Every `IFRAME_ACTION` returns **only booleans, match counts, or static CAPTCHA provider enums** (`{ ok: boolean }`, plus `exists`/`found`/`matched`/`detected`/`solved`/`completed` booleans, `count: number` on `exists` for ambiguity checks and `index` pagination, and static provider enums on CAPTCHA actions) — never page text, HTML, attributes, cookies, CAPTCHA tokens, or input values. Note that `exists().count` introduces zero new information capability beyond existing `exists` + `index` probing; it simply eliminates unnecessary round-trips.
- The single metadata exception is `LIST_FRAMES`, which returns `{ frameId, parentFrameId, name, host }` strictly for subframes matching the site's allowlist (omitting full URLs, paths, and query strings) so multi-frame workflows can target nested iframes by name or ID.

### 5. Bundled Command Whitelist (Why This Meets Chrome & Firefox Store Guidelines)
Instead of evaluating JavaScript strings sent by a website, **all executable code is static and bundled inside the reviewed extension package** (`runIframeAction` in `src/background.js`, defined in detail in ADR-03). Websites can only send structured JSON parameters naming one of the whitelisted commands.

This directly satisfies both store policies:
- **Chrome Web Store MV3 Policy:** Complies with the ban on Remotely Hosted Code without requiring users to enable Developer Mode / "Allow User Scripts" (which `chrome.userScripts` requires). Every line of code that can ever touch a DOM is auditable in the submitted `.zip`.
- **Firefox Add-ons (AMO) Policy:** Complies with Mozilla's prohibition on dynamic code execution (`eval`, `new Function`, remote script loading), enabling automated signing and human code review without rejections.
- **Enforces the write-only guarantee for real:** If arbitrary JS strings were executed, returning only a boolean would be bypassable via `fetch()` exfiltration. Because only static, whitelisted DOM operations run in the isolated world, a website genuinely cannot exfiltrate page data.

## Consequences

### Pros
- **Genuine anti-scraping / write-only protection:** Registered sites can automate forms on approved domains without being able to read back sensitive page content.
- **Minimal blast radius:** Wildcard allowlists (e.g. `*.gov`, `*.house.gov`) ensure a site built for one domain family cannot frame or touch unrelated sites like email or banking.
- **Zero-friction store compliance:** Passes Chrome Web Store and Firefox AMO MV3 rules with no `eval`, no remote code, and no hidden browser toggles for end users.
- **Transparent user consent:** Users see the exact requesting domain and target allowlist before approving, and can revoke or pause access in one click.

### Cons & Residual Risks
- **Write actions on allowed domains still require trust:** While a registered site cannot read data back, it *can* fill and submit forms on domains in its approved allowlist until disabled or expired. Users should still only approve websites they trust and keep allowlists as narrow as possible.
- **No arbitrary one-off JS execution:** If a website needs a brand-new DOM primitive not covered by the bundled whitelist (ADR-03), the extension itself must be updated and re-packaged.
- **Full CSP header removal on allowed subframes:** Dynamic DNR rules currently strip the entire `Content-Security-Policy` header on allowed subframes rather than only `frame-ancestors`, slightly lowering CSP defenses inside those framed pages while active.
- **Lightweight `<all_urls>` connect listener:** `src/connect.js` runs on all pages solely to respond to `FREEDOMJS_DETECT` and forward `FREEDOMJS_CONNECT` to the approval popup (mitigated by zero DOM access, rate-limiting, and mandatory user approval).
