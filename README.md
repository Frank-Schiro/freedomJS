# freedomJS

**Token-authorized, allowlist-scoped, write-only iframe automation with 24-hour expiration — using plain Vanilla JS.**

[**Live Landing Page & Interactive Preview**](https://frank-schiro.github.io/freedomJS/) &middot; [**Live Demo: Contact Congress**](https://frank-schiro.github.io/freedomJS/contact-congress.html) &middot; [**Privacy Policy**](https://frank-schiro.github.io/freedomJS/privacy.html)

---

## Install (1-Click)

- **Firefox (Instant 1-Click Signed `.xpi`):** [Install for Firefox](https://frank-schiro.github.io/freedomJS/downloads/freedomjs-1.2.0.xpi) *(Mozilla-signed with auto-updates; [AMO listing](https://addons.mozilla.org/firefox/addon/freedomjs/) pending review)*
- **Chrome Web Store:** [Add to Chrome](https://chromewebstore.google.com/detail/freedomjs/jojcnmkccmaodjlipdbegbgaoilonpdn) *(pending Chrome Web Store review)*

---

## Why freedomJS?

**freedomJS** is a Manifest V3 browser extension for **Chrome** and **Firefox** that lets users explicitly authorize trusted web apps to embed and automate cross-origin webforms inside an `<iframe>` via `window.postMessage` — without global header strippers, userscript managers, or remote code execution.

### Safety-First Architecture
- **Write-Only Return Contract (Booleans & Counts Only):** Every DOM action returns booleans, match counts, or static provider enums only (`ok`, `exists`, `count`, `found`, `matched`, `solved`, `completed`) — never page text, HTML, cookies, CAPTCHA tokens, or input values.
- **Per-Site Wildcard Target Allowlists:** Scope each authorized origin to specific target domains (e.g., `*.gov`, `*.house.gov`, `*.senate.gov`, `google.com`), enforced at both the `declarativeNetRequest` framing layer and the script execution layer.
- **16 Bundled Whitelisted Commands (Zero `eval`):** `exists`, `waitFor`, `fill`, `select`, `searchSelect`, `click`, `check`, `pressKey`, `submit`, `setSlider`, `upload`, `verify`, `scroll`, `detectCaptcha`, `solveCaptcha`, and `manualStep` — all static, auditable JS bundled directly in the extension.
- **Headless-Safe CAPTCHA & Human-in-Loop Handoffs:** In-place live-`<iframe>` Shadow DOM modals isolate CAPTCHAs (`solveCaptcha`) or surface the full form for login/2FA/review (`manualStep`) with zero form-state loss.
- **Explicit Consent & 24-Hour Expiration:** Nothing activates until the user clicks **Approve & Add Website (24h)**, with 1-click `+1h`, `+24h`, `Disable`, and `Delete` controls.
- **Zero Data Collection:** 100% local in your browser with zero telemetry or external network requests.

---

## 1-Click Developer Auto-Setup

Add a single declarative button (or `<meta>` tags / `window.freedomJSConfig` / `FREEDOMJS_CONNECT` message) to your page:

```html
<button
  data-freedomjs-connect
  data-freedomjs-token="your-session-token"
  data-freedomjs-allowlist="*.gov">
  Connect freedomJS
</button>
```

Then drive allowlisted cross-origin iframes with plain Vanilla JS:

```js
window.postMessage({
  channel: 'FREEDOMJS_REQ',
  id: 'req-1',
  token: 'your-session-token',
  command: 'IFRAME_ACTION',
  iframeUrl: 'forms.house.gov',
  action: 'fill',
  selector: 'input[name="email"]',
  value: 'constituent@example.com'
}, window.location.origin);
```

See the [interactive documentation](https://frank-schiro.github.io/freedomJS/) and [`docs/adrs/`](docs/adrs/) for full protocol specifications.

---

## Build from Source

```bash
make install   # creates .venv and installs requirements
make build     # builds dist/chrome, dist/firefox, and store .zip packages
```

- **Chrome:** Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select `dist/chrome/`.
- **Firefox:** Open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on**, and select `dist/firefox/manifest.json`.

## License

[MIT](LICENSE)
