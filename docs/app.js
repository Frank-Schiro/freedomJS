// Interactive landing page logic for freedomJS (v1.2.0)

(() => {
  const ONE_HOUR_MS = 3600000;
  const DEFAULT_TTL_MS = 24 * ONE_HOUR_MS;

  // Mobile nav toggle
  const mobileMenuBtn = document.getElementById('mobileMenuBtn');
  const navLinks = document.getElementById('navLinks');
  mobileMenuBtn.addEventListener('click', () => {
    const open = navLinks.classList.toggle('open');
    mobileMenuBtn.setAttribute('aria-expanded', String(open));
  });
  navLinks.querySelectorAll('a').forEach(link => {
    link.addEventListener('click', () => {
      navLinks.classList.remove('open');
      mobileMenuBtn.setAttribute('aria-expanded', 'false');
    });
  });

  // Mock extension state for interactive Toolbar Icon Modal
  let currentTabOrigin = 'https://app.example.com';
  let modalOpen = true;
  let forceShowAddForm = false;
  let pendingConnectMode = false;

  const mockSites = {
    'https://app.example.com': {
      origin: 'https://app.example.com',
      token: 'fjs_live_983c2a1b',
      allowlist: ['*.gov', '*.house.gov'],
      disabled: false,
      expiresAt: Date.now() + 23.4 * ONE_HOUR_MS
    },
    'http://localhost:8123': {
      origin: 'http://localhost:8123',
      token: 'fjs_local_41e09d7c',
      allowlist: ['google.com'],
      disabled: false,
      expiresAt: Date.now() + 5.2 * ONE_HOUR_MS
    }
  };

  // DOM references
  const mockUrlText = document.getElementById('mockUrlText');
  const toolbarIconBtn = document.getElementById('toolbarIconBtn');
  const toolbarHint = document.getElementById('toolbarHint');
  const iconStatusDot = document.getElementById('iconStatusDot');
  const extPopupModal = document.getElementById('extPopupModal');

  const mockConnBadge = document.getElementById('mockConnBadge');
  const mockTargetTag = document.getElementById('mockTargetTag');
  const mockIframeInput = document.getElementById('mockIframeInput');
  const mockActionLog = document.getElementById('mockActionLog');
  const simConnectBtn = document.getElementById('simConnectBtn');
  const simFillBtn = document.getElementById('simFillBtn');

  const popupToggleAddBtn = document.getElementById('popupToggleAddBtn');
  const popupDetectBanner = document.getElementById('popupDetectBanner');
  const popupCurrentCard = document.getElementById('popupCurrentCard');
  const popupCurrentOrigin = document.getElementById('popupCurrentOrigin');
  const popupCurrentBadge = document.getElementById('popupCurrentBadge');
  const popupCurrentTtl = document.getElementById('popupCurrentTtl');
  const popupCurAllowlistInput = document.getElementById('popupCurAllowlistInput');
  const popupCurSaveAllowlist = document.getElementById('popupCurSaveAllowlist');
  const popupCurAdd1h = document.getElementById('popupCurAdd1h');
  const popupCurAdd24h = document.getElementById('popupCurAdd24h');
  const popupCurToggle = document.getElementById('popupCurToggle');
  const popupCurDelete = document.getElementById('popupCurDelete');

  const popupAddCard = document.getElementById('popupAddCard');
  const popupAddTitle = document.getElementById('popupAddTitle');
  const popupOriginInput = document.getElementById('popupOriginInput');
  const popupTokenInput = document.getElementById('popupTokenInput');
  const popupAllowlistInput = document.getElementById('popupAllowlistInput');
  const popupAddBtn = document.getElementById('popupAddBtn');
  const popupDeclineBtn = document.getElementById('popupDeclineBtn');
  const popupFeedback = document.getElementById('popupFeedback');
  const popupSiteCount = document.getElementById('popupSiteCount');
  const popupEmptyState = document.getElementById('popupEmptyState');
  const popupSitesTable = document.getElementById('popupSitesTable');
  const popupSitesBody = document.getElementById('popupSitesBody');

  function parseAllowlist(str) {
    return String(str || '')
      .split(/[,\n]+/)
      .map(s => s.trim().toLowerCase())
      .filter(Boolean);
  }

  function formatAllowlist(list) {
    return list && list.length ? list.join(', ') : 'All domains';
  }

  function setFeedback(text, isError = false) {
    popupFeedback.textContent = text;
    popupFeedback.className = `ext-feedback ${text ? (isError ? 'err' : 'ok') : ''}`;
  }

  function setBanner(text) {
    if (text) {
      popupDetectBanner.textContent = text;
      popupDetectBanner.classList.remove('hidden');
    } else {
      popupDetectBanner.textContent = '';
      popupDetectBanner.classList.add('hidden');
    }
  }

  function getStatus(site) {
    if (site.disabled) return { cls: 'disabled', label: 'Disabled' };
    if (site.expiresAt <= Date.now()) return { cls: 'expired', label: 'Expired' };
    return { cls: 'active', label: 'Active' };
  }

  function formatRemaining(site) {
    if (site.disabled) return 'Disabled';
    const diff = site.expiresAt - Date.now();
    if (diff <= 0) return 'Expired';
    const totalMin = Math.floor(diff / 60000);
    const hours = Math.floor(totalMin / 60);
    const mins = totalMin % 60;
    if (hours >= 24) {
      const days = Math.floor(hours / 24);
      const remH = hours % 24;
      return `${days}d ${remH}h`;
    }
    return `${hours}h ${mins}m`;
  }

  function setModalOpen(nextOpen) {
    modalOpen = nextOpen;
    extPopupModal.classList.toggle('hidden', !modalOpen);
    toolbarIconBtn.classList.toggle('active', modalOpen);
    toolbarIconBtn.setAttribute('aria-expanded', String(modalOpen));
    toolbarHint.textContent = modalOpen ? 'Modal open' : 'Click icon';
  }

  function renderPopup() {
    mockUrlText.textContent = currentTabOrigin;
    const list = Object.values(mockSites).sort((a, b) => b.expiresAt - a.expiresAt);
    const currentEntry = mockSites[currentTabOrigin] || null;
    const isActiveCurrent = currentEntry && !currentEntry.disabled && currentEntry.expiresAt > Date.now();

    iconStatusDot.classList.toggle('off', !isActiveCurrent);
    if (isActiveCurrent) {
      const hrs = Math.max(0, (currentEntry.expiresAt - Date.now()) / ONE_HOUR_MS).toFixed(1);
      mockConnBadge.textContent = `Connected (${hrs}h left)`;
      mockConnBadge.className = 'badge active';
      mockTargetTag.textContent = `Allowed targets: ${formatAllowlist(currentEntry.allowlist)}`;
    } else if (currentEntry && currentEntry.disabled) {
      mockConnBadge.textContent = 'Disabled';
      mockConnBadge.className = 'badge disabled';
      mockTargetTag.textContent = 'Framing paused (disabled)';
    } else {
      mockConnBadge.textContent = 'Not Connected';
      mockConnBadge.className = 'badge expired';
      mockTargetTag.textContent = 'Awaiting user approval';
    }

    if (pendingConnectMode) {
      popupCurrentCard.classList.add('hidden');
      popupToggleAddBtn.classList.add('hidden');
      popupAddCard.classList.remove('hidden');
      popupDeclineBtn.classList.remove('hidden');
      popupAddTitle.textContent = 'Approve Website Connection (24h)';
    } else if (currentEntry) {
      const st = getStatus(currentEntry);
      popupCurrentCard.classList.remove('hidden');
      popupToggleAddBtn.classList.remove('hidden');
      popupDeclineBtn.classList.add('hidden');
      popupToggleAddBtn.textContent = forceShowAddForm ? 'Hide add form' : '+ Add another site';

      popupCurrentOrigin.textContent = currentEntry.origin;
      popupCurrentBadge.textContent = st.label;
      popupCurrentBadge.className = `badge ${st.cls}`;
      popupCurrentTtl.textContent = `Time left: ${formatRemaining(currentEntry)}`;
      popupCurAllowlistInput.value = (currentEntry.allowlist || []).join(', ');

      popupCurToggle.textContent = currentEntry.disabled ? 'Enable' : 'Disable';
      popupCurToggle.className = `ext-btn ${currentEntry.disabled ? 'ext-enable' : 'ext-warn'}`;

      popupAddTitle.textContent = 'Register Website (24h default)';
      popupAddCard.classList.toggle('hidden', !forceShowAddForm);
    } else {
      popupCurrentCard.classList.add('hidden');
      popupToggleAddBtn.classList.add('hidden');
      popupDeclineBtn.classList.add('hidden');
      popupAddCard.classList.remove('hidden');
      popupAddTitle.textContent = 'Register Website (24h default)';
      popupOriginInput.value = currentTabOrigin;
    }

    popupSiteCount.textContent = String(list.length);
    popupSitesBody.innerHTML = '';

    if (list.length === 0) {
      popupEmptyState.classList.remove('hidden');
      popupSitesTable.classList.add('hidden');
      return;
    }

    popupEmptyState.classList.add('hidden');
    popupSitesTable.classList.remove('hidden');

    for (const site of list) {
      const st = getStatus(site);
      const tr = document.createElement('tr');

      const tdSite = document.createElement('td');
      const siteCell = document.createElement('div');
      siteCell.className = 'ext-site-cell';
      const originSpan = document.createElement('span');
      originSpan.className = 'ext-site-origin';
      originSpan.textContent = site.origin;
      originSpan.title = site.origin;

      const targetsSpan = document.createElement('span');
      targetsSpan.className = 'ext-site-targets';
      targetsSpan.textContent = `Targets: ${formatAllowlist(site.allowlist)}`;
      targetsSpan.title = targetsSpan.textContent;

      const badge = document.createElement('span');
      badge.className = `badge ${st.cls}`;
      badge.textContent = st.label;
      siteCell.append(originSpan, targetsSpan, badge);
      tdSite.appendChild(siteCell);

      const tdTtl = document.createElement('td');
      tdTtl.className = 'ext-ttl-cell';
      tdTtl.textContent = formatRemaining(site);

      const tdActions = document.createElement('td');
      const wrap = document.createElement('div');
      wrap.className = 'ext-actions-cell';

      const btn1h = document.createElement('button');
      btn1h.className = 'ext-btn ext-time';
      btn1h.type = 'button';
      btn1h.textContent = '+1h';
      btn1h.addEventListener('click', () => extendSite(site.origin, 1));

      const btn24h = document.createElement('button');
      btn24h.className = 'ext-btn ext-time';
      btn24h.type = 'button';
      btn24h.textContent = '+24h';
      btn24h.addEventListener('click', () => extendSite(site.origin, 24));

      const btnToggle = document.createElement('button');
      btnToggle.className = `ext-btn ${site.disabled ? 'ext-enable' : 'ext-warn'}`;
      btnToggle.type = 'button';
      btnToggle.textContent = site.disabled ? 'Enable' : 'Disable';
      btnToggle.addEventListener('click', () => toggleSite(site.origin));

      const btnDelete = document.createElement('button');
      btnDelete.className = 'ext-btn ext-danger';
      btnDelete.type = 'button';
      btnDelete.textContent = 'Delete';
      btnDelete.addEventListener('click', () => deleteSite(site.origin));

      wrap.append(btn1h, btn24h, btnToggle, btnDelete);
      tdActions.appendChild(wrap);

      tr.append(tdSite, tdTtl, tdActions);
      popupSitesBody.appendChild(tr);
    }
  }

  function extendSite(origin, hours) {
    const site = mockSites[origin];
    if (!site) return;
    site.expiresAt = Math.max(site.expiresAt, Date.now()) + hours * ONE_HOUR_MS;
    site.disabled = false;
    setFeedback(`Added +${hours}h to ${origin}`);
    renderPopup();
  }

  function toggleSite(origin) {
    const site = mockSites[origin];
    if (!site) return;
    site.disabled = !site.disabled;
    setFeedback(`${site.disabled ? 'Disabled' : 'Enabled'} ${origin}`);
    renderPopup();
  }

  function deleteSite(origin) {
    delete mockSites[origin];
    setFeedback(`Deleted ${origin}`);
    renderPopup();
  }

  // Toolbar icon control
  toolbarIconBtn.addEventListener('click', () => setModalOpen(!modalOpen));

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && modalOpen) setModalOpen(false);
  });

  // In-page Connect button (OAuth-style approval modal from ADR-04)
  simConnectBtn.addEventListener('click', () => {
    pendingConnectMode = true;
    popupOriginInput.value = currentTabOrigin;
    popupTokenInput.value = 'fjs_connect_7d3e1b90';
    popupAllowlistInput.value = '*.gov, *.house.gov';
    setBanner(`${currentTabOrigin} is requesting freedomJS access to: *.gov, *.house.gov`);
    setFeedback('');
    setModalOpen(true);
    renderPopup();
  });

  popupDeclineBtn.addEventListener('click', () => {
    pendingConnectMode = false;
    setBanner('');
    setFeedback('Connection request declined.');
    mockActionLog.innerHTML =
      `&gt; { channel: 'FREEDOMJS_CONNECT', allowlist: ['*.gov', '*.house.gov'] }<br>` +
      `&lt; { channel: 'FREEDOMJS_CONNECT_COMPLETE', approved: false }`;
    renderPopup();
  });

  popupToggleAddBtn.addEventListener('click', () => {
    forceShowAddForm = !forceShowAddForm;
    if (forceShowAddForm) {
      popupOriginInput.value = '';
      popupTokenInput.value = '';
      popupAllowlistInput.value = '';
    }
    renderPopup();
  });

  popupCurSaveAllowlist.addEventListener('click', () => {
    const site = mockSites[currentTabOrigin];
    if (!site) return;
    site.allowlist = parseAllowlist(popupCurAllowlistInput.value);
    setFeedback(`Saved targets for ${currentTabOrigin}: ${formatAllowlist(site.allowlist)}`);
    renderPopup();
  });

  popupCurAdd1h.addEventListener('click', () => extendSite(currentTabOrigin, 1));
  popupCurAdd24h.addEventListener('click', () => extendSite(currentTabOrigin, 24));
  popupCurToggle.addEventListener('click', () => toggleSite(currentTabOrigin));
  popupCurDelete.addEventListener('click', () => deleteSite(currentTabOrigin));

  popupAddBtn.addEventListener('click', () => {
    const rawOrigin = popupOriginInput.value.trim();
    const token = popupTokenInput.value.trim();
    const allowlist = parseAllowlist(popupAllowlistInput.value);
    if (!rawOrigin || !token) {
      setFeedback('Enter both Website Domain and Website Token.', true);
      return;
    }
    let normalized;
    try {
      normalized = new URL(rawOrigin).origin;
    } catch (_) {
      setFeedback('Enter a valid URL (e.g. https://example.com).', true);
      return;
    }
    const wasConnect = pendingConnectMode;
    mockSites[normalized] = {
      origin: normalized,
      token,
      allowlist,
      disabled: false,
      expiresAt: Date.now() + DEFAULT_TTL_MS
    };
    forceShowAddForm = false;
    pendingConnectMode = false;
    setBanner('');
    setFeedback(`Approved ${normalized} for 24h (${formatAllowlist(allowlist)})`);
    if (wasConnect) {
      mockActionLog.innerHTML =
        `&gt; { channel: 'FREEDOMJS_CONNECT', allowlist: ${JSON.stringify(allowlist)} }<br>` +
        `&lt; { channel: 'FREEDOMJS_CONNECT_COMPLETE', approved: true }`;
    }
    renderPopup();
  });

  // Mini simulated write-only iframe automation button
  let typeTimer = null;
  simFillBtn.addEventListener('click', () => {
    const entry = mockSites[currentTabOrigin];
    if (!entry || entry.disabled || entry.expiresAt <= Date.now()) {
      mockActionLog.innerHTML =
        `&gt; { command: 'IFRAME_ACTION', action: 'fill', selector: 'input[name="q"]' }<br>` +
        `&lt; { ok: false, error: "Blocked — approve or enable this origin first." }`;
      return;
    }
    if (typeTimer) clearInterval(typeTimer);
    const phrase = 'Hello world from freedomJS!';
    let i = 0;
    mockIframeInput.textContent = '';
    typeTimer = setInterval(() => {
      mockIframeInput.textContent += phrase[i++];
      if (i >= phrase.length) {
        clearInterval(typeTimer);
        typeTimer = null;
        mockActionLog.innerHTML =
          `&gt; { command: 'IFRAME_ACTION', action: 'fill', selector: 'input[name="q"]', value: '...' }<br>` +
          `&lt; { ok: true }  // write-only: never returns page text<br>` +
          `&gt; { command: 'IFRAME_ACTION', action: 'verify', selector: 'input[name="q"]', expected: '...' }<br>` +
          `&lt; { ok: true, matched: true }`;
      }
    }, 26);
  });

  // ADR-04 Auto-Setup Code Tabs
  const setupSnippets = {
    button: `<!-- Method C: Zero-JS declarative Connect button -->
<button
  data-freedomjs-connect
  data-freedomjs-token="my-secret-token"
  data-freedomjs-allowlist="*.gov, *.house.gov">
  Connect freedomJS
</button>

<!-- Clicking opens the extension's Approve / Decline modal (requires real user click) -->`,
    meta: `<!-- Method B: Zero-JS HTML <meta> tags (discovered on toolbar icon click) -->
<meta name="freedomjs-token" content="my-secret-token">
<meta name="freedomjs-allowlist" content="*.gov, *.house.gov">

<!-- Or as a single JSON tag: -->
<meta name="freedomjs-config" content='{"token":"my-secret-token","allowlist":["*.gov"]}'>`,
    hook: `// Method A: Dynamic JS config hook (discovered on toolbar icon click)
window.freedomJSConfig = () => ({
  token: sessionSecretToken,
  allowlist: ['*.gov', '*.house.gov'] // omit or [] for all domains
});`,
    postmessage: `// Method D: Programmatic detection & OAuth-style Connect flow
window.postMessage({ channel: 'FREEDOMJS_DETECT' }, location.origin);
// -> Extension replies: { channel: 'FREEDOMJS_INSTALLED', version: '1.2.0' }

connectBtn.addEventListener('click', () => {
  window.postMessage({
    channel: 'FREEDOMJS_CONNECT',
    token: sessionSecretToken,
    allowlist: ['*.gov', '*.house.gov']
  }, location.origin);
});

window.addEventListener('message', e => {
  if (e.source === window && e.data?.channel === 'FREEDOMJS_CONNECT_COMPLETE') {
    console.log('User approved:', e.data.approved); // true | false
  }
});`
  };

  const setupCodeContent = document.getElementById('setupCodeContent');
  const setupTabs = document.querySelectorAll('.setup-tab');
  const copySetupBtn = document.getElementById('copySetupBtn');
  let activeSetupTab = 'button';

  function renderSetupCode(key) {
    activeSetupTab = key;
    setupCodeContent.textContent = setupSnippets[key];
    setupTabs.forEach(btn => {
      const selected = btn.dataset.setup === key;
      btn.classList.toggle('active', selected);
      btn.setAttribute('aria-selected', String(selected));
    });
  }

  setupTabs.forEach(btn => {
    btn.addEventListener('click', () => renderSetupCode(btn.dataset.setup));
  });

  copySetupBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(setupSnippets[activeSetupTab]);
      copySetupBtn.textContent = 'Copied!';
      setTimeout(() => { copySetupBtn.textContent = 'Copy'; }, 1400);
    } catch (_) {
      copySetupBtn.textContent = 'Failed';
      setTimeout(() => { copySetupBtn.textContent = 'Copy'; }, 1400);
    }
  });

  // ADR-03 Vanilla JS Automation Code Tabs (Write-Only / Booleans Only)
  const apiSnippets = {
    fill: `// 1. Fill React/Vue/native inputs and submit — returns { ok: boolean } only
const filled = await freedomRequest({
  command: 'IFRAME_ACTION',
  iframeUrl: 'house.gov',
  action: 'fill',
  labelText: 'Full Name',
  value: 'Jane Doe'
});
// -> { ok: true }

await freedomRequest({
  command: 'IFRAME_ACTION',
  iframeUrl: 'house.gov',
  action: 'submit',
  selector: 'form#contact'
});
// -> { ok: true }`,
    widgets: `// 2. Drive searchable ARIA/Select2 dropdowns and PDF uploads
await freedomRequest({
  command: 'IFRAME_ACTION',
  iframeUrl: 'house.gov',
  action: 'searchSelect',
  labelText: 'Topic',
  value: 'Infrastructure'
});
// -> { ok: true }

await freedomRequest({
  command: 'IFRAME_ACTION',
  iframeUrl: 'house.gov',
  action: 'upload',
  selector: 'input[type="file"]',
  base64: pdfBase64String,
  filename: 'letter.pdf',
  mimeType: 'application/pdf'
});
// -> { ok: true }`,
    verify: `// 3. Check match count, paginate via index, wait, & verify without reading content
const probe = await freedomRequest({
  command: 'IFRAME_ACTION',
  iframeUrl: 'house.gov',
  action: 'exists',
  labelText: 'Address',
  visible: true
});
// -> { ok: true, exists: true, count: 2 } (paginate with index: 0, 1, ...)

const check = await freedomRequest({
  command: 'IFRAME_ACTION',
  iframeUrl: 'house.gov',
  action: 'verify',
  selector: 'input[name="phone"]',
  expected: '5551234567'
});
// -> { ok: true, matched: true } (never returns the raw value)`,
    frames: `// 4. Discover allowlisted nested iframes + tiny zero-dependency helper
const pending = new Map();
let seq = 0;

window.addEventListener('message', ({ source, data }) => {
  if (source !== window || data?.channel !== 'FREEDOMJS_RES') return;
  pending.get(data.id)?.(data);
  pending.delete(data.id);
});

function freedomRequest(body) {
  return new Promise(resolve => {
    const id = \`req-\${++seq}\`;
    pending.set(id, resolve);
    window.postMessage(
      { channel: 'FREEDOMJS_REQ', id, token: MY_SECRET_TOKEN, ...body },
      window.location.origin
    );
  });
}

// Returns only allowlisted frame IDs, names, and hosts (no full URLs or paths)
const { frames } = await freedomRequest({ command: 'LIST_FRAMES' });`
  };

  const codeContent = document.getElementById('codeContent');
  const apiTabs = document.querySelectorAll('.api-tab');
  const copyCodeBtn = document.getElementById('copyCodeBtn');
  let activeApiTab = 'fill';

  function renderApiCode(tabKey) {
    activeApiTab = tabKey;
    codeContent.textContent = apiSnippets[tabKey];
    apiTabs.forEach(btn => {
      const selected = btn.dataset.tab === tabKey;
      btn.classList.toggle('active', selected);
      btn.setAttribute('aria-selected', String(selected));
    });
  }

  apiTabs.forEach(btn => {
    btn.addEventListener('click', () => renderApiCode(btn.dataset.tab));
  });

  copyCodeBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(apiSnippets[activeApiTab]);
      copyCodeBtn.textContent = 'Copied!';
      setTimeout(() => { copyCodeBtn.textContent = 'Copy'; }, 1400);
    } catch (_) {
      copyCodeBtn.textContent = 'Failed';
      setTimeout(() => { copyCodeBtn.textContent = 'Copy'; }, 1400);
    }
  });

  // ADR-05 & ADR-06 CAPTCHA & Human-in-Loop Code Tabs
  const handoffSnippets = {
    captcha: `// ADR-05: Detect & solve hCaptcha, reCAPTCHA, Turnstile, or custom CAPTCHA
// Works even when the host <iframe> is hidden (display: none)
const status = await freedomRequest({
  command: 'IFRAME_ACTION',
  iframeUrl: 'house.gov',
  action: 'detectCaptcha'
});
// -> { ok: true, detected: true, solved: false, provider: 'hcaptcha' }

if (status.detected && !status.solved) {
  // Promotes the live iframe in place into a 480x640 CAPTCHA-only Shadow DOM modal
  const res = await freedomRequest({
    command: 'IFRAME_ACTION',
    iframeUrl: 'house.gov',
    action: 'solveCaptcha',
    timeoutMs: 300000
  });
  // -> { ok: true, detected: true, solved: true, provider: 'hcaptcha' }
}

// Optional live lifecycle updates from the extension
window.addEventListener('message', ({ source, data }) => {
  if (source === window && data?.channel === 'FREEDOMJS_CAPTCHA_EVENT') {
    console.log(data.state, data.provider, data.host); // 'waiting' | 'solved' | 'cancelled' | 'timeout'
  }
});`,
    manual: `// ADR-06: Human-in-loop full-form modal for login, 2FA, or final review
// Surfaces the live iframe (up to 960x760) with verified origin attribution
const step = await freedomRequest({
  command: 'IFRAME_ACTION',
  iframeUrl: 'house.gov',
  action: 'manualStep',
  title: 'Confirm Form Details',
  message: 'Please review the pre-filled fields and click Submit.',
  continueLabel: 'Done / Continue',
  selector: '#edit-submit',                 // scroll into view on open
  waitForSelector: '.confirmation-message', // optional zero-click auto-close
  timeoutMs: 300000
});
// -> { ok: true, completed: true, autoCompleted: true }

// Optional live lifecycle updates from the extension
window.addEventListener('message', ({ source, data }) => {
  if (source === window && data?.channel === 'FREEDOMJS_MANUAL_EVENT') {
    console.log(data.state, data.host); // 'waiting' | 'completed' | 'cancelled' | 'timeout'
  }
});`
  };

  const handoffCodeContent = document.getElementById('handoffCodeContent');
  const handoffTabs = document.querySelectorAll('.handoff-tab');
  const copyHandoffBtn = document.getElementById('copyHandoffBtn');
  let activeHandoffTab = 'captcha';

  function renderHandoffCode(tabKey) {
    activeHandoffTab = tabKey;
    handoffCodeContent.textContent = handoffSnippets[tabKey];
    handoffTabs.forEach(btn => {
      const selected = btn.dataset.handoff === tabKey;
      btn.classList.toggle('active', selected);
      btn.setAttribute('aria-selected', String(selected));
    });
  }

  handoffTabs.forEach(btn => {
    btn.addEventListener('click', () => renderHandoffCode(btn.dataset.handoff));
  });

  copyHandoffBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(handoffSnippets[activeHandoffTab]);
      copyHandoffBtn.textContent = 'Copied!';
      setTimeout(() => { copyHandoffBtn.textContent = 'Copy'; }, 1400);
    } catch (_) {
      copyHandoffBtn.textContent = 'Failed';
      setTimeout(() => { copyHandoffBtn.textContent = 'Copy'; }, 1400);
    }
  });

  // Initialize
  renderPopup();
  renderSetupCode('button');
  renderApiCode('fill');
  renderHandoffCode('captcha');
})();
