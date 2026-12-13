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

### Architecture of `generic-congress-contact-demo.html` + `congress-questions.js`
- **Declarative Question Dataset (`examples/congress-questions.js`):** Loaded via `<script src="congress-questions.js"></script>` (zero `fetch()`, works on `http://` and `file://`), exporting `window.CONGRESS_FORM_DATASET` with `formScopes`, `overlayCloseSelectors`, `nextButtons`, `gateSubmitButtons`, and 20 canonical `questions` ordered **strictly most-specific → broadest** (`address2` before `street`, `zip4` before `zip`, `confirmEmail` before `email`, `phoneType` before `phone`, `subject` before `message`). Adding support for a new congressional question is a single object append.
- **Frame discovery (`LIST_FRAMES`):** Resolves the active allowlisted subframe (including nested allowlisted iframes) containing visible form controls, and dismisses optional welcome modals before Page 1.
- **Unified Dataset-Driven Multi-Page Loop (`for page = 1..maxWizardPages`):** Runs the entire ordered dataset on every page (handling address gates, 1-page WordPress/Fireside forms, 2-step Indigov progressive-disclosure accordions, and 4–5 page Drupal EVO wizards identically) using a **4-step per-question pipeline**:
  1. **Detect (`exists`):** Probe candidate; skip if `count === 0`.
  2. **Ambiguity guard (`exists().count > 1`):** Skip overly broad candidates matching `> 1` element (falling through to more specific candidates, or skipping with a warning if all candidates are ambiguous).
  3. **Pre-fill `is_filled` check (`verify`):** Skip text inputs where `verify({ expected: '' })` returns `matched: false`, and dropdowns/checkboxes already matching the target value — naturally preventing selector overlap and handling pre-filled accordion fields (Indigov) with zero site-specific logic.
  4. **Write + Verify:** Fill / select / check / `.pac-item` autocomplete (`ArrowDown` + `Enter`), then verify.
- **Per-Page Footer & Safe Advancement:**
  - Runs a **single-call extra-field check** via `exists(NON_RADIO_CONTROL_SELECTOR).count > nonRadioHandled` (plus unhandled radio group and `:invalid` checks) scoped to the active contact `<form>`.
  - Runs `detectCaptcha` → `solveCaptcha` on each page.
  - Advances safe `nextButtons` (`Go To Next Step`, `Next Page`, `Next`, `Continue`), or allows fallback `gateSubmitButtons` **strictly when `totalFilled < 5 && !messageFilled`** (covering early ZIP-lookup gates like Fireside while **never** auto-submitting final contact forms). Detects transitions via anchor disappearance, Next-button disappearance/disable, or visible control-count change, and hands off to `manualStep` only when extra/unfilled fields, validation failures, or >6 pages are detected.

## Real-World Pitfalls Discovered & Fixed

1. **Header Search Button Collision:**
   - *Pitfall:* Every Drupal EVO `*.house.gov` page has a top-header Search form (`#views-exposed-form-...`) whose `<input type="submit" value="Search">` appears **before** `#address-auth-form`'s submit button in DOM order. A generic `input[type="submit"]` fallback accidentally clicked *Search* instead of *Go To Next Step*.
   - *Fix:* Exclude search buttons explicitly (`:not([value="Search" i]):not([id*="search" i])`) and prioritize text/value-matched `Go To Next Step` / `Next` / `Continue` / `Verify` candidates.

2. **Slow Multi-Round-Trip Navigation Polling Missing Page 1 → Page 2 Transitions:**
   - *Pitfall:* Polling `hasContactFormFields()` with 6+ sequential `exists` round-trips inside an 8s deadline caused Drupal EVO Page 1 → Page 2 transitions (`pelosi.house.gov`) to time out right as Page 2 finished loading.
   - *Fix:* Added a `1.5s` post-click settle delay, increased the gate deadline to `16s`, and put a single fast combined CSS `exists` probe first (`#edit-honorific-2, #edit-first-name-2, input[name*="first_name" i], ...`).

3. **Rep-Specific Extra Fields Left Untouched:**
   - *Pitfall:* Forms vary in optional fields (*ZIP+4* on WordPress CF7, *Confirm Email*, *Issue / Topic* dropdowns with non-standard option labels, *Would you like a response?* rendered as `<select>`, Fireside `ReplyChoice` (`Respond`/`Comment`) radio group, or checkbox, and *Newsletter* opt-ins).
   - *Fix:* Added optional canonical field definitions (`zip4`, `confirmEmail`, `topic` with ordered label fallbacks `['Other', 'General', 'Government', 'Technology', 'Constituent Services']`, `yesno` handling `<select>` / radio (`yes`/`1`/`respond` vs `no`/`0`/`comment`) / checkbox, and `newsletter` checkbox), all silently skipped when not present.

4. **Too-Fast Automated Pacing:**
   - *Pitfall:* `0ms` instant filling and minimal inter-field delays hammered government forms unnaturally fast.
   - *Fix:* Defaulted to respectful human-like pacing (`45ms/char`, jittered `500–750ms` inter-field `humanPause`, `850–1150ms` pre-navigation pause, `1200–1500ms` post-navigation settle) and removed `0ms` Instant mode.

