# ADR-04: Website Auto-Setup Capabilities & Integration Patterns

- **Status:** Accepted
- **Date:** 2026-12-13
- **Extends:** ADR-02 (`docs/adrs/adr-02-security-model-and-store-compliance.md`)
- **Project:** freedomJS v1.2.0

## Context

Asking end users to manually copy a secret token, type their website's origin, and paste a list of target domains into a browser extension popup creates high onboarding friction and typos. At the same time, browsers and our security model (ADR-02) strictly forbid **silent self-registration**: a website must never be able to authorize itself without explicit user consent, nor spam popup windows on page load without a user gesture.

We investigated all MV3-compatible mechanisms across Chrome and Firefox for a website to hand off its configuration (`token` + `allowlist`) to freedomJS while keeping the user in explicit control:

1. **Silent auto-registration / auto-installing extension:** Impossible and unsafe. Browsers block silent extension installation, and silent token registration would let any malicious website grant itself iframe automation permissions.
2. **Externally connectable (`externally_connectable`):** Chrome-only (not supported in Firefox MV3) and requires hardcoding allowed domains in `manifest.json`, making it unusable for arbitrary user-hosted websites.
3. **Toolbar-icon tab probing (`scripting.executeScript` in `MAIN` world):** Works identically in Chrome and Firefox with zero scripts running on unregistered pages; supports both a JS function/object (`window.freedomJSConfig`) and declarative `<meta>` tags.
4. **In-page Connect trigger (`src/connect.js` + `ext.windows.create` approval modal):** Works identically in Chrome and Firefox, providing an OAuth / wallet-connect style flow where clicking a button on the website opens a pre-filled freedomJS approval modal that auto-closes and notifies the page once approved or declined.

## Decision

Support **four complementary auto-setup mechanisms** (two passive toolbar-icon discovery methods and two active in-page Connect triggers), all converging on the same extension-owned **Approve / Decline** UI bound to the browser-verified `sender.url` origin:

### 1. Automatic Page-Load Discovery (With Toolbar-Icon Fallback)

When the active tab finishes loading an `http:`/`https:` page (`webNavigation.onCompleted`, `frameId === 0`), `background.js` runs `probeTabConfig(tabId)` in priority order (and `popup.js` also probes on toolbar-icon click as a manual fallback):

- **Method A — JavaScript Config Hook (`window.freedomJSConfig`):**
  ```js
  window.freedomJSConfig = () => ({
    token: 'my-secret-token',
    allowlist: ['*.gov', '*.house.gov'] // optional; omit or [] for all domains
  });
  ```
  *(A plain object `window.freedomJSConfig = { token, allowlist }` is also accepted. For SPAs or async backend token fetches that resolve after page load, emit `window.postMessage({ channel: 'FREEDOMJS_CONFIG_READY' }, location.origin)` once `window.freedomJSConfig` or `<meta>` tags are ready to trigger immediate detection.)*

- **Method B — Declarative HTML `<meta>` Tags (Zero JS Required):**
  ```html
  <meta name="freedomjs-token" content="my-secret-token">
  <meta name="freedomjs-allowlist" content="*.gov, *.house.gov">
  ```
  *(Or single JSON tag: `<meta name="freedomjs-config" content='{"token":"my-secret-token","allowlist":["*.gov"]}'>`.)*

If either is found and the origin is unregistered, expired, or has a changed token/allowlist, freedomJS automatically opens the pre-filled **Approve / Decline** modal so the user doesn't have to hunt for the toolbar icon. If the user clicks **Decline** or closes the modal without approving, that `(origin, token, allowlist)` fingerprint is suppressed from re-opening automatically until the user clicks the toolbar icon, clicks an explicit Connect button, or removes the site.

### 2. Active In-Page Triggers (Triggered When User Clicks a Button on the Website)

`src/connect.js` (loaded on `<all_urls>` with zero DOM automation privileges) enables two in-page triggers:

- **Method C — Declarative HTML Button (`data-freedomjs-connect`, Zero JS Boilerplate):**
  ```html
  <button
    data-freedomjs-connect
    data-freedomjs-token="my-secret-token"
    data-freedomjs-allowlist="*.gov, *.house.gov">
    Connect freedomJS
  </button>
  ```
  *(If `data-freedomjs-token` / `data-freedomjs-allowlist` are omitted on the button, `connect.js` automatically falls back to `<meta name="freedomjs-*">` tags.)*

- **Method D — Programmatic `window.postMessage` (`FREEDOMJS_CONNECT`):**
  ```js
  // Optional: detect if extension is installed
  window.postMessage({ channel: 'FREEDOMJS_DETECT' }, location.origin);
  // -> Extension replies: { channel: 'FREEDOMJS_INSTALLED', version: '1.2.0' }

  // Inside a button click handler:
  connectBtn.addEventListener('click', () => {
    window.postMessage({
      channel: 'FREEDOMJS_CONNECT',
      token: 'my-secret-token',
      allowlist: ['*.gov', '*.house.gov']
    }, location.origin);
  });

  // Listen for approval / decline result:
  window.addEventListener('message', e => {
    if (e.source === window && e.data?.channel === 'FREEDOMJS_CONNECT_COMPLETE') {
      console.log('Approved:', e.data.approved); // true or false
    }
  });
  ```

### 3. Security Guardrails & Approval Modal UX
- **Mandatory user gesture:** `data-freedomjs-connect` requires `event.isTrusted === true`; `FREEDOMJS_CONNECT` requires `navigator.userActivation?.isActive !== false`. Background scripts on a page cannot spam popups on page load.
- **Browser-verified origin:** `background.js` always derives `origin` from `new URL(sender.url).origin` — never from the message payload.
- **Rate-limiting & single modal:** Cooldown (`3s` per origin) + reuses/focuses an already-open approval window instead of spawning duplicates; pending requests expire after 2 minutes.
- **OAuth-style completion:** In `?pending=1` mode, the popup shows **Approve & Add Website (24h)** and **Decline**. Clicking either notifies the requesting tab via `FREEDOMJS_CONNECT_COMPLETE` (`{ approved: true/false }`) and closes the approval popup window automatically.

## Consequences

### Pros
- **1-click onboarding** for end users across both Chrome and Firefox without copy-pasting tokens or domains.
- **Flexible for any website stack:** Works with SPAs (`window.freedomJSConfig` / `postMessage`) and static or server-rendered HTML (`<meta>` tags / `data-freedomjs-connect`) alike.
- **Preserves strict consent & anti-spam:** No silent registration, no popup spam on page load, and full domain/allowlist review before activation.

### Cons
- **Token visibility in HTML `<meta>` / `data-*` attributes:** Declarative HTML attributes are readable by any script running on the same page; websites handling high-sensitivity workflows should prefer generating an in-memory token inside `window.freedomJSConfig()` or a `click` handler instead of embedding static tokens in HTML.
- **Extension popup window (`windows.create`):** Because MV3 extensions cannot programmatically open the toolbar action popup from a web page, in-page Connect buttons open a standalone `popup`-type browser window (`530x600`) that auto-closes on Approve/Decline.
