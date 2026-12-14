# freedomJS — Store Submission Copy & Checklist (v1.2.0)

## URLs (after enabling GitHub Pages on `main` → `/docs`)
- **Homepage URL:** `https://frank-schiro.github.io/freedomJS/`
- **Privacy Policy URL:** `https://frank-schiro.github.io/freedomJS/privacy.html`
- **Support / Source URL:** `https://github.com/Frank-Schiro/freedomJS`

## Build Artifacts
- **Chrome Web Store upload:** `dist/freedomjs-chrome.zip`
- **Firefox Add-ons (AMO) upload:** `dist/freedomjs-firefox.zip`
  - Gecko ID: `freedomjs@freedomjs.ext`
  - `strict_min_version`: `113.0`
  - `data_collection_permissions`: `{ "required": ["none"] }`

## Visual Assets (`store-assets/`)
- **Extension Icon (128×128):** `src/icons/icon128.png`
- **Screenshots (1280×800):**
  - `store-assets/screenshot-1-hero.png`
  - `store-assets/screenshot-2-modal.png`
  - `store-assets/screenshot-3-security.png`
- **Chrome Small Promo Tile (440×280):** `store-assets/chrome-promo-440x280.png`

---

## Store Listing Copy

### Short Description (<= 132 chars)
> Token-authorized, allowlist-scoped, write-only iframe automation with 24-hour expiration. Automate webforms using plain Vanilla JS.

### Detailed Description
> **freedomJS** lets you explicitly authorize trusted web apps to embed and automate cross-origin webforms inside an `<iframe>` using plain Vanilla JS (`window.postMessage`) — without global header strippers, userscript managers, or remote code execution.
>
> **Safety-First Architecture**
> - **Write-Only Return Contract (Booleans Only):** Every DOM action returns booleans only (`ok`, `exists`, `found`, `matched`) — never page text, HTML, cookies, or input values.
> - **Per-Site Wildcard Target Allowlists:** Restrict each registered website to specific target domains (e.g. `*.gov`, `*.house.gov`, `google.com`). Enforced at both the `declarativeNetRequest` framing layer and the script execution layer.
> - **16 Bundled Whitelisted Commands (Zero `eval`):** All automation primitives (`exists`, `waitFor`, `fill`, `select`, `searchSelect`, `click`, `check`, `pressKey`, `submit`, `setSlider`, `upload`, `verify`, `scroll`, `detectCaptcha`, `solveCaptcha`, `manualStep`) are static, auditable code bundled directly inside the extension.
> - **Explicit User Consent & 24-Hour Expiration:** Nothing activates until you click **Approve & Add Website (24h)**. Manage any site in one click (`+1h`, `+24h`, `Disable`, `Delete`).
> - **1-Click Developer Auto-Setup:** Supports `data-freedomjs-connect` buttons, `<meta>` tags, `window.freedomJSConfig`, and programmatic `FREEDOMJS_CONNECT` with mandatory user gesture and Approve/Decline modal.
> - **Zero Data Collection:** 100% local in your browser with no telemetry, analytics, or external network requests.

### Category
- **Chrome Web Store:** Developer Tools
- **Firefox AMO:** Web Development

---

## Chrome Web Store — Privacy Tab Answers

### Single Purpose Statement
> Allows users to explicitly authorize trusted websites to embed and perform write-only, allowlist-scoped form automation on cross-origin iframes with automatic 24-hour expiration.

### Permission Justifications
- **`storage`:** Persist user-approved website origins, secret pairing tokens, target domain allowlists, and 24-hour expiration timestamps locally in `storage.local`.
- **`declarativeNetRequest`:** Dynamically strip `X-Frame-Options` and `Content-Security-Policy` headers on `sub_frame` responses strictly for active, user-approved initiator origins and their allowed target domains (`requestDomains`). Rules are automatically removed on disable, delete, or expiration.
- **`webRequest` & `cookies`:** Observe `Set-Cookie` headers on `https://` `sub_frame` and iframe `xmlhttprequest` responses strictly for active, explicitly allowlisted domains and persist them with `SameSite=None; Secure` (plus `cookies.onChanged` fallback) so multi-page cross-origin iframe forms preserve session cookies. Cookie names and values are never logged, stored, or returned to any website.
- **`scripting`:** Dynamically register the message relay (`bridge.js`) only on active approved origins, probe active-tab `<meta>` / `window.freedomJSConfig` when the user clicks the toolbar icon, and execute the 16 static bundled DOM actions in allowlisted subframes' isolated world.
- **`webNavigation`:** Enumerate subframes in the active tab (`getAllFrames`) so allowlisted frames can be resolved and targeted accurately (including nested iframes).
- **`alarms`:** Run a 5-minute periodic sweep to expire sites past their 24h TTL and clean up DNR rules and bridge scripts automatically.
- **`tabs`:** Detect the active tab's origin in the toolbar popup and deliver `FREEDOMJS_CONNECT_COMPLETE` back to the requesting tab after user approval or decline.
- **`<all_urls>` host permission:** Users can authorize any self-hosted or third-party website origin and specify arbitrary target domain allowlists. The lightweight `connect.js` content script performs zero DOM scraping and only listens for explicit user-gesture connect clicks to open the extension-owned Approve/Decline modal.

### Remote Code
- **Are you using remote code?** **No, I am not using Remote code.**
  *(All 16 DOM automation commands are static, bundled functions inside `background.js`; no `eval()`, `new Function()`, or remote scripts are ever loaded or executed.)*

### Data Usage Certification
- Collects **no user data**.
- Certify all three compliance checkboxes (no sale, no unrelated use, no creditworthiness/lending use).

---

## Firefox Add-ons (AMO) — Reviewer Notes

> **Reviewer Notes for freedomJS v1.2.0:**
> 1. **No minification / no bundler:** All files in `src/` are plain, readable ES2022 JavaScript with zero external dependencies.
> 2. **No dynamic code execution:** All 16 iframe automation actions are static, whitelisted functions bundled in `background.js` (`runIframeAction`). There is no `eval`, `new Function`, or remote code loading.
> 3. **Write-only anti-scraping boundary:** All `IFRAME_ACTION` commands return booleans/enums only (`{ ok, exists/found/matched/solved/completed }`) and never return DOM text, HTML, cookies, CAPTCHA tokens, or input values. `LIST_FRAMES` returns only `{ frameId, parentFrameId, name, host }` for frames matching the site's allowlist.
> 4. **Scoped framing, cookies & execution:** Per-site `declarativeNetRequest` rules scope header removal to active approved origins + their configured `requestDomains` allowlist, `isTargetAllowed` re-checks the target frame hostname before every action, and Firefox-only `webRequestBlocking` synchronously rewrites `SameSite=Strict`/`Lax` → `SameSite=None; Secure` strictly on active allowlisted HTTPS iframe `Set-Cookie` headers so multi-page forms retain session cookies under Total Cookie Protection.
> 5. **Explicit user consent:** `connect.js` requires a real user gesture (`isTrusted` / `userActivation`), is rate-limited, and only opens the extension-owned Approve/Decline window (`popup.html?pending=1`). Nothing activates without the user clicking **Approve & Add Website (24h)**.