5. **Multi-Page Drupal EVO Post-CAPTCHA `Next Page` Redirect Back to `/address_authentication` (`SameSite=Strict` Cookie):**
   - *Pitfall:* On multi-page Drupal EVO wizards (`pelosi.house.gov`), Stage 1 sets `evo_address_auth` with `secure; httponly; samesite=strict`. `GET /contact/email-me?zip5=...` returns `200` even without the cookie, so contact Page 1 renders normally — but when the user solves hCaptcha and clicks `Next Page`, the browser omits `evo_address_auth` on the cross-origin iframe `POST` (and Chrome drops the `Set-Cookie` before it even enters the cookie jar), causing Drupal to respond `302 -> /address_authentication?form=/contact/email-me`.
   - *Fix:* Implemented allowlist-scoped cross-origin iframe cookie management in **ADR-08** (`docs/adrs/adr-08-cross-origin-iframe-cookie-management.md`): observational `webRequest.onHeadersReceived` + `cookies.set` (with `cookies.onChanged` fallback) upgrading `SameSite=Strict`/`Lax` HTTPS cookies to `SameSite=None; Secure` strictly on active allowlisted domains.

6. **Footer Newsletter Email Tricking Stage 1 Address Gate Detection (Fireside `writeyourrep`):**
   - *Pitfall:* On Fireside sites (`nadler`, `escobar`, `beyer`), the landing page has a ZIP-only gate (`form[action="/forms/writeyourrep/"]`) AND a footer `"Newsletter Sign-Up"` email input. Unscoped `hasContactFormFields()` matched the footer email input and falsely skipped Stage 1.
   - *Fix:* Scope `hasContactFormFields()`, `ADDRESS_GATE_FIELDS`, `GATE_NEXT_BUTTON_CANDIDATES`, and `runFieldPass()` to the detected contact `<form>` via `detectContactFormScope()`.

7. **`labelText` Substring Collision Overwriting `Message Subject` with `Message` Body (WordPress CF7):**
   - *Pitfall:* On `jayapal.house.gov` (Contact Form 7), `{ labelText: 'Message' }` substring-matched `<label>Message Subject*</label>` before `<label>Text of Message*</label>`, overwriting the Subject `<input>` with the message body and leaving the `<textarea>` empty.
   - *Fix:* Prioritize `<textarea>` CSS selectors (`textarea[name*="message" i]`, `textarea:not([name*="captcha" i])`) and specific labels (`Text of Message`, `Your Message`) ahead of bare `labelText: 'Message'`.

8. **Invalid NANP Area Code `555` Rejected by Drupal EVO `libphonenumber` Validation:**
   - *Pitfall:* `555-019-2834` failed server-side phone validation on Drupal EVO Page 3 (`pelosi.house.gov` returned `"The phone number 555-019-2834 is not valid"`), blocking Page 3 → Page 4 advancement.
   - *Fix:* Use a valid NANP fictional test number (`202-555-0192` — real area code + `555-01xx` fictional exchange).

9. **`resolveAll()` `labelText` Ignoring `visible: true` on Multi-Step SPAs (Indigov):**
   - *Pitfall:* In `src/background.js`, `resolveAll()` early-returned `[l.control]` before applying `if (spec.visible) nodes = nodes.filter(isVisible)`. On Indigov (`nikemawilliams.house.gov`), Step 2 fields exist in the DOM with `display: none` while Step 1's Google Places district check is shown, causing `exists(..., visible: true)` to falsely see hidden Step 2 fields.
   - *Fix:* Filter `labelText`-resolved controls through `isVisible(target)` when `spec.visible` is `true` in `src/background.js`.

10. **Drupal EVO Composite Address Field Naming & Custom `form=` Paths:**
    - *Pitfall:* Drupal EVO Page 2 labels Line 1 simply `"Address"` (`name="address_2[address]"`) rather than `"Street Address"`; some offices also use custom `form=` paths behind a `/contact` landing page (`degette.house.gov` → `/email-diana-form`, `boyle.house.gov` → `/contact/email`), retiring offices (`davis.house.gov`) redirect `/contact` to a retirement notice, and some sites (`evans.house.gov`) sit behind strict WAF `403 Forbidden` rules.
    - *Fix:* Added `input[name$="[address]" i]` and `{ labelText: 'Address' }` to `street` candidates, updated `degette` and `boyle` `form=` paths, replaced retired `davis` → `krishnamoorthi` (IL-08) and WAF-blocked `evans` → `boyle` (PA-02), and relied on `manualStep` fallback for WAF/retired/bespoke pages.

11. **Single-Hop Wizard Stopping Short of 4-Page Drupal EVO Forms:**
    - *Pitfall:* A single `if (wizNext)` check stopped at Page 2 on 4-page Drupal EVO wizards (`pelosi.house.gov`, `lofgren.house.gov`, `salazar.house.gov`, `boyle.house.gov`).
    - *Fix:* Replaced with a bounded N-page wizard loop (`MAX_WIZARD_PAGES = 6`) with generic anchor-disappearance transition detection and overflow handoff if more pages than expected remain.

