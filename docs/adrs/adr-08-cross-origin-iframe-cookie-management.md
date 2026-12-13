# ADR-08: Allowlist-Scoped Cross-Origin Iframe Cookie Management (`SameSite=None`)

- **Status:** Accepted
- **Date:** 2026-12-13
- **Depends on:** ADR-01 (`docs/adrs/adr-01-token-scoped-iframe-automation.md`), ADR-02 (`docs/adrs/adr-02-security-model-and-store-compliance.md`)
- **Project:** freedomJS v1.2.0

## Context

Stripping `X-Frame-Options` and `Content-Security-Policy` via `declarativeNetRequest` allows a registered website to embed a target site inside an `<iframe>`, but **multi-page forms and authenticated workflows inside cross-origin iframes still break when the target site sets `SameSite=Strict` or `SameSite=Lax` session cookies**.

Concrete real-world example discovered on U.S. House Drupal EVO contact forms (`pelosi.house.gov`, ADR-07):
1. Submitting Stage 1 (`/address_authentication?form=/contact`) inside a cross-origin `<iframe>` returns:
   `Set-Cookie: evo_address_auth=...; path=/; secure; httponly; samesite=strict`
2. `GET /contact/email-me?zip5=...` still returns `200` without the cookie, so contact Page 1 renders normally.
3. When the user solves hCaptcha and clicks **Next Page**, the browser sends a cross-origin iframe `POST` **without** `evo_address_auth` — and Chrome even discards `Set-Cookie: ...; SameSite=Strict` from cross-origin `sub_frame` responses *before* it reaches the cookie jar (so `cookies.onChanged` alone never fires in Chrome!).
4. Drupal receives the `POST` without `evo_address_auth` and responds `302 -> /address_authentication`, bouncing the user right back to Stage 1.

We evaluated MV3-compatible options across Chrome and Firefox:
- **`declarativeNetRequest` `modifyHeaders`:** Cannot regex-replace a substring inside `Set-Cookie` (only `set` / `append` / `remove`).
- **Blocking `webRequest.onHeadersReceived`:** Supported in Firefox MV3, but **removed** in Chrome MV3 (`webRequestBlocking` is enterprise-only).
- **`cookies.onChanged` alone:** Misses `Set-Cookie: ...; SameSite=Strict` headers that Chrome silently drops before writing to the cookie jar.
- **Observational (non-blocking) `webRequest.onHeadersReceived` + `cookies.set`:** Fully supported in **both Chrome MV3 and Firefox MV3** (zero `webRequestBlocking`), catches dropped `Set-Cookie` headers in Chrome, and pairs cleanly with `cookies.onChanged` as a secondary fallback.

## Decision

Implement **strictly allowlist-scoped, HTTPS-only cookie `SameSite` relaxation** in `src/background.js` using a dual-path MV3 strategy across Firefox and Chrome, scoped to `{ urls: ['https://*/*'], types: ['sub_frame', 'xmlhttprequest'] }` (requiring `details.frameId > 0` for `xmlhttprequest` so top-level first-party requests are untouched):

### 1. Firefox MV3 Primary Path — Blocking `webRequest.onHeadersReceived` (`rewriteAllowlistedIframeCookieHeaders`)
- `build.py` adds `webRequestBlocking` **only** to the Firefox manifest (`dist/firefox/manifest.json`), leaving Chrome's MV3 manifest untouched for Chrome Web Store compliance.
- Synchronously rewrites allowlisted HTTPS `Set-Cookie` response headers in-flight (stripping existing `SameSite`/`Secure` and appending `Secure; SameSite=None`) while splitting Firefox's `\n`-concatenated multi-`Set-Cookie` header values cleanly.
- Eliminates non-blocking `302` redirect races and lets Firefox natively handle `cookieStoreId` (private/container tabs) and Total Cookie Protection (dFPI) partitioning.

### 2. Chrome MV3 Primary Path (and Fallback) — Observational `webRequest.onHeadersReceived` (`persistAllowlistedIframeCookies`)
- Listens with `['responseHeaders', 'extraHeaders']` (falling back to `['responseHeaders']`).
- Immediately returns unless `activeAllowlistCache` (hydrated via lightweight `ensureAllowlistCache()`) is non-empty AND both `details.url` and the cookie's target domain match an **active, non-disabled, non-expired site's explicit allowlist** (`isTargetAllowed`).
- Splits `\n`-concatenated `Set-Cookie` values, parses each non-expired cookie via `parseSetCookieHeader()`, and calls `ext.cookies.set(...)` with `secure: true, sameSite: 'no_restriction'` (preserving `storeId`) — writing to **both** the unpartitioned jar and, when a top-level site is resolved (preferring synchronous `details.frameAncestors` before `tabs.get`), the partitioned jar (`partitionKey: { topLevelSite, hasCrossSiteAncestor: true }` for Chrome 130+ CHIPS with fallback to `{ topLevelSite }`).

### 3. Secondary Fallback — `ext.cookies.onChanged`
- Watches explicit (`cause === 'explicit'`), non-removed cookies whose `sameSite !== 'no_restriction'` (or `!secure`) on active allowlisted domains, upgrading them in place while preserving `httpOnly`, `expirationDate`, `storeId`, and `partitionKey`.

### 4. Canonical Local Verification Harness
- `examples/cookie-test-server.py` + `examples/cookie-wizard-test.html` reproduce the exact `pelosi.house.gov` Drupal EVO multi-cookie `302` redirect (`SSESSdrupal SameSite=Lax` + `evo_address_auth SameSite=Strict`) + Page 1 → Page 2 cookie gate + AJAX `fetch()` XHR cookie check across `http://localhost:8124` → `https://127.0.0.1:8443` with zero CAPTCHA.

### 5. Strict Security & Store-Compliance Boundaries (ADR-02)
- **Zero data leakage:** Cookie names and values are NEVER returned to any web page, logged, or stored in `storage.local`. The write-only / boolean-return contract of ADR-02 remains 100% intact.
- **Strict allowlist scoping:** Unlisted domains (banking, email, social media, etc.) are never touched. Sites with an empty allowlist (`[]`) do not add any domains to `activeAllowlistCache`.
- **HTTPS-only:** Plain `http:` cookies are never upgraded (`SameSite=None` requires `Secure`).
- **Chrome Web Store & Firefox AMO compliant:** Chrome uses only standard non-blocking `webRequest` + `cookies`; Firefox adds `webRequestBlocking` (supported in Firefox MV3 / AMO).

## Consequences

### Pros
- **Multi-page cross-origin iframe forms work reliably in both Chrome and Firefox:** Solves Drupal EVO `evo_address_auth` (`SameSite=Strict`) bounces as well as `SameSite=Lax` CSRF/session cookies on allowlisted forms.
- **Minimal blast radius:** Only active, explicitly allowlisted HTTPS domains are affected, and relaxation stops automatically when a site is disabled, deleted, or expires after 24h.

### Cons & Residual Risks
- **Two additional MV3 permissions (`cookies`, `webRequest`):** Must be justified clearly in Chrome Web Store / Firefox AMO permission disclosures (scoped strictly to cross-origin iframe session continuity on user-approved allowlisted domains).
- **Reduced CSRF `SameSite` defense on allowlisted domains while active:** Upgrading `SameSite=Strict`/`Lax` → `SameSite=None` on an allowlisted domain relaxes `SameSite` protection for that cookie until it expires (mitigated by keeping allowlists narrow and honoring 24h expiration).
