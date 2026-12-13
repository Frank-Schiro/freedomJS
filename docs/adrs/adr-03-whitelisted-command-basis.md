# ADR-03: Whitelisted Command Basis for Webform Automation

- **Status:** Accepted
- **Date:** 2026-12-13
- **Depends on:** ADR-02 (`docs/adrs/adr-02-security-model-and-store-compliance.md`)
- **Project:** freedomJS v1.1.0

## Context

Per ADR-02, freedomJS forbids arbitrary JavaScript execution (`eval` / remote code) and forbids returning page content (booleans and allowlisted frame names only). To still automate real-world multi-step webforms — including React/Vue controlled inputs, ARIA/Workday/Select2 searchable dropdowns, radio/checkbox groups, sliders, PDF file uploads, and nested iframes — the extension needs a compact, complete **basis set of whitelisted commands** bundled inside `src/background.js`.

This basis set was derived directly from auditing real webform automation patterns (native prototype value setters, widget library hooks, synthetic mouse/keyboard event sequences, `DataTransfer` file injection, ARIA listbox polling + fuzzy matching, and visibility/existence gates).

## Decision

Standardize the freedomJS protocol on **2 session/discovery commands** (`PING`, `LIST_FRAMES`) and **16 whitelisted write-only DOM actions** (`IFRAME_ACTION`), all executing inside the target iframe's isolated world (`src/background.js`). Any action name outside this list is rejected with `{ ok: false, error: "Action not allowed: <name>" }`.

### 1. Session & Frame Discovery Commands

| Command | Parameters | Purpose | Return Shape |
|---|---|---|---|
| `PING` | `token` | Verify pairing, expiration, and active allowlist | `{ ok: true, connected: true, origin, expiresAt, allowlist }` |
| `LIST_FRAMES` | `token` | List all allowlisted subframes (including nested iframes) in the tab | `{ ok: true, frames: [{ frameId, parentFrameId, name, host }] }` |

### 2. Shared Target & Frame Resolution Parameters (`IFRAME_ACTION`)

- **Frame targeting:** `frameId` (from `LIST_FRAMES`), `iframeUrl` (substring match), or `frameIndex` (0-based subframe index; defaults to first subframe). Always validated against `isTargetAllowed(target.url, allowlist)`.
- **Element targeting:**
  - `selector` — CSS selector (`querySelectorAll`)
  - `index` — 0-based pagination index into matching elements (default `0`; works across both `selector` and `labelText` matches so callers can iterate `0 .. count - 1`)
  - `within` — optional container CSS selector to scope the search
  - `text` — optional case-insensitive substring match against element text
  - `labelText` — matches all `<label>` elements containing the text (resolving unique `.control` / `for` targets, filtered by `selector` and `visible` when provided) or `<fieldset><legend>`
  - `visible` — boolean; when `true`, requires `getClientRects().length > 0` and `visibility !== 'hidden'`

### 3. The 16 Whitelisted Write-Only Actions

