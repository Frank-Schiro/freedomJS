const ext = globalThis.browser || globalThis.chrome;

const toggleAddBtn = document.getElementById('toggleAddBtn');
const detectBanner = document.getElementById('detectBanner');

const currentSiteCard = document.getElementById('currentSiteCard');
const currentOriginEl = document.getElementById('currentOrigin');
const currentBadgeEl = document.getElementById('currentBadge');
const currentTtlEl = document.getElementById('currentTtl');
const curAllowlistInput = document.getElementById('curAllowlistInput');
const curSaveAllowlist = document.getElementById('curSaveAllowlist');
const curAdd1h = document.getElementById('curAdd1h');
const curAdd24h = document.getElementById('curAdd24h');
const curToggle = document.getElementById('curToggle');
const curDelete = document.getElementById('curDelete');

const addSiteCard = document.getElementById('addSiteCard');
const addCardTitle = document.getElementById('addCardTitle');
const originInput = document.getElementById('originInput');
const tokenInput = document.getElementById('tokenInput');
const allowlistInput = document.getElementById('allowlistInput');
const addBtn = document.getElementById('addBtn');
const declineBtn = document.getElementById('declineBtn');

const feedback = document.getElementById('feedback');
const siteCount = document.getElementById('siteCount');
const emptyState = document.getElementById('emptyState');
const sitesTable = document.getElementById('sitesTable');
const sitesBody = document.getElementById('sitesBody');

let currentTabId = null;
let currentTabOrigin = null;
let currentTabUrl = null;
let isPendingMode = false;
let forceShowAddForm = false;
let latestSites = {};

function send(msg) {
  return new Promise(resolve => {
    chrome.runtime.sendMessage(msg, res => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
      } else {
        resolve(res || { ok: false, error: 'No response' });
      }
    });
  });
}

function setFeedback(text, isError = false) {
  feedback.textContent = text;
  feedback.className = `feedback ${text ? (isError ? 'err' : 'ok') : ''}`;
}

