# ADR-05: CAPTCHA Detection & Headless-Safe Modal Handoff

- **Status:** Accepted
- **Date:** 2026-12-13
- **Depends on:** ADR-02 (`docs/adrs/adr-02-security-model-and-store-compliance.md`), ADR-03 (`docs/adrs/adr-03-whitelisted-command-basis.md`)
- **Project:** freedomJS v1.2.0

## Context

Real-world webforms frequently gate submission or multi-step wizard navigation behind CAPTCHAs (hCaptcha, reCAPTCHA, Cloudflare Turnstile, or bespoke widgets). In freedomJS workflows, two additional constraints apply:

1. **Headless / hidden iframe execution:** Many host websites run form automation inside a hidden (`display: none` or `0x0`) or minimized `<iframe>` so users aren't distracted by raw third-party pages. When a CAPTCHA appears, the user still needs to see and solve *only* the CAPTCHA — without seeing confusing surrounding website chrome — and automation must automatically resume once solved.
2. **State preservation & MV3 store compliance:** Moving an `<iframe>` into a separate extension popup window (`ext.windows.create`) reloads the iframe and wipes all filled form fields and CSRF/session tokens, while screenshot/click forwarding via `chrome.debugger` / CDP triggers scary browser warning banners and is incompatible with Firefox AMO. Under ADR-02, detection and verification must also remain 100% static (no `eval`, no arbitrary JS strings) and strictly boolean/enum-returning (never returning CAPTCHA response tokens or DOM text).

## Decision

Add two explicit, website-driven whitelisted `IFRAME_ACTION` primitives — **`detectCaptcha`** and **`solveCaptcha`** — backed by static bundled detectors and an extension-owned **CAPTCHA-Only Spotlight Modal** that promotes the live `<iframe>` in place without reparenting.

### 1. Static Bundled CAPTCHA Detectors (`detectCaptchaInFrame`)

Bundled statically in `src/background.js` (ported from `website-workflows/scriptus/captcha_watcher.py`):

- **Built-in providers:**
  - `hcaptcha`: `iframe[src*="hcaptcha.com"], iframe[title*="hCaptcha" i]` — solved when any `[name="h-captcha-response"]` has a non-empty trimmed `.value`.
  - `recaptcha`: `iframe[src*="recaptcha" i]` (excluding `hcaptcha.com`, `size=invisible`, and `badge` titles) — solved when `textarea[name="g-recaptcha-response"]` has a non-empty trimmed `.value`.
  - `turnstile`: `iframe[src*="challenges.cloudflare.com"]` — solved when `input[name="cf-turnstile-response"]` has a non-empty trimmed `.value`.
  - `custom`: optional caller-supplied CSS selector (`captchaSelector` / `selector`), solved when the element disappears or the user clicks **Continue**.
- **Visibility & hidden-iframe handling:**
  - When the iframe is visible (`innerWidth > 0 && innerHeight > 0`), requires `rect.width >= 50 && rect.height >= 50 && rect.bottom > 0 && rect.right > 0` plus `checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })` (with `getComputedStyle` fallback) to ignore off-screen `top: -9999px` challenge frames and `0x0` placeholders.
  - When the host page hid the iframe (`display: none` or `0x0`), filters out `#frame=challenge`, `size=invisible`, and `badge` iframes while still detecting active checkbox widgets headlessly.
- **ADR-02 return contract:** Returns only `{ ok: true, detected: boolean, solved: boolean, provider: 'hcaptcha' | 'recaptcha' | 'turnstile' | 'custom' | null }` — never returns token strings or DOM content.

### 2. Extension-Owned CAPTCHA-Only Spotlight Modal (`solveCaptcha`)

When `solveCaptcha` finds an unsolved CAPTCHA:

1. **Focus tab & window:** Brings the browser tab and window to focus (`tabs.update` + `windows.update`).
2. **In-place live `<iframe>` promotion (`showCaptchaModalInHost` in `frameId: 0`):**
   - Resolves the top-level subframe hosted in `frameId: 0` (climbing `parentFrameId` for nested iframes).
   - Temporarily unhides any `display: none`, hidden, or transform-containing ancestors (saving exact original `style` attributes) and styles the live `<iframe>` as a centered `480×640px` modal card (`position: fixed`, `z-index: 2147483646`) — **never reparenting the DOM node**, so 100% of filled inputs, cookies, and CSRF tokens stay intact.
   - Mounts a closed Shadow DOM overlay (`#__freedomjs_captcha_overlay__`) with a blurred dark backdrop and a compact aligned header bar showing the `freedomJS` badge, CAPTCHA provider, target hostname, **Continue** button, and **Cancel** button. User button state lives in the extension's isolated world so the host page cannot tamper with it.
3. **CAPTCHA-only isolation inside the iframe (`isolateCaptchaInFrame`):**
   - Neutralizes ancestor stacking contexts/transforms on the widget's parent chain (saving exact original `style` attributes), locks iframe scroll, injects a full-viewport neutral backdrop (`#__freedomjs_captcha_veil__` at `z-index: 1999999990`), and centers *only* the detected CAPTCHA widget at `z-index: 1999999995`.
   - Because hCaptcha (`z-index: 2147483647`) and reCAPTCHA (`z-index: 2000000000`) mount their image-grid challenge popups above `1999999995`, clicking *I am human* opens the full image puzzle cleanly inside the `480×640px` modal with zero surrounding site chrome.
4. **Polling, status events & clean restoration (`handleSolveCaptcha`):**
   - Relays `FREEDOMJS_CAPTCHA_EVENT` (`{ state: 'waiting' | 'solved' | 'cancelled' | 'timeout', provider, host }`) via `src/bridge.js` so the host page can display live status.
   - Polls every `1.2s` (keeping the MV3 service worker awake) until `solved === true`, the widget disappears, the iframe navigates, the user clicks **Continue** / **Cancel**, or `timeoutMs` (default `300000ms`, max `600000ms`) elapses.
   - In a `finally` block, removes the in-iframe veil, restores all saved inline styles in both the target iframe and host tab (returning headless iframes to `display: none`), removes the Shadow DOM overlay, and resolves `solveCaptcha` so website automation immediately continues.

### 3. Explicit Website Control

Websites invoke `detectCaptcha` and `solveCaptcha` explicitly (e.g., after filling all fields and right before clicking *Next Page* or *Submit*), rather than freedomJS pausing implicitly on initial page load when a CAPTCHA widget happens to sit at the bottom of a form.

## Consequences

### Pros
- **Works seamlessly with headless/hidden iframes:** Host apps can run form automation with `display: none` iframes and only surface the CAPTCHA when human interaction is required.
- **Zero state loss:** In-place styling without DOM reparenting preserves all filled fields, session cookies, and CSRF tokens across Chrome and Firefox.
- **Clean, distraction-free UX:** Users see only the CAPTCHA widget (and its full image-grid challenge) rather than confusing surrounding form chrome.
- **Zero new permissions & full store compliance:** Uses existing `scripting` + `webNavigation` + `tabs` permissions, static bundled detectors, and boolean/enum-only outputs.

### Cons & Limitations
- **Bespoke non-standard CAPTCHAs:** Providers outside hCaptcha, reCAPTCHA, and Turnstile require passing `captchaSelector` and rely on widget disappearance or the manual **Continue** button.
- **Aggressive host CSS/JS mutations:** If a host page actively mutates the `<iframe>`'s inline `style` attribute on a timer while the modal is open, it could conflict with the promoted modal styles until closed.
