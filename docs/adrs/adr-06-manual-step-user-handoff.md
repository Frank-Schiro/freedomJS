# ADR-06: Human-in-the-Loop Manual Step (`manualStep`) Modal Handoff

- **Status:** Accepted
- **Date:** 2026-12-13
- **Depends on:** ADR-02 (`docs/adrs/adr-02-security-model-and-store-compliance.md`), ADR-03 (`docs/adrs/adr-03-whitelisted-command-basis.md`), ADR-05 (`docs/adrs/adr-05-captcha-detection-and-modal-handoff.md`)
- **Project:** freedomJS v1.2.0

## Context

Even with full webform automation and CAPTCHA handoff (ADR-05), real-world workflows routinely hit moments where a human must step in directly:

- **Authentication & 2FA:** *"Can you please log in manually?"* — credentials and MFA codes should never be handled by automation.
- **Validation / Submission Recovery:** *"There was a problem submitting — can you please correct any highlighted fields and submit?"*
- **Final Human Confirmation:** *"Can you confirm the details of the form and press Submit when ready?"*

When a host website runs automation headlessly (`display: none` or minimized `<iframe>`), the user cannot see or interact with the framed page unless the extension surfaces it cleanly — without reloading the iframe or wiping filled form state.

## Decision

Add **`manualStep`** as whitelisted `IFRAME_ACTION` **#16** in `src/background.js`, reusing the shared in-place live-`<iframe>` modal engine (`showIframeModalInHost`) introduced for `solveCaptcha` in ADR-05.

### 1. Request & Return Contract

```js
{
  command: 'IFRAME_ACTION',
  iframeUrl: 'lofgren.house.gov',
  action: 'manualStep',
  title: 'Confirm Form Details',                               // optional, max 80 chars
  message: 'Please confirm the details and click Done.',       // optional, max 280 chars
  continueLabel: 'Done / Continue',                            // optional, max 30 chars
  selector: '#edit-submit',                                    // optional: scroll into view on open
  waitForSelector: '.confirmation-message',                    // optional: auto-close when visible
  waitForGone: false,                                          // optional: auto-close when waitForSelector disappears
  waitForNavigation: false,                                    // optional: auto-close when iframe URL changes
  timeoutMs: 300000                                            // optional: default 5m, max 10m
}
```

- **Return shape (ADR-02 boolean-only):**
  `{ ok: boolean, completed: boolean, autoCompleted?: boolean, cancelled?: boolean, timedOut?: boolean }`
- **Lifecycle events (`src/bridge.js`):**
  Relays `FREEDOMJS_MANUAL_EVENT` (`{ state: 'waiting' | 'completed' | 'cancelled' | 'timeout', host }`) to the host page.

### 2. Full-Form Modal Presentation (`showIframeModalInHost` in `mode: 'manual'`)

Unlike `solveCaptcha` (which uses a compact `480×640px` card and an in-iframe veil to isolate only the CAPTCHA widget), `manualStep`:

1. Focuses the browser tab and window (`tabs.update` + `windows.update`).
2. Temporarily unhides hidden/headless ancestors and promotes the live `<iframe>` in place (zero DOM reparenting, zero state loss) to a large, full-form modal (`min(960px, calc(100vw - 48px))` × `min(760px, calc(100vh - 144px))`) with **no veil**, so the user can inspect and interact with the entire login page, validation banner, or form.
3. Optionally scrolls `selector` into view inside the iframe after unhiding.
4. Displays a closed Shadow DOM header bar (`#__freedomjs_manual_overlay__`) with:
   - The `freedomJS` badge, custom `title`, and browser-verified framed hostname (`· lofgren.house.gov`),
   - A clearly attributed instruction strip (`From <senderHost>: <message>`), and
   - Customizable **Done / Continue** and **Cancel** buttons whose state lives exclusively in the extension's isolated world.
5. Polls every `1s` for user button clicks and optional auto-completion conditions (`waitForSelector` / `waitForGone` / `waitForNavigation`), then unconditionally restores all saved inline styles (including returning headless iframes to `display: none`) and removes the overlay in a `finally` block.

### 3. Security & Anti-Phishing Guardrails (ADR-02)

- **Strict `textContent` rendering:** `title`, `message`, `continueLabel`, `senderHost`, and `targetHost` are populated exclusively via `.textContent` inside a closed Shadow DOM — never `innerHTML`.
- **Origin attribution:** Both the requesting site (`From <senderHost>:`) and the framed target domain (`· <targetHost>`) are derived from browser-verified URLs so a website cannot impersonate a browser/extension system dialog.
- **Allowlist & write-only enforcement:** `manualStep` still requires `authenticateSender` + `isTargetAllowed(target.url, allowlist)` and returns only booleans (never reads entered passwords, 2FA codes, or page text).

## Consequences

### Pros
- **Unblocks every non-automatable edge case:** Login, 2FA/SSO, unexpected validation errors, and human-in-the-loop final review all work seamlessly in both visible and headless (`display: none`) iframe flows.
- **Optional zero-click resume:** `waitForSelector` / `waitForGone` / `waitForNavigation` lets login or submit steps auto-close the modal the moment the user finishes, while keeping a manual **Done / Continue** button as a universal fallback.
- **Shared, minimal code footprint:** Shares `showIframeModalInHost`, `pollIframeModalInHost`, `hideIframeModalInHost`, and `resolveTopHostedFrame` with `solveCaptcha` (ADR-05) with zero new permissions.

### Cons & Limitations
- **Relies on user trust of the requesting site's prompt:** Origin attribution (`From <senderHost>:`) mitigates spoofing, but users should still only approve and follow instructions from websites they trust.
- **Long-lived modal polls:** While open, the MV3 service worker polls every `1s` up to `timeoutMs` (capped at 10 minutes).