12. **Google Places Autocomplete (`keyCode`/`preventDefault`) & Progressive-Disclosure Accordions (Indigov):**
    - *Pitfall:* On Indigov (`nikemawilliams.house.gov`), Step 1 is a buttonless Google Places district check (`.pac-item`) that expects standard `keyCode`/`which` (`40` for `ArrowDown`, `13` for `Enter`) and calls `event.preventDefault()` on `Enter` (previously `pressKey` unconditionally called `form.requestSubmit()` on `Enter` and omitted `keyCode`). After selecting the address, Indigov expands 4 pre-filled address inputs + a revealed `next` button in a **progressive-disclosure accordion** where prior-step inputs remain visible and completed `next` buttons become `:disabled`.
    - *Fix:* Updated `pressKey` in `src/background.js` to include `keyCode`/`which` and respect `preventDefault()` before calling `requestSubmit()`. In the demo, matched only enabled (`:not([disabled])`) `Next` buttons, detected accordion expansion vs page replacement, and tracked pre-filled + filled control counts accurately so all 15/15 fields pass with 0 extra fields.

13. **Nested Cross-Host Fireside Iframes (`*forms.house.gov`):**
    - *Pitfall:* Some offices (`krishnamoorthi.house.gov/contact`) embed a nested Fireside form iframe on a separate `*.house.gov` host (`krishnamoorthiforms.house.gov`) with a ZIP+4 gate.
    - *Fix:* `discoverActiveFrame()` via `LIST_FRAMES` ranks nested allowlisted subframes (`parentFrameId !== 0`) containing visible inputs first, seamlessly targeting the inner `*forms.house.gov` frame with zero site-specific logic.

## Cross-Platform Verification & Generic Completion Strategy (11/11 Presets)

All 11 presets across 4 platforms pass end-to-end with **0 extra fields detected** and **no unnecessary `manualStep` prompts**:

| Platform | Verified Presets | Gate Pattern | Progression | Controls & CAPTCHA |
|---|---|---|---|---|
| **Drupal EVO** | `lofgren`, `pelosi`, `salazar`, `boyle` (4-page); `degette` (1-page) | Street + City + State + `Go To Next Step` | 1-page or 4-page server wizard (DOM replaced) | Native `<select>`, composite `address_2[address]`, hCaptcha (Page 1) |
| **Fireside** | `nadler`, `escobar`, `beyer` (direct); `krishnamoorthi` (nested `*forms.house.gov`) | ZIP or ZIP+4 + `Submit` | Single page after gate | Native `<select>`, `ReplyChoice` (`Respond`/`Comment`) radio, reCAPTCHA |
| **WordPress CF7** | `jayapal` | None (inline ZIP+4) | Single page | Native `<select>`, `Text of Message*` `<textarea>`, optional Turnstile/none |
| **Indigov (React)** | `williams` | Welcome modal + Google Places `.pac-item` autocomplete | 2-step progressive-disclosure accordion (`:disabled` completed `next`) | Custom `<div role="button">` + `li[role="option"]`, single response checkbox, no CAPTCHA |

### Generic Completion Strategy for Scaling to Other Offices
1. **Nested Frame Discovery:** Prefer nested allowlisted subframes (`parentFrameId !== 0`) containing visible form controls via `LIST_FRAMES`.
2. **Overlay Dismissal + 3-Way Stage 1 Gate:** Auto-close blocking welcome modals, then branch generically between button-submitted gates (Street/ZIP/ZIP+4), autocomplete gates (`.pac-item` + `ArrowDown`/`Enter` + revealed enabled `Next`), or direct forms.
3. **Form-Scoped Field Cascade:** Scope all queries to `detectContactFormScope()` (excluding header search and footer newsletter forms), resolving visible-only `labelText` → semantic CSS, with uniform fallbacks (`select` → custom `[role="option"]` → `searchSelect` → `fill`; `yesno` → `select` → scoped radio → `checkbox`).
4. **Unified Wizard + Accordion Loop + Boolean Field Counter:** Only click enabled (`:not([disabled])`) wizard `Next` buttons (never `Submit`/`Send`); reset expected counts on server-navigated pages or accumulate pre-filled + filled counts on accordions; verify completeness strictly via write-only boolean `exists(..., index: expectedCount)`, unhandled radio, and `:invalid` probes, opening `manualStep` only when extra/unfilled fields or >`MAX_WIZARD_PAGES` are detected.

## Consequences

### Pros
- Gives freedomJS an immediately recognizable, real-world canonical showcase across 4 distinct CMS/CRM platforms without a single rep-specific hardcoded workflow.
- Proves out `LIST_FRAMES`, `labelText`, `select`/`searchSelect`/`check`, `detectCaptcha`/`solveCaptcha`, and `manualStep` together under real production constraints (including Headless mode).

### Cons & Limitations
- Government form platforms evolve independently; any truly bespoke widget or third-party CRM iframe on an unlisted domain still relies on `manualStep` human-in-the-loop fallback.
