const ext = globalThis.browser || globalThis.chrome;

const ONE_HOUR_MS = 60 * 60 * 1000;
const DEFAULT_TTL_MS = 24 * ONE_HOUR_MS;
const DNR_RULE_ID = 1001;
const BRIDGE_SCRIPT_ID = 'freedomjs-bridge';
const ALARM_NAME = 'freedomjs-expire-check';

async function getSites() {
  const data = await ext.storage.local.get('sites');
  return data.sites || {};
}

async function saveSites(sites) {
  await ext.storage.local.set({ sites });
}

function originToMatchPattern(origin) {
  const u = new URL(origin);
  // WebExtension match patterns forbid explicit port numbers
  return `${u.protocol}//${u.hostname}/*`;
}

function normalizeOrigin(rawOrigin) {
  let val = (rawOrigin || '').trim();
  if (!val) throw new Error('Website domain/origin is required');
  if (!/^https?:\/\//i.test(val)) {
    val = 'https://' + val;
  }
  const url = new URL(val);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Origin must use http:// or https://');
  }
  return { origin: url.origin, hostname: url.hostname };
}

function parsePairingToken(raw) {
  const trimmed = (raw || '').trim();
  if (!trimmed.startsWith('fjs_')) return null;
  const b64 = trimmed.slice(4).replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4 ? '='.repeat(4 - (b64.length % 4)) : '';
  const parsed = JSON.parse(atob(b64 + pad));
  if (!parsed || typeof parsed.origin !== 'string' || typeof parsed.token !== 'string' || !parsed.token.trim()) {
    throw new Error('Invalid pairing token format');
  }
  const { origin, hostname } = normalizeOrigin(parsed.origin);
  return { origin, hostname, token: parsed.token.trim() };
}

function isSiteActive(site, now = Date.now()) {
  return Boolean(site && !site.disabled && site.expiresAt > now);
}

async function syncActiveSites() {
  const sites = await getSites();
  const now = Date.now();
  const active = Object.values(sites).filter(s => isSiteActive(s, now));

  // 1. Update scoped header-stripping rule (only for active registered initiator domains)
  const addRules = [];
  if (active.length > 0) {
    const initiatorDomains = [...new Set(active.map(s => s.hostname))];
    addRules.push({
      id: DNR_RULE_ID,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        responseHeaders: [
          { header: 'x-frame-options', operation: 'remove' },
          { header: 'content-security-policy', operation: 'remove' },
          { header: 'content-security-policy-report-only', operation: 'remove' }
        ]
      },
      condition: {
        initiatorDomains,
        resourceTypes: ['sub_frame']
      }
    });
  }

  await ext.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: [DNR_RULE_ID],
    addRules
  });

  // 2. Register bridge content script ONLY on active registered origins
  try {
    await ext.scripting.unregisterContentScripts({ ids: [BRIDGE_SCRIPT_ID] });
  } catch (_) {
    // Not registered yet
  }

  if (active.length > 0) {
    const matches = [...new Set(active.map(s => originToMatchPattern(s.origin)))];
    await ext.scripting.registerContentScripts([
      {
        id: BRIDGE_SCRIPT_ID,
        matches,
        js: ['bridge.js'],
        runAt: 'document_start',
        persistAcrossSessions: true
      }
    ]);
  }
}

async function injectBridgeIntoOpenTabs(origin) {
  try {
    const tabs = await ext.tabs.query({ url: originToMatchPattern(origin) });
    for (const tab of tabs) {
      if (tab.id != null && tab.url && new URL(tab.url).origin === origin) {
        await ext.scripting.executeScript({
          target: { tabId: tab.id },
          files: ['bridge.js']
        }).catch(() => {});
      }
    }
  } catch (_) {
    // Ignore tab query errors
  }
}