| # | Action | Parameters | Behavior | Return Shape |
|---|---|---|---|---|
| 1 | `exists` | target params | Check whether target element (at optional `index`, default `0`) exists in the DOM and return total match `count` for ambiguity detection or `index` pagination | `{ ok: true, exists: boolean, count: number }` |
| 2 | `waitFor` | target params, `timeoutMs?` (default `5000`, max `30000`), `gone?` | Poll every 100ms until target appears (or disappears when `gone: true`) | `{ ok: boolean, found: boolean }` |
| 3 | `fill` *(alias: `type`)* | target params, `value`/`text`, `delay?`, `append?` | Focus, set value via native prototype setter (React/Vue compatible), dispatch `input`/`change`/`blur`/`focusout`; supports char-by-char `delay`, `[contenteditable]`, and Flatpickr/Tom Select/Tagify/Quill hooks | `{ ok: boolean }` |
| 4 | `select` | target params, `value?`, `label?` | Select `<select>` `<option>` by value or visible label (supports multi-select, Tom Select, Choices.js) and dispatch `input`/`change` | `{ ok: boolean }` |
| 5 | `searchSelect` | target params, `value`/`text`, `timeoutMs?` (default `4000`) | Open ARIA combobox / Workday multiselect / Select2, type into active search input, poll until options stabilize, pick closest fuzzy match (NFD + Levenshtein), click, and dismiss popup (`Escape` + outside click + `blur`) | `{ ok: boolean }` |
| 6 | `click` | target params, `synthetic?`, `clickAll?`, `delay?` | Scroll into view and click (`.click()` or `mousedown`/`mouseup`/`click` for SVG/custom triggers); `clickAll: true` clicks every match with `delay` | `{ ok: boolean }` |
| 7 | `check` | target params, `checked?` (default `true`) | Set checkbox/radio to desired checked state; clicks only if state differs, falling back to associated `<label for>` | `{ ok: boolean }` |
| 8 | `pressKey` | optional target params, `key` (default `'Enter'`) | Dispatch `keydown`/`keypress`/`keyup` and submit parent form on `Enter` | `{ ok: boolean }` |
| 9 | `submit` | target params | Submit `<form>` or element's `.form` via `requestSubmit()` / `submit()` | `{ ok: boolean }` |
| 10 | `setSlider` | target params, `value` | Set `input[type=range]`, `noUiSlider`, or `aria-valuenow` slider via `ArrowRight`/`ArrowLeft` keys | `{ ok: boolean }` |
| 11 | `upload` | target params, `base64`, `filename?`, `mimeType?` | Walk up to 6 parent hops to locate `input[type=file]`, construct `Blob` → `File` → `DataTransfer`, assign `input.files`, dispatch `input`/`change` | `{ ok: boolean }` |
| 12 | `verify` | target params, `expected`/`value`, `checked?`, `hasFiles?` | Boolean-only post-action assertion (exact trim match, digits-only fallback for masked phones/numbers, checked state, or file presence) | `{ ok: true, matched: boolean }` |
| 13 | `scroll` | target params, `block?` (default `'center'`) | `scrollIntoView({ block, inline: 'nearest' })` | `{ ok: boolean }` |
| 14 | `detectCaptcha` | `captchaSelector?` (optional custom CSS selector) | Run static, bundled detectors for visible hCaptcha, reCAPTCHA, Cloudflare Turnstile, or custom selector (handles hidden host iframes without false-positiving on invisible/off-screen placeholders) | `{ ok: true, detected: boolean, solved: boolean, provider: 'hcaptcha' \| 'recaptcha' \| 'turnstile' \| 'custom' \| null }` |
| 15 | `solveCaptcha` | `captchaSelector?`, `timeoutMs?` (default `300000`, max `600000`) | If an unsolved CAPTCHA is detected, focus the tab, promote the live `<iframe>` into an extension-owned Shadow DOM modal (preserving all form state without reparenting), scroll the CAPTCHA into view, poll every `1.2s` until solved/cleared/user-confirmed/cancelled, restore the iframe, and relay `FREEDOMJS_CAPTCHA_EVENT` status updates | `{ ok: boolean, detected: boolean, solved: boolean, provider, cancelled?: boolean, timedOut?: boolean }` |
| 16 | `manualStep` | `title?`, `message?`, `continueLabel?`, `selector?`, `waitForSelector?`, `waitForGone?`, `waitForNavigation?`, `timeoutMs?` (default `300000`, max `600000`) | Present the full live `<iframe>` in an extension-owned Shadow DOM modal (preserving form state and working even when the iframe is hidden/headless) with clear origin attribution and custom instructions for login/2FA, error recovery, or final review; auto-closes on optional condition or when the user clicks Done/Cancel and relays `FREEDOMJS_MANUAL_EVENT` | `{ ok: boolean, completed: boolean, autoCompleted?: boolean, cancelled?: boolean, timedOut?: boolean }` |

## Consequences

### Pros
- **Covers real-world webform complexity without `eval`:** Handles standard HTML forms, React/Vue inputs, Workday/Select2/ARIA comboboxes, masked inputs, sliders, file uploads from main-site PDFs, and nested iframes.
- **Strictly auditable & predictable:** Every action has a fixed implementation and a guaranteed boolean-only output contract.
- **Easy to extend cleanly:** If a new widget pattern emerges in the future, it can be added as a single reviewed action inside `runIframeAction` and documented here.

### Cons
- **Non-standard bespoke widgets:** Unusual custom widgets (e.g., canvas-based controls or proprietary shadow-DOM trees) not handled by these 13 primitives require adding a new action and releasing a new extension version.
- **No dynamic client-side conditionals inside the iframe:** Multi-branch logic must be orchestrated by the calling website using boolean `exists` / `verify` round-trips rather than executing a single compound script inside the iframe.
