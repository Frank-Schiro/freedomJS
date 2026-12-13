// Interactive landing page logic for freedomJS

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

  const mockSites = {
    'https://app.example.com': {
      origin: 'https://app.example.com',
      token: 'fjs_live_983c2a1b',
      disabled: false,
      expiresAt: Date.now() + 23.4 * ONE_HOUR_MS
    },
    'http://localhost:8123': {
      origin: 'http://localhost:8123',
      token: 'fjs_local_41e09d7c',
      disabled: false,
      expiresAt: Date.now() + 5.2 * ONE_HOUR_MS
    }
  };

  // DOM references
  const modeRegisteredBtn = document.getElementById('modeRegisteredBtn');
  const modeUnregisteredBtn = document.getElementById('modeUnregisteredBtn');
  const toggleModalExternalBtn = document.getElementById('toggleModalExternalBtn');
  const mockUrlText = document.getElementById('mockUrlText');
  const toolbarIconBtn = document.getElementById('toolbarIconBtn');
  const toolbarHint = document.getElementById('toolbarHint');
  const iconStatusDot = document.getElementById('iconStatusDot');
  const extPopupModal = document.getElementById('extPopupModal');

  const mockConnBadge = document.getElementById('mockConnBadge');
  const mockIframeInput = document.getElementById('mockIframeInput');
  const mockActionLog = document.getElementById('mockActionLog');
  const simPingBtn = document.getElementById('simPingBtn');
  const simTypeBtn = document.getElementById('simTypeBtn');

  const popupToggleAddBtn = document.getElementById('popupToggleAddBtn');
  const popupCurrentCard = document.getElementById('popupCurrentCard');
  const popupCurrentOrigin = document.getElementById('popupCurrentOrigin');
  const popupCurrentBadge = document.getElementById('popupCurrentBadge');
  const popupCurrentTtl = document.getElementById('popupCurrentTtl');
  const popupCurAdd1h = document.getElementById('popupCurAdd1h');
  const popupCurAdd24h = document.getElementById('popupCurAdd24h');
  const popupCurToggle = document.getElementById('popupCurToggle');
  const popupCurDelete = document.getElementById('popupCurDelete');

  const popupAddCard = document.getElementById('popupAddCard');
  const popupOriginInput = document.getElementById('popupOriginInput');
  const popupTokenInput = document.getElementById('popupTokenInput');
  const popupAddBtn = document.getElementById('popupAddBtn');
  const popupFeedback = document.getElementById('popupFeedback');
  const popupSiteCount = document.getElementById('popupSiteCount');
  const popupEmptyState = document.getElementById('popupEmptyState');
  const popupSitesTable = document.getElementById('popupSitesTable');
  const popupSitesBody = document.getElementById('popupSitesBody');

  function setFeedback(text, isError = false) {
    popupFeedback.textContent = text;
    popupFeedback.className = `ext-feedback ${text ? (isError ? 'err' : 'ok') : ''}`;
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
    } else if (currentEntry && currentEntry.disabled) {
      mockConnBadge.textContent = 'Disabled';
      mockConnBadge.className = 'badge disabled';
    } else {
      mockConnBadge.textContent = 'Not Connected';
      mockConnBadge.className = 'badge expired';
    }

    if (currentEntry) {
      const st = getStatus(currentEntry);
      popupCurrentCard.classList.remove('hidden');
      popupToggleAddBtn.classList.remove('hidden');
      popupToggleAddBtn.textContent = forceShowAddForm ? 'Hide add form' : '+ Add another site';

      popupCurrentOrigin.textContent = currentEntry.origin;
      popupCurrentBadge.textContent = st.label;
      popupCurrentBadge.className = `badge ${st.cls}`;
      popupCurrentTtl.textContent = `Time left: ${formatRemaining(currentEntry)}`;

      popupCurToggle.textContent = currentEntry.disabled ? 'Enable' : 'Disable';
      popupCurToggle.className = `ext-btn ${currentEntry.disabled ? 'ext-enable' : 'ext-warn'}`;

      popupAddCard.classList.toggle('hidden', !forceShowAddForm);
    } else {
      popupCurrentCard.classList.add('hidden');
      popupToggleAddBtn.classList.add('hidden');
      popupAddCard.classList.remove('hidden');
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
      const badge = document.createElement('span');
      badge.className = `badge ${st.cls}`;
      badge.textContent = st.label;
      siteCell.append(originSpan, badge);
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

  // Toolbar icon & demo controls
  toolbarIconBtn.addEventListener('click', () => setModalOpen(!modalOpen));
  toggleModalExternalBtn.addEventListener('click', () => setModalOpen(!modalOpen));

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && modalOpen) setModalOpen(false);
  });

  modeRegisteredBtn.addEventListener('click', () => {
    currentTabOrigin = 'https://app.example.com';
    if (!mockSites[currentTabOrigin]) {
      mockSites[currentTabOrigin] = {
        origin: currentTabOrigin,
        token: 'fjs_live_983c2a1b',
        disabled: false,
        expiresAt: Date.now() + 23.4 * ONE_HOUR_MS
      };
    }
    forceShowAddForm = false;
    modeRegisteredBtn.classList.add('active');
    modeUnregisteredBtn.classList.remove('active');
    setFeedback('');
    setModalOpen(true);
    renderPopup();
  });

  modeUnregisteredBtn.addEventListener('click', () => {
    currentTabOrigin = 'http://dashboard.local:8123';
    delete mockSites[currentTabOrigin];
    forceShowAddForm = false;
    modeUnregisteredBtn.classList.add('active');
    modeRegisteredBtn.classList.remove('active');
    setFeedback('');
    setModalOpen(true);
    renderPopup();
  });

  popupToggleAddBtn.addEventListener('click', () => {
    forceShowAddForm = !forceShowAddForm;
    if (forceShowAddForm) popupOriginInput.value = '';
    renderPopup();
  });

  popupCurAdd1h.addEventListener('click', () => extendSite(currentTabOrigin, 1));
  popupCurAdd24h.addEventListener('click', () => extendSite(currentTabOrigin, 24));
  popupCurToggle.addEventListener('click', () => toggleSite(currentTabOrigin));
  popupCurDelete.addEventListener('click', () => deleteSite(currentTabOrigin));

  popupAddBtn.addEventListener('click', () => {
    const rawOrigin = popupOriginInput.value.trim();
    const token = popupTokenInput.value.trim();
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
    mockSites[normalized] = {
      origin: normalized,
      token,
      disabled: false,
      expiresAt: Date.now() + DEFAULT_TTL_MS
    };
    forceShowAddForm = false;
    setFeedback(`Registered ${normalized} for 24h`);
    renderPopup();
  });

  // Mini simulated iframe automation buttons
  simPingBtn.addEventListener('click', () => {
    const entry = mockSites[currentTabOrigin];
    if (entry && !entry.disabled && entry.expiresAt > Date.now()) {
      mockActionLog.innerHTML =
        `&gt; { channel: 'FREEDOMJS_REQ', command: 'PING', token: '***' }<br>` +
        `&lt; { ok: true, connected: true, origin: "${entry.origin}" }`;
    } else {
      mockActionLog.innerHTML =
        `&gt; { channel: 'FREEDOMJS_REQ', command: 'PING', token: '***' }<br>` +
        `&lt; { ok: false, error: "Origin not active in freedomJS" }`;
    }
  });

  let typeTimer = null;
  simTypeBtn.addEventListener('click', () => {
    const entry = mockSites[currentTabOrigin];
    if (!entry || entry.disabled || entry.expiresAt <= Date.now()) {
      mockActionLog.innerHTML =
        `&gt; { channel: 'FREEDOMJS_REQ', command: 'IFRAME_ACTION', action: 'type' }<br>` +
        `&lt; { ok: false, error: "Blocked — register or enable this origin first." }`;
      return;
    }
    if (typeTimer) clearInterval(typeTimer);
    const phrase = 'Automating cross-origin iframes with vanilla JS!';
    let i = 0;
    mockIframeInput.textContent = '';
    typeTimer = setInterval(() => {
      mockIframeInput.textContent += phrase[i++];
      if (i >= phrase.length) {
        clearInterval(typeTimer);
        typeTimer = null;
        mockActionLog.innerHTML =
          `&gt; { channel: 'FREEDOMJS_REQ', command: 'IFRAME_ACTION', action: 'type', selector: 'textarea[name="q"]' }<br>` +
          `&lt; { ok: true, value: "${phrase}" }`;
      }
    }, 28);
  });

  // Vanilla JS Code Tabs
  const snippets = {
    type: `// 1. Type into any cross-origin iframe input and submit with Enter
const res = await freedomRequest({
  command: 'IFRAME_ACTION',
  iframeUrl: 'google.com',
  action: 'type',
  selector: 'textarea[name="q"], input[name="q"]',
  text: 'freedomJS vanilla JS automation',
  delay: 25
});

if (res.ok) {
  await freedomRequest({
    command: 'IFRAME_ACTION',
    iframeUrl: 'google.com',
    action: 'pressKey',
    key: 'Enter'
  });
}`,
    click: `// 2. Click buttons and read live text from inside the iframe
await freedomRequest({
  command: 'IFRAME_ACTION',
  iframeUrl: 'example.com',
  action: 'click',
  selector: 'button.load-report'
});

const data = await freedomRequest({
  command: 'IFRAME_ACTION',
  iframeUrl: 'example.com',
  action: 'read',
  selector: '#report-summary'
});

console.log(data.title, data.text);`,
    query: `// 3. Query up to 20 matching elements inside the iframe DOM
const list = await freedomRequest({
  command: 'IFRAME_ACTION',
  iframeUrl: 'example.com',
  action: 'query',
  selector: 'table tbody tr'
});

console.log(\`Found \${list.count} rows:\`, list.items);`,
    ping: `// 4. Tiny zero-dependency vanilla JS helper (no SDK required)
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

// Verify pairing & remaining TTL
const status = await freedomRequest({ command: 'PING' });`
  };

  const codeContent = document.getElementById('codeContent');
  const codeTabs = document.querySelectorAll('.code-tab');
  const copyCodeBtn = document.getElementById('copyCodeBtn');
  let activeTab = 'type';

  function renderCode(tabKey) {
    activeTab = tabKey;
    codeContent.textContent = snippets[tabKey];
    codeTabs.forEach(btn => {
      const selected = btn.dataset.tab === tabKey;
      btn.classList.toggle('active', selected);
      btn.setAttribute('aria-selected', String(selected));
    });
  }

  codeTabs.forEach(btn => {
    btn.addEventListener('click', () => renderCode(btn.dataset.tab));
  });

  copyCodeBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(snippets[activeTab]);
      copyCodeBtn.textContent = 'Copied!';
      setTimeout(() => { copyCodeBtn.textContent = 'Copy'; }, 1400);
    } catch (_) {
      copyCodeBtn.textContent = 'Failed';
      setTimeout(() => { copyCodeBtn.textContent = 'Copy'; }, 1400);
    }
  });

  // Initialize
  renderPopup();
  renderCode('type');
})();