async function registerSite({ origin: rawOrigin, token: rawToken }) {
  let info = parsePairingToken(rawToken);
  if (!info) {
    if (!rawToken || !rawToken.trim()) {
      throw new Error('Token is required');
    }
    const { origin, hostname } = normalizeOrigin(rawOrigin);
    info = { origin, hostname, token: rawToken.trim() };
  }

  const now = Date.now();
  const sites = await getSites();
  sites[info.origin] = {
    origin: info.origin,
    hostname: info.hostname,
    token: info.token,
    disabled: false,
    createdAt: now,
    expiresAt: now + DEFAULT_TTL_MS
  };
  await saveSites(sites);
  await syncActiveSites();
  await injectBridgeIntoOpenTabs(info.origin);
  return { ok: true, site: sites[info.origin], sites };
}

async function extendSite(origin, addMs = DEFAULT_TTL_MS) {
  const sites = await getSites();
  const entry = sites[origin];
  if (!entry) throw new Error('Website not found');

  const base = Math.max(entry.expiresAt, Date.now());
  entry.expiresAt = base + addMs;
  entry.disabled = false;
  await saveSites(sites);
  await syncActiveSites();
  await injectBridgeIntoOpenTabs(origin);
  return { ok: true, site: entry, sites };
}

async function toggleDisableSite(origin) {
  const sites = await getSites();
  const entry = sites[origin];
  if (!entry) throw new Error('Website not found');

  entry.disabled = !entry.disabled;
  await saveSites(sites);
  await syncActiveSites();
  if (!entry.disabled && entry.expiresAt > Date.now()) {
    await injectBridgeIntoOpenTabs(origin);
  }
  return { ok: true, site: entry, sites };
}

async function removeSite(origin) {
  const sites = await getSites();
  delete sites[origin];
  await saveSites(sites);
  await syncActiveSites();
  return { ok: true, sites };
}

// Executed inside the target iframe's isolated world
async function runIframeAction(cmd) {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const action = cmd.action;

  if (action === 'type') {
    const el = document.querySelector(cmd.selector);
    if (!el) return { ok: false, error: `Element not found: ${cmd.selector}` };
    el.focus();
    if (!cmd.append) el.value = '';
    const text = String(cmd.text ?? '');
    const delay = typeof cmd.delay === 'number' ? cmd.delay : 35;
    for (const ch of text) {
      el.dispatchEvent(new KeyboardEvent('keydown', { key: ch, bubbles: true }));
      el.value += ch;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, data: ch, inputType: 'insertText' }));
      el.dispatchEvent(new KeyboardEvent('keyup', { key: ch, bubbles: true }));
      if (delay > 0) await sleep(delay);
    }
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, value: el.value };
  }

  if (action === 'click') {
    const el = document.querySelector(cmd.selector);
    if (!el) return { ok: false, error: `Element not found: ${cmd.selector}` };
    el.focus();
    el.click();
    return { ok: true, clicked: true };
  }

  if (action === 'pressKey') {
    const el = cmd.selector ? document.querySelector(cmd.selector) : document.activeElement || document.body;
    if (!el) return { ok: false, error: `Element not found: ${cmd.selector}` };
    const key = cmd.key || 'Enter';
    el.focus();
    el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    el.dispatchEvent(new KeyboardEvent('keypress', { key, bubbles: true, cancelable: true }));
    el.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true, cancelable: true }));
    if (key === 'Enter' && el.form) {
      el.form.requestSubmit ? el.form.requestSubmit() : el.form.submit();
    }
    return { ok: true, key };
  }

  if (action === 'submit') {
    const el = document.querySelector(cmd.selector);
    if (!el) return { ok: false, error: `Element not found: ${cmd.selector}` };
    const form = el.tagName === 'FORM' ? el : el.form;
    if (!form) return { ok: false, error: 'No form associated with element' };
    form.requestSubmit ? form.requestSubmit() : form.submit();
    return { ok: true, submitted: true };
  }

  if (action === 'read') {
    const el = cmd.selector ? document.querySelector(cmd.selector) : document.body;
    if (!el) return { ok: false, error: `Element not found: ${cmd.selector}` };
    return {
      ok: true,
      text: el.innerText ?? el.textContent ?? '',
      value: 'value' in el ? el.value : undefined,
      title: document.title,
      url: location.href
    };
  }

  if (action === 'query') {
    const nodes = [...document.querySelectorAll(cmd.selector)];
    return {
      ok: true,
      count: nodes.length,
      items: nodes.slice(0, 20).map(n => ({
        tag: n.tagName.toLowerCase(),
        id: n.id || null,
        name: n.getAttribute('name'),
        text: (n.innerText || n.textContent || '').trim().slice(0, 120)
      }))
    };
  }

  return { ok: false, error: `Unknown action: ${action}` };
}

