const ext = globalThis.browser || globalThis.chrome;

const ONE_HOUR_MS = 60 * 60 * 1000;
const DEFAULT_TTL_MS = 24 * ONE_HOUR_MS;
const PENDING_TTL_MS = 2 * 60 * 1000;
const CONNECT_COOLDOWN_MS = 3000;
const DNR_RULE_ID_BASE = 1001;
const BRIDGE_SCRIPT_ID = 'freedomjs-bridge';
const ALARM_NAME = 'freedomjs-expire-check';

const DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/;

let lastConnectByOrigin = {};
let openApprovalWindowId = null;

function configFingerprint(token, allowlist) {
  return JSON.stringify({
    t: String(token || '').trim(),
    a: [...(Array.isArray(allowlist) ? allowlist : [])].sort()
  });
}

async function getDismissedMap() {
  const data = await ext.storage.local.get('dismissedAutoDetect');
  return data.dismissedAutoDetect || {};
}

async function markAutoDetectDismissed(origin, fp) {
  if (!origin || !fp) return;
  const map = await getDismissedMap();
  map[origin] = { fp, at: Date.now() };
  await ext.storage.local.set({ dismissedAutoDetect: map }).catch(() => {});
}

async function clearAutoDetectDismissed(origin) {
  if (!origin) return;
  const map = await getDismissedMap();
  if (origin in map) {
    delete map[origin];
    await ext.storage.local.set({ dismissedAutoDetect: map }).catch(() => {});
  }
}

async function isAutoDetectDismissed(origin, fp) {
  const map = await getDismissedMap();
  return Boolean(map[origin] && map[origin].fp === fp);
}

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

