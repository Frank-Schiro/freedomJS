# ADR-07: Canonical Real-World Example — Generic U.S. Congress Contact Automation

- **Status:** Accepted
- **Date:** 2026-12-13
- **Depends on:** ADR-02 (`docs/adrs/adr-02-security-model-and-store-compliance.md`), ADR-03 (`docs/adrs/adr-03-whitelisted-command-basis.md`), ADR-05 (`docs/adrs/adr-05-captcha-detection-and-modal-handoff.md`), ADR-06 (`docs/adrs/adr-06-manual-step-user-handoff.md`)
- **Project:** freedomJS v1.2.0

## Context

To demonstrate why freedomJS exists — token-authorized, allowlist-scoped (`*.house.gov`, `*.senate.gov`), write-only cross-origin iframe automation with headless-safe CAPTCHA and human-in-the-loop modals — we need a compelling, realistic **canonical example** that goes far beyond typing into a single search bar.

**U.S. Congressional contact forms** are the ideal canonical showcase:
- Every constituent-advocacy tool faces the exact same challenge: 435 House offices + 100 Senate offices spread across multiple CMS/CRM vendors (**Drupal EVO Webform**, **Fireside `writeyourrep`**, **WordPress Contact Form 7**, **Indigov Next.js**, etc.) behind `X-Frame-Options` / `CSP` headers, multi-page address-authentication wizards, CAPTCHAs (hCaptcha / reCAPTCHA / Turnstile), and rep-specific fields (*Issue/Topic*, *Would you like a response?*, *Confirm Email*).
- Scoping the allowlist to `['*.house.gov', '*.senate.gov']` showcases wildcard allowlists and ADR-02 write-only guarantees on real public government forms — using 100% fake constituent data and public municipal landmark addresses, and **never auto-submitting**.

## Decision

Maintain two Congress example pages in `examples/`:
1. **`examples/congress-contact-test.html`** — A focused, deterministic 2-page demo against `lofgren.house.gov` (San Jose City Hall `200 E Santa Clara St, San Jose, CA 95113`) exercising `fill`, `select`, `verify`, `detectCaptcha` → `solveCaptcha`, `click`, and `manualStep` in both visible and Headless (`display: none`) modes.
2. **`examples/generic-congress-contact-demo.html`** — The **canonical generic Congress contact automation example**, pre-loaded with 11 verified public-landmark presets across all 4 major House.gov platforms + a Custom URL bar for any `*.house.gov` / `*.senate.gov` page.

### Architecture of `generic-congress-contact-demo.html`
- **Frame discovery (`LIST_FRAMES`):** Resolves the active allowlisted subframe (including nested allowlisted iframes) containing visible form controls.
- **Stage 1 (Optional Address Lookup Gate):** Detects address-only verification gates, fills address fields via `labelText` + semantic CSS cascades, clicks the Next/Lookup button, waits for the contact form, and falls back to `manualStep` if a bespoke gate doesn't advance.
- **Stage 2 (Optional Canonical Field Cascade):** Iterates 19 canonical Congress fields (`Prefix`, `First Name`, `MI`, `Last Name`, `Suffix`, `Street Address`, `Address 2`, `City`, `State`, `ZIP`, `Email`, `Confirm Email`, `Phone Type`, `Phone`, `Issue / Topic`, `Would You Like a Response?`, `Newsletter`, `Subject`, `Message`). Every step is cleanly **optional** — if a field is absent on a rep's form, it is skipped without error.
- **Stage 3 (CAPTCHA + Multi-Page Wizard + Mandatory Human Review):** Runs `detectCaptcha` → `solveCaptcha`, advances multi-page wizard `Next Page` buttons (explicitly never clicking final `Submit` / `Send`), runs a second Stage 2 pass for newly revealed fields, and **always** opens `manualStep` so the user can review before submitting.

## Real-World Pitfalls Discovered & Fixed