function setBanner(text) {
  if (!text) {
    detectBanner.classList.add('hidden');
    detectBanner.textContent = '';
  } else {
    detectBanner.textContent = text;
    detectBanner.classList.remove('hidden');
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

function formatAllowlist(allowlist) {
  if (!Array.isArray(allowlist) || allowlist.length === 0) return 'All domains';
  return allowlist.join(', ');
}

async function detectCurrentTab() {
  try {
    const tabs = await ext.tabs.query({ active: true, currentWindow: true });
    const tab = tabs && tabs[0];
    currentTabUrl = tab?.url || null;
    if (tab && tab.url && /^https?:\/\//i.test(tab.url)) {
      currentTabId = tab.id;
      currentTabOrigin = new URL(tab.url).origin;
    }
  } catch (_) {
    currentTabId = null;
    currentTabOrigin = null;
    currentTabUrl = null;
  }
}

async function onExtend(origin, hours) {
  const res = await send({ type: 'POPUP_EXTEND', origin, hours });
  if (res.ok) {
    setFeedback(`Added +${hours}h to ${origin}`);
    render(res.sites);
  } else {
    setFeedback(res.error || 'Failed to add time', true);
  }
}

async function onToggleDisable(origin) {
  const res = await send({ type: 'POPUP_TOGGLE_DISABLE', origin });
  if (res.ok) {
    setFeedback(`${res.site.disabled ? 'Disabled' : 'Enabled'} ${origin}`);
    render(res.sites);
  } else {
    setFeedback(res.error || 'Failed to update', true);
  }
}

async function onDelete(origin) {
  const res = await send({ type: 'POPUP_REMOVE', origin });
  if (res.ok) {
    setFeedback(`Deleted ${origin}`);
    render(res.sites);
  } else {
    setFeedback(res.error || 'Failed to delete', true);
  }
}

function render(sites) {
  latestSites = sites || {};
  const list = Object.values(latestSites).sort((a, b) => b.expiresAt - a.expiresAt);
  const currentEntry = (!isPendingMode && currentTabOrigin) ? latestSites[currentTabOrigin] : null;

  if (currentEntry) {
    const st = getStatus(currentEntry);
    currentSiteCard.classList.remove('hidden');
    toggleAddBtn.classList.remove('hidden');
    toggleAddBtn.textContent = forceShowAddForm ? 'Hide add form' : '+ Add another site';

    currentOriginEl.textContent = currentEntry.origin;
    currentBadgeEl.textContent = st.label;
    currentBadgeEl.className = `badge ${st.cls}`;
    currentTtlEl.textContent = `Time left: ${formatRemaining(currentEntry)}`;
    curAllowlistInput.value = Array.isArray(currentEntry.allowlist) ? currentEntry.allowlist.join(', ') : '';

    curToggle.textContent = currentEntry.disabled ? 'Enable' : 'Disable';
    curToggle.className = currentEntry.disabled ? 'btn-enable' : 'btn-warn';

    if (forceShowAddForm) {
      addSiteCard.classList.remove('hidden');
    } else {
      addSiteCard.classList.add('hidden');
    }
  } else {
    currentSiteCard.classList.add('hidden');
    toggleAddBtn.classList.add('hidden');
    addSiteCard.classList.remove('hidden');
    if (currentTabOrigin && !originInput.value) {
      originInput.value = currentTabOrigin;
    }
  }

  siteCount.textContent = String(list.length);
  sitesBody.innerHTML = '';

  if (list.length === 0) {
    emptyState.classList.remove('hidden');
    sitesTable.classList.add('hidden');
    return;
  }

  emptyState.classList.add('hidden');
  sitesTable.classList.remove('hidden');

  for (const site of list) {
    const st = getStatus(site);
    const tr = document.createElement('tr');

    const tdSite = document.createElement('td');
    const siteCell = document.createElement('div');
    siteCell.className = 'site-cell';

    const originSpan = document.createElement('span');
    originSpan.className = 'site-origin';
    originSpan.textContent = site.origin;
    originSpan.title = site.origin;

    const targetsSpan = document.createElement('span');
    targetsSpan.className = 'site-targets';
    const targetText = formatAllowlist(site.allowlist);
    targetsSpan.textContent = `Targets: ${targetText}`;
    targetsSpan.title = `Allowed targets: ${targetText}`;

    const badge = document.createElement('span');
    badge.className = `badge ${st.cls}`;
    badge.textContent = st.label;

    siteCell.append(originSpan, targetsSpan, badge);
    tdSite.appendChild(siteCell);

    const tdTtl = document.createElement('td');
    tdTtl.className = 'ttl-cell';
    tdTtl.textContent = formatRemaining(site);

    const tdActions = document.createElement('td');
    const wrap = document.createElement('div');
    wrap.className = 'actions-cell';

    const btn1h = document.createElement('button');
    btn1h.className = 'btn-time';
    btn1h.textContent = '+1h';
    btn1h.title = 'Add 1 hour';
    btn1h.addEventListener('click', () => onExtend(site.origin, 1));

    const btn24h = document.createElement('button');
    btn24h.className = 'btn-time';
    btn24h.textContent = '+24h';
    btn24h.title = 'Add 24 hours';
    btn24h.addEventListener('click', () => onExtend(site.origin, 24));

    const btnToggle = document.createElement('button');
    btnToggle.className = site.disabled ? 'btn-enable' : 'btn-warn';
    btnToggle.textContent = site.disabled ? 'Enable' : 'Disable';
    btnToggle.addEventListener('click', () => onToggleDisable(site.origin));

    const btnDelete = document.createElement('button');
    btnDelete.className = 'btn-danger';
    btnDelete.textContent = 'Delete';
    btnDelete.addEventListener('click', () => onDelete(site.origin));

    wrap.append(btn1h, btn24h, btnToggle, btnDelete);
    tdActions.appendChild(wrap);

    tr.append(tdSite, tdTtl, tdActions);
    sitesBody.appendChild(tr);
  }
}

toggleAddBtn.addEventListener('click', () => {
  forceShowAddForm = !forceShowAddForm;
  if (forceShowAddForm) {
    originInput.value = '';
    tokenInput.value = '';
    allowlistInput.value = '';
  }
  render(latestSites);
});

curSaveAllowlist.addEventListener('click', async () => {
  if (!currentTabOrigin) return;
  setFeedback('');
  const res = await send({
    type: 'POPUP_UPDATE_ALLOWLIST',
    origin: currentTabOrigin,
    allowlist: curAllowlistInput.value
  });
  if (res.ok) {
    setFeedback(`Updated allowed targets for ${currentTabOrigin}`);
    render(res.sites);
  } else {
    setFeedback(res.error || 'Failed to update targets', true);
  }
});

curAdd1h.addEventListener('click', () => currentTabOrigin && onExtend(currentTabOrigin, 1));
curAdd24h.addEventListener('click', () => currentTabOrigin && onExtend(currentTabOrigin, 24));
curToggle.addEventListener('click', () => currentTabOrigin && onToggleDisable(currentTabOrigin));
curDelete.addEventListener('click', () => currentTabOrigin && onDelete(currentTabOrigin));

async function closeSelfWindow() {
  try {
    const win = await ext.windows.getCurrent();
    if (win && win.id != null) {
      await ext.windows.remove(win.id);
      return;
    }
  } catch (_) {}
  window.close();
}

addBtn.addEventListener('click', async () => {
  setFeedback('');
  const wasPending = isPendingMode;
  const res = await send({
    type: 'POPUP_REGISTER',
    origin: originInput.value,
    token: tokenInput.value,
    allowlist: allowlistInput.value
  });
  if (res.ok) {
    tokenInput.value = '';
    allowlistInput.value = '';
    forceShowAddForm = false;
    isPendingMode = false;
    declineBtn.classList.add('hidden');
    setBanner('');
    setFeedback(`Registered ${res.site.origin} for 24h`);
    render(res.sites);
    if (wasPending) {
      setTimeout(() => closeSelfWindow(), 150);
    }
  } else {
    setFeedback(res.error || 'Registration failed', true);
  }
});

declineBtn.addEventListener('click', async () => {
  await send({ type: 'POPUP_DECLINE_PENDING' });
  await closeSelfWindow();
});

(async () => {
  const params = new URLSearchParams(window.location.search);
  const wantPending = params.get('pending') === '1';

  await detectCurrentTab();
  const sitesRes = await send({ type: 'POPUP_GET_SITES' });
  const sites = sitesRes.ok ? sitesRes.sites : {};

  if (wantPending) {
    const pRes = await send({ type: 'POPUP_GET_PENDING' });
    if (pRes.ok && pRes.pending) {
      isPendingMode = true;
      declineBtn.classList.remove('hidden');
      originInput.value = pRes.pending.origin;
      tokenInput.value = pRes.pending.token || '';
      allowlistInput.value = (pRes.pending.allowlist || []).join(', ');
      addCardTitle.textContent = pRes.pending.source === 'js' || pRes.pending.source === 'meta'
        ? 'Config Detected — Review & Approve'
        : 'Connection Request — Review & Approve';
      const targetDesc = pRes.pending.allowlist?.length
        ? pRes.pending.allowlist.join(', ')
        : 'ALL domains';
      const sourceDesc = pRes.pending.source === 'js'
        ? 'Auto-detected window.freedomJSConfig() on '
        : (pRes.pending.source === 'meta' ? 'Auto-detected <meta> config on ' : '');
      setBanner(sourceDesc
        ? `${sourceDesc}"${pRes.pending.origin}" (targets: ${targetDesc}). Review and click Approve or Decline.`
        : `"${pRes.pending.origin}" wants to connect (targets: ${targetDesc}). Review and click Approve below.`);
      render(sites);
      return;
    }
  }

  // Warn if user opened a local file:// page directly instead of http://localhost
  if (currentTabUrl && /^file:\/\//i.test(currentTabUrl)) {
    setBanner('Local file:// pages cannot be registered. Serve over http://localhost (e.g. python3 -m http.server 8123).');
    render(sites);
    return;
  }

  // Auto-detect window.freedomJSConfig() or <meta> tags on the active tab
  if (currentTabId != null && currentTabOrigin) {
    const probed = await send({ type: 'POPUP_PROBE_TAB', tabId: currentTabId });
    if (probed.ok && probed.found) {
      const existing = sites[currentTabOrigin];
      if (!existing) {
        originInput.value = currentTabOrigin;
        if (probed.token) tokenInput.value = probed.token;
        if (probed.allowlist?.length) allowlistInput.value = probed.allowlist.join(', ');
        setBanner(`Auto-detected freedomJS config from ${currentTabOrigin} — review target domains & click Approve.`);
      } else {
        const nextToken = probed.token || existing.token;
        const normAllow = list => (list || [])
          .map(s => String(s || '').trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0].split(':')[0].replace(/^\*\./, '').replace(/^\.+|\.+$/g, ''))
          .filter(Boolean)
          .sort()
          .join(',');
        const nextAllowStr = normAllow(probed.allowlist);
        const curAllowStr = normAllow(existing.allowlist);
        if (nextToken !== existing.token || nextAllowStr !== curAllowStr) {
          forceShowAddForm = true;
          originInput.value = currentTabOrigin;
          tokenInput.value = nextToken;
          allowlistInput.value = (probed.allowlist || []).join(', ');
          addCardTitle.textContent = 'Updated Config Detected — Review & Approve';
          setBanner(`New freedomJS config detected on ${currentTabOrigin} — review token/targets & click Approve to update.`);
        }
      }
    } else if (probed.error) {
      setBanner(`Could not auto-detect config on this tab (${probed.error}).`);
    }
  }

  render(sites);
})();