function normalizeAllowlist(raw) {
  if (!raw) return [];
  const items = Array.isArray(raw)
    ? raw
    : String(raw).split(/[\s,;]+/);

  const out = [];
  const seen = new Set();
  for (const item of items) {
    let s = String(item || '').trim().toLowerCase();
    if (!s) continue;
    s = s.replace(/^https?:\/\//, '');
    s = s.split('/')[0].split('?')[0].split('#')[0];
    s = s.split(':')[0];
    s = s.replace(/^\*\./, '').replace(/^\.+/, '').replace(/\.+$/, '');
    if (!s) continue;
    if (!DOMAIN_RE.test(s)) {
      throw new Error(`Invalid allowlist domain: "${item}"`);
    }
    if (!seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  return out;
}

function isTargetAllowed(urlStr, allowlist) {
  if (!allowlist || allowlist.length === 0) return true;
  try {
    const u = new URL(urlStr);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    return allowlist.some(d => host === d || host.endsWith('.' + d));
  } catch (_) {
    return false;
  }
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
  const allowlist = normalizeAllowlist(parsed.allowlist);
  return { origin, hostname, token: parsed.token.trim(), allowlist };
}

function isSiteActive(site, now = Date.now()) {
  return Boolean(site && !site.disabled && site.expiresAt > now);
}

async function syncActiveSites() {
  const sites = await getSites();
  const now = Date.now();
  const active = Object.values(sites).filter(s => isSiteActive(s, now));

  // 1. Per-site scoped header-stripping rules
  const existingRules = await ext.declarativeNetRequest.getDynamicRules();
  const removeRuleIds = existingRules.map(r => r.id);

  const addRules = active.map((site, idx) => {
    const allowlist = Array.isArray(site.allowlist) ? site.allowlist : [];
    const initiatorDomains = [...new Set([site.hostname, ...allowlist])];
    const condition = {
      initiatorDomains,
      resourceTypes: ['sub_frame']
    };
    if (allowlist.length > 0) {
      condition.requestDomains = allowlist;
    }
    return {
      id: DNR_RULE_ID_BASE + idx,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        responseHeaders: [
          { header: 'x-frame-options', operation: 'remove' },
          { header: 'content-security-policy', operation: 'remove' },
          { header: 'content-security-policy-report-only', operation: 'remove' }
        ]
      },
      condition
    };
  });

  await ext.declarativeNetRequest.updateDynamicRules({
    removeRuleIds,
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
    const tabs = await ext.tabs.query({});
    for (const tab of tabs) {
      if (tab.id != null && tab.url && /^https?:\/\//i.test(tab.url) && new URL(tab.url).origin === origin) {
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

async function registerSite({ origin: rawOrigin, token: rawToken, allowlist: rawAllowlist }) {
  let info = parsePairingToken(rawToken);
  if (!info) {
    if (!rawToken || !rawToken.trim()) {
      throw new Error('Token is required');
    }
    const { origin, hostname } = normalizeOrigin(rawOrigin);
    const allowlist = normalizeAllowlist(rawAllowlist);
    info = { origin, hostname, token: rawToken.trim(), allowlist };
  } else if (rawAllowlist !== undefined && String(rawAllowlist).trim() !== '') {
    info.allowlist = normalizeAllowlist(rawAllowlist);
  }

  const now = Date.now();
  const sites = await getSites();
  sites[info.origin] = {
    origin: info.origin,
    hostname: info.hostname,
    token: info.token,
    allowlist: info.allowlist || [],
    disabled: false,
    createdAt: now,
    expiresAt: now + DEFAULT_TTL_MS
  };
  const pendingData = await ext.storage.local.get('pendingConnect');
  const pending = pendingData.pendingConnect;

  await saveSites(sites);
  await clearAutoDetectDismissed(info.origin);
  await ext.storage.local.remove('pendingConnect').catch(() => {});
  await syncActiveSites();
  await injectBridgeIntoOpenTabs(info.origin);

  if (pending && pending.origin === info.origin && typeof pending.tabId === 'number') {
    ext.tabs.sendMessage(pending.tabId, { channel: 'FREEDOMJS_CONNECT_COMPLETE', approved: true }).catch(() => {});
    if (openApprovalWindowId != null) {
      const wid = openApprovalWindowId;
      openApprovalWindowId = null;
      setTimeout(() => ext.windows.remove(wid).catch(() => {}), 150);
    }
  }
  return { ok: true, site: sites[info.origin], sites };
}

async function updateSiteAllowlist(origin, rawAllowlist) {
  const sites = await getSites();
  const entry = sites[origin];
  if (!entry) throw new Error('Website not found');

  entry.allowlist = normalizeAllowlist(rawAllowlist);
  await saveSites(sites);
  await syncActiveSites();
  return { ok: true, site: entry, sites };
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
  await clearAutoDetectDismissed(origin);
  await syncActiveSites();
  return { ok: true, sites };
}

// Executed in MAIN world of active tab ONLY when user clicks the freedomJS toolbar icon
function probeFreedomJSConfig() {
  try {
    // 1. JS hook: window.freedomJSConfig (function or plain object)
    const raw = window.freedomJSConfig;
    const cfg = typeof raw === 'function' ? raw() : raw;
    if (cfg && typeof cfg === 'object') {
      const token = typeof cfg.token === 'string' ? cfg.token.trim() : '';
      const allowlist = Array.isArray(cfg.allowlist)
        ? cfg.allowlist.map(x => String(x || '').trim()).filter(Boolean)
        : (typeof cfg.allowlist === 'string' ? cfg.allowlist.split(/[\s,;]+/).filter(Boolean) : []);
      if (token || allowlist.length > 0) {
        return { found: true, source: 'js', token, allowlist };
      }
    }

    // 2. Declarative HTML <meta> tags fallback
    let token = '';
    let allowlist = [];
    const jsonMeta = document.querySelector('meta[name="freedomjs-config"]');
    if (jsonMeta?.content) {
      try {
        const parsed = JSON.parse(jsonMeta.content);
        if (parsed && typeof parsed === 'object') {
          if (typeof parsed.token === 'string') token = parsed.token.trim();
          if (Array.isArray(parsed.allowlist)) allowlist = parsed.allowlist.map(x => String(x || '').trim()).filter(Boolean);
          else if (typeof parsed.allowlist === 'string') allowlist = parsed.allowlist.split(/[\s,;]+/).filter(Boolean);
        }
      } catch (_) {}
    }
    const tokMeta = document.querySelector('meta[name="freedomjs-token"]');
    if (!token && tokMeta?.content) token = tokMeta.content.trim();
    const allowMeta = document.querySelector('meta[name="freedomjs-allowlist"]');
    if (allowlist.length === 0 && allowMeta?.content) {
      allowlist = allowMeta.content.split(/[\s,;]+/).filter(Boolean);
    }
    if (token || allowlist.length > 0) {
      return { found: true, source: 'meta', token, allowlist };
    }
    return { found: false };
  } catch (_) {
    return { found: false };
  }
}

async function probeTabConfig(tabId) {
  try {
    const res = await ext.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: probeFreedomJSConfig
    });
    return (res && res[0] && res[0].result) || { found: false };
  } catch (mainErr) {
    // Fallback to isolated world (still discovers <meta> tags if MAIN world is unsupported)
    try {
      const res = await ext.scripting.executeScript({
        target: { tabId },
        func: probeFreedomJSConfig
      });
      return (res && res[0] && res[0].result) || { found: false };
    } catch (err) {
      return { found: false, error: (err || mainErr)?.message || 'Unable to inspect active tab' };
    }
  }
}

async function openApprovalModal({ origin, token, allowlist, tabId, source = 'connect' }) {
  const now = Date.now();
  await ext.storage.local.set({
    pendingConnect: { origin, token, allowlist, tabId, source, createdAt: now }
  });

  const popupUrl = ext.runtime.getURL(`popup.html?pending=1&t=${now}`);
  if (openApprovalWindowId != null) {
    try {
      await ext.windows.update(openApprovalWindowId, { focused: true });
      const tabs = await ext.tabs.query({ windowId: openApprovalWindowId });
      if (tabs[0]?.id != null) {
        await ext.tabs.update(tabs[0].id, { url: popupUrl });
      }
      return { ok: true, opened: true };
    } catch (_) {
      openApprovalWindowId = null;
    }
  }

  const win = await ext.windows.create({
    url: popupUrl,
    type: 'popup',
    width: 530,
    height: 600
  });
  openApprovalWindowId = win?.id ?? null;
  return { ok: true, opened: true };
}

async function handleConnectRequest(msg, sender) {
  if (!sender.tab || !sender.url) {
    return { ok: false, error: 'Invalid sender' };
  }
  const url = new URL(sender.url);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, error: 'Unsupported origin' };
  }
  const origin = url.origin;
  const now = Date.now();
  if (lastConnectByOrigin[origin] && now - lastConnectByOrigin[origin] < CONNECT_COOLDOWN_MS) {
    return { ok: false, error: 'Please wait a moment before requesting again' };
  }
  lastConnectByOrigin[origin] = now;

  const token = typeof msg.token === 'string' ? msg.token.trim() : '';
  const allowlist = normalizeAllowlist(msg.allowlist);
  await clearAutoDetectDismissed(origin);

  return openApprovalModal({ origin, token, allowlist, tabId: sender.tab.id, source: 'connect' });
}

async function autoProbeAndNotify(tabId, urlStr) {
  if (!urlStr || !/^https?:\/\//i.test(urlStr)) return;
  let origin;
  try {
    origin = new URL(urlStr).origin;
  } catch (_) {
    return;
  }

  let tab;
  try {
    tab = await ext.tabs.get(tabId);
  } catch (_) {
    return;
  }
  if (!tab || !tab.active) return;

  const probed = await probeTabConfig(tabId);
  if (!probed || !probed.found) return;

  const token = typeof probed.token === 'string' ? probed.token.trim() : '';
  if (!token) return;

  let allowlist = [];
  try {
    allowlist = normalizeAllowlist(probed.allowlist);
  } catch (_) {
    return;
  }

  const fp = configFingerprint(token, allowlist);
  const sites = await getSites();
  const existing = sites[origin];
  if (existing && configFingerprint(existing.token, existing.allowlist) === fp) {
    if (isSiteActive(existing) || existing.disabled) return;
  }

  if (await isAutoDetectDismissed(origin, fp)) return;

  const now = Date.now();
  if (lastConnectByOrigin[origin] && now - lastConnectByOrigin[origin] < CONNECT_COOLDOWN_MS) {
    return;
  }
  lastConnectByOrigin[origin] = now;

  await openApprovalModal({
    origin,
    token,
    allowlist,
    tabId,
    source: probed.source || 'auto'
  });
}

// Executed inside the target iframe's isolated world.
// STRICTLY WRITE-ONLY / BOOLEAN-RETURN: never returns page text, input values, or HTML.
async function runIframeAction(cmd) {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const d = document;
  const w = window;

  const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim();
  const isVisible = el => !!el && el.getClientRects().length > 0 && w.getComputedStyle(el).visibility !== 'hidden';
  const fireMouse = (el, types) => {
    for (const t of types) {
      el.dispatchEvent(new w.MouseEvent(t, { bubbles: true, cancelable: true, view: w }));
    }
  };
  const closePopups = () => {
    fireMouse(d.body, ['mousedown', 'mouseup', 'click']);
    d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    d.activeElement?.blur?.();
  };
  const setNativeValue = (el, val) => {
    el.focus?.();
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set;
    if (setter) setter.call(el, val);
    else el.value = val;
    el.dispatchEvent(new w.Event('input', { bubbles: true }));
    el.dispatchEvent(new w.Event('change', { bubbles: true }));
    let blurred = false;
    const onBlur = () => { blurred = true; };
    el.addEventListener('focusout', onBlur, { once: true });
    el.blur?.();
    el.removeEventListener('focusout', onBlur);
    if (!blurred) {
      el.dispatchEvent(new w.FocusEvent('blur', { bubbles: false }));
      el.dispatchEvent(new w.FocusEvent('focusout', { bubbles: true }));
    }
  };

  function resolveAll(spec) {
    let scope = d;
    if (spec.within) {
      scope = d.querySelector(spec.within);
      if (!scope) return [];
    }

    if (spec.labelText) {
      const needle = clean(spec.labelText).toLowerCase();
      // 1. Try <label> matching text
      const labels = [...scope.querySelectorAll('label')].filter(l => clean(l.textContent).toLowerCase().includes(needle));
      for (const l of labels) {
        if (l.control) return [l.control];
        const forId = l.getAttribute('for');
        if (forId) {
          const target = d.getElementById(forId);
          if (target) return [target];
        }
        const nested = l.querySelector(spec.selector || 'input, textarea, select, [role="combobox"], [role="textbox"]');
        if (nested) return [nested];
      }
      // 2. Try <fieldset><legend> matching text
      const fieldsets = [...scope.querySelectorAll('fieldset')].filter(fs => {
        const leg = fs.querySelector('legend');
        return leg && clean(leg.textContent).toLowerCase().includes(needle);
      });
      if (fieldsets.length > 0) {
        scope = fieldsets[0];
      }
    }

    let nodes = spec.selector ? [...scope.querySelectorAll(spec.selector)] : [];
    if (spec.text) {
      const needle = clean(spec.text).toLowerCase();
      if (!spec.selector) {
        nodes = [...scope.querySelectorAll('button, a, [role="button"], [role="option"], label, span, div, li, p, h1, h2, h3, h4')];
      }
      nodes = nodes.filter(n => clean(n.textContent).toLowerCase().includes(needle));
    }
    if (spec.visible) {
      nodes = nodes.filter(isVisible);
    }
    return nodes;
  }

  function resolveOne(spec) {
    const nodes = resolveAll(spec);
    if (nodes.length === 0) return null;
    const idx = typeof spec.index === 'number' && spec.index >= 0 ? spec.index : 0;
    return nodes[idx] || null;
  }

  const action = cmd.action;

  // 1. exists
  if (action === 'exists') {
    const el = resolveOne(cmd);
    return { ok: true, exists: Boolean(el) };
  }

  // 2. waitFor
  if (action === 'waitFor') {
    const timeoutMs = Math.min(Math.max(Number(cmd.timeoutMs) || 5000, 100), 30000);
    const gone = Boolean(cmd.gone);
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const exists = Boolean(resolveOne(cmd));
      if (gone ? !exists : exists) {
        return { ok: true, found: !gone };
      }
      await sleep(100);
    }
    return { ok: false, found: false };
  }

  // 3. fill (alias: type)
  if (action === 'fill' || action === 'type') {
    const el = resolveOne(cmd);
    if (!el) return { ok: false };
    const val = String(cmd.value ?? cmd.text ?? '');

    // Known third-party widget hooks (from scan-widgets.js)
    if (el._flatpickr) { el._flatpickr.setDate(val, true); return { ok: true }; }
    if (el.tomselect) { el.tomselect.setValue(val); return { ok: true }; }
    if (el.__tagify) { el.__tagify.addTags(val); return { ok: true }; }
    const quill = el.closest?.('.ql-container')?.__quill;
    if (quill) { quill.setText(val); return { ok: true }; }

    if (el.isContentEditable) {
      el.focus();
      el.textContent = cmd.append ? (el.textContent || '') + val : val;
      el.dispatchEvent(new w.Event('input', { bubbles: true }));
      el.dispatchEvent(new w.Event('change', { bubbles: true }));
      return { ok: true };
    }

    const delay = typeof cmd.delay === 'number' ? cmd.delay : 0;
    if (delay > 0) {
      el.focus?.();
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set;
      const setRaw = v => (setter ? setter.call(el, v) : (el.value = v));
      let cur = cmd.append ? String(el.value || '') : '';
      if (!cmd.append) setRaw('');
      for (const ch of val) {
        el.dispatchEvent(new w.KeyboardEvent('keydown', { key: ch, bubbles: true }));
        cur += ch;
        setRaw(cur);
        el.dispatchEvent(new w.InputEvent('input', { bubbles: true, data: ch, inputType: 'insertText' }));
        el.dispatchEvent(new w.KeyboardEvent('keyup', { key: ch, bubbles: true }));
        await sleep(delay);
      }
      el.dispatchEvent(new w.Event('change', { bubbles: true }));
      return { ok: true };
    }

    const finalVal = cmd.append ? String(el.value || '') + val : val;
    setNativeValue(el, finalVal);
    return { ok: true };
  }

  // 4. select
  if (action === 'select') {
    const el = resolveOne(cmd);
    if (!el || el.tagName !== 'SELECT') return { ok: false };
    const wantVal = cmd.value != null ? String(cmd.value) : null;
    const wantLabel = cmd.label != null ? clean(cmd.label).toLowerCase() : null;
    const opt = [...el.options].find(o =>
      (wantVal !== null && o.value === wantVal) ||
      (wantLabel !== null && clean(o.textContent).toLowerCase() === wantLabel)
    ) || (wantLabel !== null
      ? [...el.options].find(o => clean(o.textContent).toLowerCase().includes(wantLabel))
      : null);
    if (!opt) return { ok: false };

    if (el.tomselect) {
      el.multiple ? el.tomselect.addItem(opt.value) : el.tomselect.setValue(opt.value);
      return { ok: true };
    }
    const choicesRoot = el.closest?.('.choices');
    if (choicesRoot) {
      const it = [...choicesRoot.querySelectorAll('[data-choice][data-value]')].find(x => x.dataset.value === opt.value);
      if (it) {
        fireMouse(it, ['mousedown', 'mouseup', 'click']);
        closePopups();
        return { ok: true };
      }
    }
    opt.selected = true;
    el.dispatchEvent(new w.Event('input', { bubbles: true }));
    el.dispatchEvent(new w.Event('change', { bubbles: true }));
    return { ok: true };
  }

  // 5. searchSelect (ARIA combobox / Workday / Select2)
  if (action === 'searchSelect') {
    const el = resolveOne(cmd);
    if (!el) return { ok: false };
    const query = String(cmd.value ?? cmd.text ?? '');
    if (!query.trim()) return { ok: false };

    const isBox = i => !!i && i.tagName === 'INPUT' && isVisible(i) && !i.readOnly &&
      !['hidden', 'checkbox', 'radio', 'button', 'submit'].includes(i.type);
    const popups = x => ((x.getAttribute('aria-controls') || '') + ' ' + (x.getAttribute('aria-owns') || ''))
      .split(/\s+/).filter(Boolean).map(id => d.getElementById(id)).filter(Boolean);

    const before = d.activeElement;
    const findBox = opened => {
      if (isBox(el)) return el;
      for (const p of [...popups(el), el.parentElement, ...d.querySelectorAll('.select2-container--open')]) {
        const i = p && [...p.querySelectorAll('input')].find(isBox);
        if (i) return i;
      }
      if (opened && d.activeElement !== before && isBox(d.activeElement)) return d.activeElement;
      return null;
    };

    const optSel = '[role="option"], .select2-results__option, [data-automation-id="promptOption"]';
    let box = findBox(false);
    if (!box && !popups(el).some(p => [...p.querySelectorAll(optSel)].some(isVisible))) {
      fireMouse(el, ['mousedown', 'mouseup', 'click']);
      await sleep(250);
      box = findBox(true);
    }

    if (box) {
      box.focus();
      const setter = Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(box, query);
      else box.value = query;
      box.dispatchEvent(new w.Event('input', { bubbles: true }));
      box.dispatchEvent(new w.KeyboardEvent('keyup', { key: query.slice(-1) || 'a', bubbles: true }));
      if (box.getAttribute('data-uxi-widget-type') === 'selectinput') {
        box.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      }
    }

    const norm = s => String(s || '').normalize('NFD').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const lev = (a, b) => {
      const m = a.length, n = b.length;
      const dp = Array.from({ length: m + 1 }, (_, i) => [i]);
      for (let j = 1; j <= n; j++) dp[0][j] = j;
      for (let i = 1; i <= m; i++) {
        for (let j = 1; j <= n; j++) {
          dp[i][j] = a[i - 1] === b[j - 1]
            ? dp[i - 1][j - 1]
            : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
        }
      }
      return dp[m][n];
    };

    const getOpts = () => {
      const lists = [...(box ? popups(box) : []), ...popups(el), ...d.querySelectorAll('.select2-container--open, [role="listbox"]')];
      const pool = lists.length
        ? lists.flatMap(l => [...l.querySelectorAll(optSel)])
        : [...d.querySelectorAll(optSel)];
      return [...new Set(pool)].filter(isVisible);
    };

    const timeoutMs = Math.min(Math.max(Number(cmd.timeoutMs) || 4000, 300), 15000);
    const end = Date.now() + timeoutMs;
    let lastCount = -1, stable = 0, options = [];
    while (Date.now() < end) {
      options = getOpts();
      if (options.length > 0 && options.length === lastCount) {
        if (++stable >= 2) break;
      } else {
        stable = 0;
        lastCount = options.length;
      }
      await sleep(150);
    }

    if (options.length === 0) return { ok: false };
    const qNorm = norm(query);
    let best = null, bestScore = Infinity;
    for (const o of options) {
      const oNorm = norm(o.textContent);
      if (!oNorm) continue;
      let score = oNorm === qNorm ? 0 : (oNorm.includes(qNorm) || qNorm.includes(oNorm) ? 0.5 : lev(qNorm, oNorm) / Math.max(qNorm.length, oNorm.length, 1) * 5);
      if (score < bestScore) { bestScore = score; best = o; }
    }
    if (!best) return { ok: false };
    const leaf = best.querySelector('[data-automation-id="promptLeafNode"]') || best;
    fireMouse(leaf, ['mousedown', 'mouseup', 'click']);
    await sleep(100);
    closePopups();
    return { ok: true };
  }

  // 6. click
  if (action === 'click') {
    if (cmd.clickAll) {
      const nodes = resolveAll(cmd);
      if (nodes.length === 0) return { ok: false };
      const delay = typeof cmd.delay === 'number' ? cmd.delay : 200;
      for (const n of nodes) {
        n.scrollIntoView?.({ block: 'center', inline: 'nearest' });
        if (n instanceof w.HTMLElement) n.click();
        else fireMouse(n, ['mousedown', 'mouseup', 'click']);
        if (delay > 0) await sleep(delay);
      }
      return { ok: true };
    }
    const el = resolveOne(cmd);
    if (!el) return { ok: false };
    el.scrollIntoView?.({ block: 'center', inline: 'nearest' });
    el.focus?.();
    if (el instanceof w.HTMLElement && !cmd.synthetic) el.click();
    else fireMouse(el, ['mousedown', 'mouseup', 'click']);
    return { ok: true };
  }

  // 7. check (checkbox / radio)
  if (action === 'check') {
    const el = resolveOne(cmd);
    if (!el) return { ok: false };
    const want = cmd.checked !== undefined ? Boolean(cmd.checked) : true;
    const isChecked = () => (typeof el.checked === 'boolean' ? el.checked : el.getAttribute('aria-checked') === 'true');
    if (isChecked() === want) return { ok: true };
    el.scrollIntoView?.({ block: 'center', inline: 'nearest' });
    el.click?.();
    if (isChecked() !== want && el.id) {
      const lbl = d.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (lbl) lbl.click();
    }
    return { ok: isChecked() === want };
  }

  // 8. pressKey
  if (action === 'pressKey') {
    const el = (cmd.selector || cmd.labelText || cmd.text) ? resolveOne(cmd) : (d.activeElement || d.body);
    if (!el) return { ok: false };
    const key = String(cmd.key || 'Enter');
    el.focus?.();
    el.dispatchEvent(new w.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    el.dispatchEvent(new w.KeyboardEvent('keypress', { key, bubbles: true, cancelable: true }));
    el.dispatchEvent(new w.KeyboardEvent('keyup', { key, bubbles: true, cancelable: true }));
    if (key === 'Enter' && el.form) {
      el.form.requestSubmit ? el.form.requestSubmit() : el.form.submit();
    }
    return { ok: true };
  }

  // 9. submit
  if (action === 'submit') {
    const el = resolveOne(cmd);
    if (!el) return { ok: false };
    const form = el.tagName === 'FORM' ? el : el.form;
    if (!form) return { ok: false };
    form.requestSubmit ? form.requestSubmit() : form.submit();
    return { ok: true };
  }

  // 10. setSlider
  if (action === 'setSlider') {
    const el = resolveOne(cmd);
    if (!el) return { ok: false };
    const targetVal = Number(cmd.value);
    if (Number.isNaN(targetVal)) return { ok: false };
    const noUi = el.closest?.('.noUi-target');
    if (noUi?.noUiSlider) { noUi.noUiSlider.set(targetVal); return { ok: true }; }
    if (el.tagName === 'INPUT' && el.type === 'range') {
      setNativeValue(el, String(targetVal));
      return { ok: true };
    }
    for (let i = 0; i < 500; i++) {
      const cur = Number(el.getAttribute('aria-valuenow'));
      if (Number.isNaN(cur) || cur === targetVal) break;
      el.dispatchEvent(new w.KeyboardEvent('keydown', { key: cur < targetVal ? 'ArrowRight' : 'ArrowLeft', bubbles: true }));
    }
    return { ok: true };
  }

  // 11. upload (DataTransfer File injection from main-site base64 payload)
  if (action === 'upload') {
    let input = resolveOne(cmd);
    if (input && (input.tagName !== 'INPUT' || input.type !== 'file')) {
      let cur = input, hops = 0;
      while (cur && hops++ < 6) {
        const fi = cur.querySelector && cur.querySelector('input[type="file"]');
        if (fi) { input = fi; break; }
        cur = cur.parentElement;
      }
    }
    if (!input || input.tagName !== 'INPUT' || input.type !== 'file') return { ok: false };
    if (typeof cmd.base64 !== 'string' || !cmd.base64.trim()) return { ok: false };
    const bin = atob(cmd.base64.replace(/\s+/g, ''));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const mime = String(cmd.mimeType || 'application/pdf');
    const name = String(cmd.filename || 'upload.pdf');
    const blob = new Blob([bytes], { type: mime });
    const file = new File([blob], name, { type: mime });
    const dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    input.dispatchEvent(new w.Event('input', { bubbles: true }));
    input.dispatchEvent(new w.Event('change', { bubbles: true }));
    return { ok: input.files.length > 0 };
  }

  // 12. verify (boolean-only assertion — never returns actual text/value)
  if (action === 'verify') {
    const el = resolveOne(cmd);
    if (!el) return { ok: true, matched: false };
    if (cmd.checked !== undefined) {
      const actual = typeof el.checked === 'boolean' ? el.checked : el.getAttribute('aria-checked') === 'true';
      return { ok: true, matched: actual === Boolean(cmd.checked) };
    }
    if (cmd.hasFiles) {
      return { ok: true, matched: Boolean(el.files && el.files.length > 0) };
    }
    const expected = clean(cmd.expected ?? cmd.value ?? cmd.text ?? '');
    const actual = clean(
      el.tagName === 'SELECT'
        ? (el.selectedOptions?.[0]?.value || el.selectedOptions?.[0]?.textContent || '')
        : ('value' in el && el.value !== undefined && el.tagName !== 'BUTTON' ? el.value : el.textContent)
    );
    if (actual === expected) return { ok: true, matched: true };
    // Digits-only fallback for masked phones/numbers
    const da = actual.replace(/[^0-9]/g, ''), de = expected.replace(/[^0-9]/g, '');
    if (de && !/[a-z]/i.test(expected) && da === de) return { ok: true, matched: true };
    return { ok: true, matched: false };
  }

  // 13. scroll
  if (action === 'scroll') {
    const el = resolveOne(cmd);
    if (!el) return { ok: false };
    el.scrollIntoView?.({ block: cmd.block || 'center', inline: 'nearest' });
    return { ok: true };
  }

  return { ok: false, error: `Action not allowed: ${action}` };
}

async function authenticateSender(msg, sender) {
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
  return { ok: true, senderOrigin, entry };
}

async function handlePageRequest(msg, sender) {
  const auth = await authenticateSender(msg, sender);
  if (!auth.ok) return auth;
  const { senderOrigin, entry } = auth;
  const allowlist = Array.isArray(entry.allowlist) ? entry.allowlist : [];

  if (msg.command === 'PING') {
    return {
      ok: true,
      connected: true,
      origin: senderOrigin,
      expiresAt: entry.expiresAt,
      allowlist
    };
  }

  if (msg.command === 'LIST_FRAMES') {
    const frames = await ext.webNavigation.getAllFrames({ tabId: sender.tab.id });
    const subframes = (frames || []).filter(
      f => f.frameId !== 0 && f.url && f.url !== 'about:blank' && isTargetAllowed(f.url, allowlist)
    );
    const result = [];
    for (const f of subframes) {
      let name = '';
      try {
        const r = await ext.scripting.executeScript({
          target: { tabId: sender.tab.id, frameIds: [f.frameId] },
          func: () => window.name || ''
        });
        name = (r && r[0] && typeof r[0].result === 'string') ? r[0].result : '';
      } catch (_) {
        name = '';
      }
      let host = '';
      try { host = new URL(f.url).hostname; } catch (_) {}
      result.push({
        frameId: f.frameId,
        parentFrameId: f.parentFrameId,
        name,
        host
      });
    }
    return { ok: true, frames: result };
  }

  if (msg.command === 'IFRAME_ACTION') {
    const frames = await ext.webNavigation.getAllFrames({ tabId: sender.tab.id });
    const subframes = (frames || []).filter(f => f.frameId !== 0 && f.url && f.url !== 'about:blank');

    let target = null;
    if (typeof msg.frameId === 'number') {
      target = subframes.find(f => f.frameId === msg.frameId) || null;
    } else if (msg.iframeUrl) {
      target = subframes.find(f => f.url.includes(msg.iframeUrl)) || null;
    } else if (typeof msg.frameIndex === 'number' && msg.frameIndex >= 0) {
      target = subframes[msg.frameIndex] || null;
    } else {
      target = subframes[0] || null;
    }

    if (!target) {
      return { ok: false, error: 'Target iframe not found or not loaded yet' };
    }

    if (!isTargetAllowed(target.url, allowlist)) {
      return { ok: false, error: 'Target domain is not in allowlist for this website' };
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

  if (msg.channel === 'FREEDOMJS_CONNECT') {
    return handleConnectRequest(msg, sender);
  }

  if (msg.channel === 'FREEDOMJS_CONFIG_READY') {
    if (sender.tab?.id != null && sender.url) {
      await autoProbeAndNotify(sender.tab.id, sender.url);
    }
    return { ok: true };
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
  if (msg.type === 'POPUP_PROBE_TAB') {
    if (typeof msg.tabId !== 'number') return { ok: false, found: false };
    const probed = await probeTabConfig(msg.tabId);
    return { ok: true, ...probed };
  }
  if (msg.type === 'POPUP_GET_PENDING') {
    const data = await ext.storage.local.get('pendingConnect');
    const p = data.pendingConnect;
    if (!p || Date.now() - p.createdAt > PENDING_TTL_MS) {
      await ext.storage.local.remove('pendingConnect').catch(() => {});
      return { ok: true, pending: null };
    }
    return { ok: true, pending: p };
  }
  if (msg.type === 'POPUP_DECLINE_PENDING') {
    const data = await ext.storage.local.get('pendingConnect');
    const p = data.pendingConnect;
    await ext.storage.local.remove('pendingConnect').catch(() => {});
    if (p && p.origin) {
      await markAutoDetectDismissed(p.origin, configFingerprint(p.token, p.allowlist));
    }
    if (p && typeof p.tabId === 'number') {
      ext.tabs.sendMessage(p.tabId, { channel: 'FREEDOMJS_CONNECT_COMPLETE', approved: false }).catch(() => {});
    }
    if (openApprovalWindowId != null) {
      const wid = openApprovalWindowId;
      openApprovalWindowId = null;
      setTimeout(() => ext.windows.remove(wid).catch(() => {}), 50);
    }
    return { ok: true };
  }
  if (msg.type === 'POPUP_CLEAR_PENDING') {
    await ext.storage.local.remove('pendingConnect').catch(() => {});
    return { ok: true };
  }
  if (msg.type === 'POPUP_REGISTER') {
    return registerSite(msg);
  }
  if (msg.type === 'POPUP_UPDATE_ALLOWLIST') {
    return updateSiteAllowlist(msg.origin, msg.allowlist);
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

ext.windows?.onRemoved?.addListener(async winId => {
  if (winId === openApprovalWindowId) {
    openApprovalWindowId = null;
    try {
      const data = await ext.storage.local.get('pendingConnect');
      const p = data.pendingConnect;
      if (p && p.origin) {
        await markAutoDetectDismissed(p.origin, configFingerprint(p.token, p.allowlist));
        await ext.storage.local.remove('pendingConnect').catch(() => {});
        if (typeof p.tabId === 'number') {
          ext.tabs.sendMessage(p.tabId, { channel: 'FREEDOMJS_CONNECT_COMPLETE', approved: false }).catch(() => {});
        }
      }
    } catch (_) {}
  }
});

ext.webNavigation?.onCompleted?.addListener(details => {
  if (details.frameId !== 0) return;
  autoProbeAndNotify(details.tabId, details.url).catch(() => {});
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