async function handlePageRequest(msg, sender) {
  if (!sender.tab || !sender.url) {
    return { ok: false, error: 'Invalid sender context' };
  }

  const senderOrigin = new URL(sender.url).origin;
  const sites = await getSites();
  const entry = sites[senderOrigin];

  if (!entry) {
    return { ok: false, error: `Origin ${senderOrigin} is not registered in freedomJS` };
  }
  if (entry.disabled) {
    return { ok: false, error: 'Website is disabled in freedomJS.' };
  }
  if (entry.token !== msg.token) {
    return { ok: false, error: 'Invalid freedomJS token for this website' };
  }
  if (entry.expiresAt <= Date.now()) {
    await syncActiveSites();
    return { ok: false, error: 'Token expired. Open freedomJS to add time.' };
  }

  if (msg.command === 'PING') {
    return {
      ok: true,
      connected: true,
      origin: senderOrigin,
      expiresAt: entry.expiresAt
    };
  }

  if (msg.command === 'IFRAME_ACTION') {
    const frames = await ext.webNavigation.getAllFrames({ tabId: sender.tab.id });
    const subframes = (frames || []).filter(f => f.frameId !== 0 && f.url && f.url !== 'about:blank');

    let target = null;
    if (msg.iframeUrl) {
      target = subframes.find(f => f.url.includes(msg.iframeUrl));
    } else {
      target = subframes[0] || null;
    }

    if (!target) {
      return { ok: false, error: 'Target iframe not found or not loaded yet' };
    }

    const results = await ext.scripting.executeScript({
      target: { tabId: sender.tab.id, frameIds: [target.frameId] },
      func: runIframeAction,
      args: [msg]
    });

    const first = results && results[0] ? results[0].result : null;
    return first || { ok: false, error: 'No result returned from iframe' };
  }

  return { ok: false, error: `Unknown command: ${msg.command}` };
}

async function handleMessage(msg, sender) {
  if (!msg || typeof msg !== 'object') return { ok: false, error: 'Empty message' };

  if (msg.channel === 'FREEDOMJS_REQ') {
    return handlePageRequest(msg, sender);
  }

  // Popup-only messages (must come from this extension's own pages, never a web page)
  const extPrefix = ext.runtime.getURL('');
  if (!sender.url || !sender.url.startsWith(extPrefix)) {
    return { ok: false, error: 'Forbidden' };
  }

  if (msg.type === 'POPUP_GET_SITES') {
    await syncActiveSites();
    const sites = await getSites();
    return { ok: true, sites };
  }
  if (msg.type === 'POPUP_REGISTER') {
    return registerSite(msg);
  }
  if (msg.type === 'POPUP_EXTEND') {
    const hours = typeof msg.hours === 'number' && msg.hours > 0 ? msg.hours : 24;
    return extendSite(msg.origin, hours * ONE_HOUR_MS);
  }
  if (msg.type === 'POPUP_TOGGLE_DISABLE') {
    return toggleDisableSite(msg.origin);
  }
  if (msg.type === 'POPUP_REMOVE') {
    return removeSite(msg.origin);
  }

  return { ok: false, error: 'Unknown message type' };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handleMessage(msg, sender)
    .then(sendResponse)
    .catch(err => sendResponse({ ok: false, error: err?.message || String(err) }));
  return true;
});

ext.runtime.onInstalled.addListener(async () => {
  await ext.alarms.create(ALARM_NAME, { periodInMinutes: 5 });
  await syncActiveSites();
});

ext.runtime.onStartup.addListener(async () => {
  await ext.alarms.create(ALARM_NAME, { periodInMinutes: 5 });
  await syncActiveSites();
});

ext.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === ALARM_NAME) {
    syncActiveSites();
  }
});