1. **Header Search Button Collision:**
   - *Pitfall:* Every Drupal EVO `*.house.gov` page has a top-header Search form (`#views-exposed-form-...`) whose `<input type="submit" value="Search">` appears **before** `#address-auth-form`'s submit button in DOM order. A generic `input[type="submit"]` fallback accidentally clicked *Search* instead of *Go To Next Step*.
   - *Fix:* Exclude search buttons explicitly (`:not([value="Search" i]):not([id*="search" i])`) and prioritize text/value-matched `Go To Next Step` / `Next` / `Continue` / `Verify` candidates.

2. **Slow Multi-Round-Trip Navigation Polling Missing Page 1 → Page 2 Transitions:**
   - *Pitfall:* Polling `hasContactFormFields()` with 6+ sequential `exists` round-trips inside an 8s deadline caused Drupal EVO Page 1 → Page 2 transitions (`pelosi.house.gov`) to time out right as Page 2 finished loading.
   - *Fix:* Added a `1.5s` post-click settle delay, increased the gate deadline to `16s`, and put a single fast combined CSS `exists` probe first (`#edit-honorific-2, #edit-first-name-2, input[name*="first_name" i], ...`).

3. **Rep-Specific Extra Fields Left Untouched:**
   - *Pitfall:* Forms vary in optional fields (*Confirm Email*, *Issue / Topic* dropdowns with non-standard option labels, *Would you like a response?* rendered as `<select>`, radio group, or checkbox, and *Newsletter* opt-ins).
   - *Fix:* Added optional canonical field definitions (`confirmEmail`, `topic` with ordered label fallbacks `['Other', 'General', 'Government', 'Technology', 'Constituent Services']`, `yesno` handling `<select>` / radio / checkbox, and `newsletter` checkbox), all silently skipped when not present, followed by mandatory `manualStep` review.

4. **Too-Fast Automated Pacing:**
   - *Pitfall:* `0ms` instant filling and minimal inter-field delays hammered government forms unnaturally fast.
   - *Fix:* Defaulted to respectful human-like pacing (`45ms/char`, jittered `500–750ms` inter-field `humanPause`, `850–1150ms` pre-navigation pause, `1200–1500ms` post-navigation settle) and removed `0ms` Instant mode.

5. **Multi-Page Drupal EVO Post-CAPTCHA `Next Page` Redirect Back to `/address_authentication` (`SameSite=Strict` Cookie):**
   - *Pitfall:* On multi-page Drupal EVO wizards (`pelosi.house.gov`), Stage 1 sets `evo_address_auth` with `secure; httponly; samesite=strict`. `GET /contact/email-me?zip5=...` returns `200` even without the cookie, so contact Page 1 renders normally — but when the user solves hCaptcha and clicks `Next Page`, the browser omits `evo_address_auth` on the cross-origin iframe `POST` (and Chrome drops the `Set-Cookie` before it even enters the cookie jar), causing Drupal to respond `302 -> /address_authentication?form=/contact/email-me`.
   - *Fix:* Implemented allowlist-scoped cross-origin iframe cookie management in **ADR-08** (`docs/adrs/adr-08-cross-origin-iframe-cookie-management.md`): observational `webRequest.onHeadersReceived` + `cookies.set` (with `cookies.onChanged` fallback) upgrading `SameSite=Strict`/`Lax` HTTPS cookies to `SameSite=None; Secure` strictly on active allowlisted domains.

## Consequences

### Pros
- Gives freedomJS an immediately recognizable, real-world canonical showcase across 4 distinct CMS/CRM platforms without a single rep-specific hardcoded workflow.
- Proves out `LIST_FRAMES`, `labelText`, `select`/`searchSelect`/`check`, `detectCaptcha`/`solveCaptcha`, and `manualStep` together under real production constraints (including Headless mode).

### Cons & Limitations
- Government form platforms evolve independently; any truly bespoke widget or third-party CRM iframe on an unlisted domain still relies on `manualStep` human-in-the-loop fallback.
