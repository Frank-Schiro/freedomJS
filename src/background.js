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
let activeAllowlistCache = []; // flat list of normalized domains from active sites (non-empty allowlists)
let activeAllowlistLoaded = false;
const cookieRewriteInFlight = new Set();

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

  // Refresh allowlist cache for SameSite cookie relaxation (only domains explicitly allowlisted)
  activeAllowlistCache = [...new Set(
    active.flatMap(s => (Array.isArray(s.allowlist) ? s.allowlist : []))
  )];
  activeAllowlistLoaded = true;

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
      // 1. Try <label> matching text (collect all unique matches for count & index pagination)
      const labels = [...scope.querySelectorAll('label')].filter(l => clean(l.textContent).toLowerCase().includes(needle));
      const matched = [];
      for (const l of labels) {
        let target = l.control || null;
        if (!target) {
          const forId = l.getAttribute('for');
          if (forId) target = d.getElementById(forId);
        }
        if (!target) {
          target = l.querySelector(spec.selector || 'input, textarea, select, [role="combobox"], [role="textbox"]');
        }
        if (target && (!spec.selector || target.matches(spec.selector)) && (!spec.visible || isVisible(target))) {
          if (!matched.includes(target)) matched.push(target);
        }
      }
      if (matched.length > 0) {
        return matched;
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

  // 1. exists (returns boolean existence at index + total match count for pagination/ambiguity checks)
  if (action === 'exists') {
    const nodes = resolveAll(cmd);
    const idx = typeof cmd.index === 'number' && cmd.index >= 0 ? cmd.index : 0;
    return { ok: true, exists: Boolean(nodes[idx]), count: nodes.length };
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
    const KEY_CODES = {
      Enter: 13, Tab: 9, Escape: 27, Backspace: 8, Space: 32, ' ': 32,
      ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46
    };
    const keyCode = KEY_CODES[key] || (key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0);
    const evInit = { key, code: key === ' ' ? 'Space' : key, keyCode, which: keyCode, bubbles: true, cancelable: true };
    el.focus?.();
    const kdOk = el.dispatchEvent(new w.KeyboardEvent('keydown', evInit));
    el.dispatchEvent(new w.KeyboardEvent('keypress', evInit));
    el.dispatchEvent(new w.KeyboardEvent('keyup', evInit));
    if (key === 'Enter' && kdOk && el.form && !cmd.noSubmit) {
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

// Executed inside the target iframe's isolated world.
// Static, bundled CAPTCHA detectors ported from website-workflows/scriptus/captcha_watcher.py.
// STRICTLY BOOLEAN + STATIC PROVIDER ENUM — never returns token values, page text, or HTML.
function detectCaptchaInFrame(customSelector) {
  const frameHidden = window.innerWidth === 0 || window.innerHeight === 0;

  const isVisibleEl = el => {
    if (!el) return false;
    const s = getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden' || parseFloat(s.opacity) === 0) {
      return false;
    }
    if (frameHidden) {
      // Host page hid the iframe (display:none / 0x0); skip known off-screen placeholders.
      const src = (el.src || '').toLowerCase();
      const title = (el.title || '').toLowerCase();
      if (src.includes('#frame=challenge') || src.includes('size=invisible') || title.includes('badge')) {
        return false;
      }
      return true;
    }
    const r = el.getBoundingClientRect();
    if (r.width < 50 || r.height < 50 || r.bottom <= 0 || r.right <= 0) return false;
    if (typeof el.checkVisibility === 'function') {
      return el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    }
    return true;
  };

  const detectors = [
    {
      provider: 'hcaptcha',
      selector: 'iframe[src*="hcaptcha.com"], iframe[title*="hCaptcha" i]',
      extraFilter: () => true,
      isSolved: () =>
        [...document.querySelectorAll('[name="h-captcha-response"]')].some(
          e => Boolean(e.value && e.value.trim().length > 0)
        )
    },
    {
      provider: 'recaptcha',
      selector: 'iframe[src*="recaptcha" i]',
      extraFilter: el => {
        const src = (el.src || '').toLowerCase();
        const title = (el.title || '').toLowerCase();
        return !src.includes('hcaptcha.com') && !src.includes('size=invisible') && !title.includes('badge');
      },
      isSolved: () => {
        const e = document.querySelector('textarea[name="g-recaptcha-response"]');
        return Boolean(e && e.value && e.value.trim().length > 0);
      }
    },
    {
      provider: 'turnstile',
      selector: 'iframe[src*="challenges.cloudflare.com"]',
      extraFilter: () => true,
      isSolved: () => {
        const e = document.querySelector('input[name="cf-turnstile-response"]');
        return Boolean(e && e.value && e.value.trim().length > 0);
      }
    }
  ];

  if (typeof customSelector === 'string' && customSelector.trim()) {
    detectors.push({
      provider: 'custom',
      selector: customSelector.trim(),
      extraFilter: () => true,
      isSolved: () => false
    });
  }

  let solvedFallback = null;
  for (const det of detectors) {
    try {
      const nodes = [...document.querySelectorAll(det.selector)].filter(
        el => isVisibleEl(el) && det.extraFilter(el)
      );
      if (nodes.length === 0) continue;
      const solved = Boolean(det.isSolved());
      if (!solved) {
        return { ok: true, detected: true, solved: false, provider: det.provider };
      }
      if (!solvedFallback) {
        solvedFallback = { ok: true, detected: true, solved: true, provider: det.provider };
      }
    } catch (_) {
      // Ignore invalid custom selector
    }
  }

  return solvedFallback || { ok: true, detected: false, solved: false, provider: null };
}

function isolateCaptchaInFrame(provider, customSelector) {
  const prev = window.__freedomJSCaptchaVeil;
  if (prev && typeof prev.cleanup === 'function') {
    prev.cleanup();
  }

  const selectorMap = {
    hcaptcha: 'iframe[src*="hcaptcha.com"], iframe[title*="hCaptcha" i]',
    recaptcha: 'iframe[src*="recaptcha" i]',
    turnstile: 'iframe[src*="challenges.cloudflare.com"]',
    custom: customSelector || ''
  };
  const sel = selectorMap[provider] || '';
  if (!sel) return false;

  try {
    const nodes = [...document.querySelectorAll(sel)].filter(el => {
      const src = (el.src || '').toLowerCase();
      const title = (el.title || '').toLowerCase();
      if (src.includes('#frame=challenge') || src.includes('size=invisible') || title.includes('badge')) {
        return false;
      }
      return true;
    });
    const target = nodes.find(el => {
      const r = el.getBoundingClientRect();
      return r.width >= 50 && r.height >= 50;
    }) || nodes[0];
    if (!target) return false;

    const saved = [];
    const save = el => {
      saved.push({
        el,
        hadAttr: el.hasAttribute('style'),
        cssText: el.getAttribute('style') || ''
      });
    };

    // Neutralize ancestor stacking contexts/transforms so the centered widget paints above our veil
    let anc = target.parentElement;
    while (anc && anc !== document.documentElement) {
      const cs = getComputedStyle(anc);
      const needsFix =
        cs.zIndex !== 'auto' ||
        (cs.transform && cs.transform !== 'none') ||
        (cs.filter && cs.filter !== 'none') ||
        (cs.perspective && cs.perspective !== 'none') ||
        (cs.contain && cs.contain !== 'none') ||
        cs.isolation === 'isolate' ||
        parseFloat(cs.opacity) < 1;
      if (needsFix) {
        save(anc);
        anc.style.setProperty('z-index', 'auto', 'important');
        anc.style.setProperty('transform', 'none', 'important');
        anc.style.setProperty('filter', 'none', 'important');
        anc.style.setProperty('perspective', 'none', 'important');
        anc.style.setProperty('contain', 'none', 'important');
        anc.style.setProperty('isolation', 'auto', 'important');
        anc.style.setProperty('opacity', '1', 'important');
      }
      anc = anc.parentElement;
    }

    save(document.documentElement);
    document.documentElement.style.setProperty('overflow', 'hidden', 'important');
    if (document.body) {
      save(document.body);
      document.body.style.setProperty('overflow', 'hidden', 'important');
    }

    save(target);
    target.style.setProperty('position', 'fixed', 'important');
    target.style.setProperty('left', '50%', 'important');
    target.style.setProperty('top', '50%', 'important');
    target.style.setProperty('transform', 'translate(-50%, -50%)', 'important');
    target.style.setProperty('z-index', '1999999995', 'important');
    target.style.setProperty('visibility', 'visible', 'important');
    target.style.setProperty('opacity', '1', 'important');

    const veil = document.createElement('div');
    veil.id = '__freedomjs_captcha_veil__';
    veil.style.cssText =
      'position:fixed !important;inset:0 !important;background:#f8fafc !important;' +
      'z-index:1999999990 !important;pointer-events:auto !important;';
    document.documentElement.appendChild(veil);

    const state = {
      cleanup() {
        veil.remove();
        for (let i = saved.length - 1; i >= 0; i--) {
          const s = saved[i];
          if (s.hadAttr) s.el.setAttribute('style', s.cssText);
          else s.el.removeAttribute('style');
        }
        if (window.__freedomJSCaptchaVeil === state) {
          delete window.__freedomJSCaptchaVeil;
        }
      }
    };
    window.__freedomJSCaptchaVeil = state;
    return true;
  } catch (_) {}
  return false;
}

function restoreCaptchaInFrame() {
  const prev = window.__freedomJSCaptchaVeil;
  if (prev && typeof prev.cleanup === 'function') {
    prev.cleanup();
  }
}

// Executed in the host tab (frameId: 0) isolated world.
// Promotes the live <iframe> into a centered extension modal without reparenting (preserves form state).
// Used by both solveCaptcha (compact mode) and manualStep (full-form mode).
function showIframeModalInHost(opts) {
  const {
    mode = 'captcha',
    targetName,
    topFrameUrl,
    targetHost,
    senderHost,
    iframeUrlHint,
    frameIndex,
    provider,
    title,
    message,
    continueLabel
  } = opts;

  const prev = window.__freedomJSModal;
  if (prev && typeof prev.cleanup === 'function') {
    prev.cleanup();
  }

  const iframes = [...document.querySelectorAll('iframe')];
  let iframe = null;
  if (targetName) {
    iframe = iframes.find(f => f.name === targetName) || null;
  }
  if (!iframe && topFrameUrl) {
    iframe = iframes.find(f => f.src === topFrameUrl) || null;
  }
  if (!iframe && targetHost) {
    iframe = iframes.find(f => (f.src || '').includes(targetHost)) || null;
  }
  if (!iframe && iframeUrlHint) {
    iframe = iframes.find(f => (f.src || '').includes(iframeUrlHint)) || null;
  }
  if (!iframe && typeof frameIndex === 'number' && frameIndex >= 0) {
    iframe = iframes[frameIndex] || null;
  }
  if (!iframe) {
    iframe = iframes[0] || null;
  }
  if (!iframe) {
    return { ok: false, error: 'Could not locate target iframe element on host page' };
  }

  const savedStyles = [];
  const saveStyle = el => {
    savedStyles.push({
      el,
      hadAttr: el.hasAttribute('style'),
      cssText: el.getAttribute('style') || ''
    });
  };

  // Unhide hidden/clipped/transformed ancestors so position:fixed on the iframe renders cleanly
  let anc = iframe.parentElement;
  while (anc && anc !== document.documentElement) {
    const cs = getComputedStyle(anc);
    const needsDisplay = cs.display === 'none';
    const needsVis = cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0;
    const breaksFixed =
      (cs.transform && cs.transform !== 'none') ||
      (cs.filter && cs.filter !== 'none') ||
      (cs.perspective && cs.perspective !== 'none') ||
      (cs.contain && cs.contain !== 'none');
    if (needsDisplay || needsVis || breaksFixed) {
      saveStyle(anc);
      if (needsDisplay) anc.style.setProperty('display', 'block', 'important');
      if (needsVis) {
        anc.style.setProperty('visibility', 'visible', 'important');
        anc.style.setProperty('opacity', '1', 'important');
      }
      if (breaksFixed) {
        anc.style.setProperty('transform', 'none', 'important');
        anc.style.setProperty('filter', 'none', 'important');
        anc.style.setProperty('perspective', 'none', 'important');
        anc.style.setProperty('contain', 'none', 'important');
      }
    }
    anc = anc.parentElement;
  }

  saveStyle(iframe);

  const isManual = mode === 'manual';
  const hasMessage = isManual && typeof message === 'string' && message.trim().length > 0;
  const headerH = hasMessage ? 96 : 52;
  const modalW = isManual
    ? 'min(960px, calc(100vw - 48px))'
    : 'min(480px, calc(100vw - 32px))';
  const modalH = isManual
    ? `min(760px, calc(100vh - ${headerH + 48}px))`
    : 'min(640px, calc(100vh - 96px))';

  iframe.style.setProperty('position', 'fixed', 'important');
  iframe.style.setProperty('left', '50%', 'important');
  iframe.style.setProperty('top', `calc(50% + ${headerH / 2}px)`, 'important');
  iframe.style.setProperty('transform', 'translate(-50%, -50%)', 'important');
  iframe.style.setProperty('width', modalW, 'important');
  iframe.style.setProperty('height', modalH, 'important');
  iframe.style.setProperty('max-width', 'none', 'important');
  iframe.style.setProperty('max-height', 'none', 'important');
  iframe.style.setProperty('min-width', '340px', 'important');
  iframe.style.setProperty('min-height', '340px', 'important');
  iframe.style.setProperty('margin', '0', 'important');
  iframe.style.setProperty('padding', '0', 'important');
  iframe.style.setProperty('display', 'block', 'important');
  iframe.style.setProperty('visibility', 'visible', 'important');
  iframe.style.setProperty('opacity', '1', 'important');
  iframe.style.setProperty('pointer-events', 'auto', 'important');
  iframe.style.setProperty('z-index', '2147483646', 'important');
  iframe.style.setProperty('border', '1px solid #334155', 'important');
  iframe.style.setProperty('border-top', '0', 'important');
  iframe.style.setProperty('border-radius', '0 0 12px 12px', 'important');
  iframe.style.setProperty('background', isManual ? '#ffffff' : '#f8fafc', 'important');
  iframe.style.setProperty('box-shadow', '0 25px 60px rgba(0, 0, 0, 0.65)', 'important');

  const providerLabels = {
    hcaptcha: 'hCaptcha',
    recaptcha: 'reCAPTCHA',
    turnstile: 'Cloudflare Turnstile',
    custom: 'CAPTCHA'
  };
  const headerTitle = isManual
    ? (title || 'Action Required')
    : (providerLabels[provider] || 'CAPTCHA');
  const doneText = continueLabel || (isManual ? 'Done / Continue' : 'Continue');

  const host = document.createElement('div');
  host.id = isManual ? '__freedomjs_manual_overlay__' : '__freedomjs_captcha_overlay__';
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483645;pointer-events:none;';
  const shadow = host.attachShadow({ mode: 'closed' });
  shadow.innerHTML = `
    <style>
      .backdrop {
        position: fixed;
        inset: 0;
        background: rgba(2, 6, 23, 0.78);
        backdrop-filter: blur(4px);
        pointer-events: auto;
      }
      .bar {
        position: fixed;
        left: 50%;
        top: calc(50% - (${modalH}) / 2);
        transform: translate(-50%, -${headerH / 2}px);
        width: ${modalW};
        height: ${headerH}px;
        box-sizing: border-box;
        background: #0f172a;
        border: 1px solid #334155;
        border-bottom: 1px solid #1e293b;
        border-radius: 12px 12px 0 0;
        display: flex;
        flex-direction: column;
        justify-content: center;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        color: #f8fafc;
        pointer-events: auto;
        z-index: 2147483647;
        box-shadow: 0 -4px 24px rgba(0, 0, 0, 0.35);
        overflow: hidden;
      }
      .top-row {
        padding: 0 14px;
        height: 52px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-shrink: 0;
      }
      .left {
        display: flex;
        align-items: center;
        gap: 10px;
        min-width: 0;
      }
      .brand {
        background: #4f46e5;
        color: #fff;
        font-size: 11px;
        font-weight: 700;
        padding: 3px 8px;
        border-radius: 999px;
        letter-spacing: 0.02em;
        flex-shrink: 0;
      }
      .title-wrap {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
      }
      .title {
        font-size: 13px;
        font-weight: 600;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .host {
        color: #94a3b8;
        font-weight: 400;
        font-size: 12px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .right {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-shrink: 0;
      }
      .msg-row {
        display: none;
        padding: 8px 14px;
        height: 44px;
        box-sizing: border-box;
        background: #1e293b;
        border-top: 1px solid #334155;
        font-size: 12px;
        line-height: 1.35;
        color: #e2e8f0;
        align-items: center;
        gap: 6px;
        overflow: hidden;
      }
      .msg-row.show { display: flex; }
      .msg-from {
        color: #93c5fd;
        font-weight: 600;
        white-space: nowrap;
        flex-shrink: 0;
      }
      .msg-text {
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      button {
        border: 0;
        border-radius: 6px;
        padding: 6px 11px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
      }
      .done-btn { background: #10b981; color: #022c22; }
      .done-btn:hover { background: #34d399; }
      .cancel-btn { background: #334155; color: #e2e8f0; }
      .cancel-btn:hover { background: #475569; }
    </style>
    <div class="backdrop"></div>
    <div class="bar">
      <div class="top-row">
        <div class="left">
          <span class="brand">freedomJS</span>
          <div class="title-wrap">
            <span class="title" id="titleEl"></span>
            <span class="host" id="hostEl"></span>
          </div>
        </div>
        <div class="right">
          <button class="done-btn" id="doneBtn" type="button"></button>
          <button class="cancel-btn" id="cancelBtn" type="button">Cancel</button>
        </div>
      </div>
      <div class="msg-row" id="msgRow">
        <span class="msg-from" id="msgFrom"></span>
        <span class="msg-text" id="msgText"></span>
      </div>
    </div>
  `;

  // Populate all dynamic strings strictly via textContent (never innerHTML)
  shadow.getElementById('titleEl').textContent = headerTitle;
  shadow.getElementById('hostEl').textContent = targetHost ? `· ${targetHost}` : '';
  shadow.getElementById('doneBtn').textContent = doneText;
  if (hasMessage) {
    shadow.getElementById('msgRow').classList.add('show');
    shadow.getElementById('msgFrom').textContent = senderHost ? `From ${senderHost}:` : 'Instructions:';
    shadow.getElementById('msgText').textContent = message.trim();
    shadow.getElementById('msgText').title = message.trim();
  }

  document.documentElement.appendChild(host);

  const state = {
    decision: null,
    cleanup() {
      for (let i = savedStyles.length - 1; i >= 0; i--) {
        const s = savedStyles[i];
        if (s.hadAttr) s.el.setAttribute('style', s.cssText);
        else s.el.removeAttribute('style');
      }
      host.remove();
      if (window.__freedomJSModal === state) {
        delete window.__freedomJSModal;
      }
    }
  };

  shadow.getElementById('doneBtn').addEventListener('click', () => {
    state.decision = 'continue';
  });
  shadow.getElementById('cancelBtn').addEventListener('click', () => {
    state.decision = 'cancel';
  });

  window.__freedomJSModal = state;
  return { ok: true };
}

function pollIframeModalInHost() {
  const m = window.__freedomJSModal;
  return { decision: m ? m.decision : null };
}

function hideIframeModalInHost() {
  const m = window.__freedomJSModal;
  if (m && typeof m.cleanup === 'function') {
    m.cleanup();
  }
}

async function notifyTabEvent(tabId, channel, payload) {
  try {
    await ext.tabs.sendMessage(tabId, { channel, ...payload });
  } catch (_) {}
}

async function resolveTopHostedFrame(tabId, target, frames) {
  let topFrame = target;
  const frameById = new Map((frames || []).map(f => [f.frameId, f]));
  let guard = 0;
  while (topFrame && topFrame.parentFrameId && topFrame.parentFrameId !== 0 && guard++ < 10) {
    const parent = frameById.get(topFrame.parentFrameId);
    if (!parent) break;
    topFrame = parent;
  }

  let targetName = '';
  try {
    const r = await ext.scripting.executeScript({
      target: { tabId, frameIds: [topFrame.frameId] },
      func: () => window.name || ''
    });
    targetName = (r && r[0] && typeof r[0].result === 'string') ? r[0].result : '';
  } catch (_) {}

  let targetHost = '';
  try { targetHost = new URL(target.url).hostname; } catch (_) {}

  return { topFrame, targetName, targetHost };
}

async function handleSolveCaptcha(tab, target, frames, msg) {
  const tabId = tab.id;
  const customSelector = typeof msg.captchaSelector === 'string'
    ? msg.captchaSelector
    : (typeof msg.selector === 'string' ? msg.selector : '');

  const runDetect = async () => {
    try {
      const res = await ext.scripting.executeScript({
        target: { tabId, frameIds: [target.frameId] },
        func: detectCaptchaInFrame,
        args: [customSelector]
      });
      return (res && res[0] && res[0].result) || null;
    } catch (_) {
      return null;
    }
  };

  const initial = await runDetect();
  if (!initial || !initial.detected || initial.solved) {
    return initial || { ok: true, detected: false, solved: false, provider: null };
  }

  const provider = initial.provider;
  const { topFrame, targetName, targetHost } = await resolveTopHostedFrame(tabId, target, frames);

  // Focus the browser tab & window so the user sees the CAPTCHA modal immediately
  try {
    await ext.tabs.update(tabId, { active: true });
    if (tab.windowId != null) {
      await ext.windows.update(tab.windowId, { focused: true });
    }
  } catch (_) {}

  const modalRes = await ext.scripting.executeScript({
    target: { tabId, frameIds: [0] },
    func: showIframeModalInHost,
    args: [{
      mode: 'captcha',
      targetName,
      topFrameUrl: topFrame.url || '',
      targetHost,
      iframeUrlHint: msg.iframeUrl || '',
      frameIndex: typeof msg.frameIndex === 'number' ? msg.frameIndex : null,
      provider
    }]
  });
  const modalOk = modalRes && modalRes[0] && modalRes[0].result && modalRes[0].result.ok;
  if (!modalOk) {
    return {
      ok: false,
      detected: true,
      solved: false,
      provider,
      error: (modalRes && modalRes[0] && modalRes[0].result && modalRes[0].result.error) || 'Failed to show CAPTCHA modal'
    };
  }

  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // Allow a brief layout tick after unhiding a headless iframe, then isolate only the CAPTCHA widget
  await sleep(80);
  await ext.scripting.executeScript({
    target: { tabId, frameIds: [target.frameId] },
    func: isolateCaptchaInFrame,
    args: [provider, customSelector]
  }).catch(() => {});

  await notifyTabEvent(tabId, 'FREEDOMJS_CAPTCHA_EVENT', { state: 'waiting', provider, host: targetHost });

  const timeoutMs = Math.min(Math.max(Number(msg.timeoutMs) || 300000, 5000), 600000);
  const pollIntervalMs = 1200;
  const deadline = Date.now() + timeoutMs;
  let missingCount = 0;

  try {
    while (Date.now() < deadline) {
      await sleep(pollIntervalMs);

      // Check user decision in modal header bar
      try {
        const decRes = await ext.scripting.executeScript({
          target: { tabId, frameIds: [0] },
          func: pollIframeModalInHost
        });
        const decision = decRes && decRes[0] && decRes[0].result ? decRes[0].result.decision : null;
        if (decision === 'cancel') {
          await notifyTabEvent(tabId, 'FREEDOMJS_CAPTCHA_EVENT', { state: 'cancelled', provider, host: targetHost });
          return { ok: false, detected: true, solved: false, cancelled: true, provider };
        }
        if (decision === 'continue') {
          await notifyTabEvent(tabId, 'FREEDOMJS_CAPTCHA_EVENT', { state: 'solved', provider, host: targetHost });
          return { ok: true, detected: true, solved: true, provider };
        }
      } catch (_) {
        return { ok: false, detected: true, solved: false, provider, error: 'Host tab closed or navigated' };
      }

      const poll = await runDetect();
      if (poll) {
        missingCount = 0;
        if (poll.solved || !poll.detected) {
          await notifyTabEvent(tabId, 'FREEDOMJS_CAPTCHA_EVENT', { state: 'solved', provider, host: targetHost });
          return { ok: true, detected: true, solved: true, provider };
        }
      } else {
        // Frame navigated or closed after CAPTCHA cleared
        missingCount++;
        if (missingCount >= 2) {
          await notifyTabEvent(tabId, 'FREEDOMJS_CAPTCHA_EVENT', { state: 'solved', provider, host: targetHost });
          return { ok: true, detected: true, solved: true, provider };
        }
      }
    }

    await notifyTabEvent(tabId, 'FREEDOMJS_CAPTCHA_EVENT', { state: 'timeout', provider, host: targetHost });
    return { ok: false, detected: true, solved: false, timedOut: true, provider, error: 'CAPTCHA solve timed out' };
  } finally {
    await ext.scripting.executeScript({
      target: { tabId, frameIds: [target.frameId] },
      func: restoreCaptchaInFrame
    }).catch(() => {});
    await ext.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      func: hideIframeModalInHost
    }).catch(() => {});
  }
}

async function handleManualStep(tab, senderOrigin, target, frames, msg) {
  const tabId = tab.id;
  const { topFrame, targetName, targetHost } = await resolveTopHostedFrame(tabId, target, frames);

  let senderHost = '';
  try { senderHost = new URL(senderOrigin).host; } catch (_) {}

  const title = typeof msg.title === 'string' && msg.title.trim()
    ? msg.title.trim().slice(0, 80)
    : 'Action Required';
  const message = typeof msg.message === 'string' && msg.message.trim()
    ? msg.message.trim().slice(0, 280)
    : 'Please complete the required action below, then click Done / Continue.';
  const continueLabel = typeof msg.continueLabel === 'string' && msg.continueLabel.trim()
    ? msg.continueLabel.trim().slice(0, 30)
    : 'Done / Continue';

  try {
    await ext.tabs.update(tabId, { active: true });
    if (tab.windowId != null) {
      await ext.windows.update(tab.windowId, { focused: true });
    }
  } catch (_) {}

  const modalRes = await ext.scripting.executeScript({
    target: { tabId, frameIds: [0] },
    func: showIframeModalInHost,
    args: [{
      mode: 'manual',
      targetName,
      topFrameUrl: topFrame.url || '',
      targetHost,
      senderHost,
      iframeUrlHint: msg.iframeUrl || '',
      frameIndex: typeof msg.frameIndex === 'number' ? msg.frameIndex : null,
      title,
      message,
      continueLabel
    }]
  });
  const modalOk = modalRes && modalRes[0] && modalRes[0].result && modalRes[0].result.ok;
  if (!modalOk) {
    return {
      ok: false,
      completed: false,
      error: (modalRes && modalRes[0] && modalRes[0].result && modalRes[0].result.error) || 'Failed to show manual step modal'
    };
  }

  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // Optional: scroll a specific element inside the iframe into view after unhiding
  if (typeof msg.selector === 'string' && msg.selector.trim()) {
    await sleep(80);
    await ext.scripting.executeScript({
      target: { tabId, frameIds: [target.frameId] },
      func: sel => {
        try {
          const el = document.querySelector(sel);
          if (el) el.scrollIntoView({ block: 'center', inline: 'nearest' });
        } catch (_) {}
      },
      args: [msg.selector.trim()]
    }).catch(() => {});
  }

  await notifyTabEvent(tabId, 'FREEDOMJS_MANUAL_EVENT', { state: 'waiting', host: targetHost });

  const waitForSelector = typeof msg.waitForSelector === 'string' ? msg.waitForSelector.trim() : '';
  const waitForGone = Boolean(msg.waitForGone);
  const waitForNavigation = Boolean(msg.waitForNavigation);
  const initialUrl = target.url || '';

  const timeoutMs = Math.min(Math.max(Number(msg.timeoutMs) || 300000, 5000), 600000);
  const pollIntervalMs = 1000;
  const deadline = Date.now() + timeoutMs;

  try {
    while (Date.now() < deadline) {
      await sleep(pollIntervalMs);

      try {
        const decRes = await ext.scripting.executeScript({
          target: { tabId, frameIds: [0] },
          func: pollIframeModalInHost
        });
        const decision = decRes && decRes[0] && decRes[0].result ? decRes[0].result.decision : null;
        if (decision === 'cancel') {
          await notifyTabEvent(tabId, 'FREEDOMJS_MANUAL_EVENT', { state: 'cancelled', host: targetHost });
          return { ok: false, completed: false, cancelled: true };
        }
        if (decision === 'continue') {
          await notifyTabEvent(tabId, 'FREEDOMJS_MANUAL_EVENT', { state: 'completed', host: targetHost });
          return { ok: true, completed: true };
        }
      } catch (_) {
        return { ok: false, completed: false, error: 'Host tab closed or navigated' };
      }

      if (waitForNavigation) {
        try {
          const curFrames = await ext.webNavigation.getAllFrames({ tabId });
          const cur = (curFrames || []).find(f => f.frameId === target.frameId);
          if (cur && cur.url && cur.url !== initialUrl) {
            await notifyTabEvent(tabId, 'FREEDOMJS_MANUAL_EVENT', { state: 'completed', host: targetHost });
            return { ok: true, completed: true, autoCompleted: true };
          }
        } catch (_) {}
      }

      if (waitForSelector) {
        try {
          const selRes = await ext.scripting.executeScript({
            target: { tabId, frameIds: [target.frameId] },
            func: sel => {
              try {
                const el = document.querySelector(sel);
                return Boolean(el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden');
              } catch (_) {
                return false;
              }
            },
            args: [waitForSelector]
          });
          const visible = Boolean(selRes && selRes[0] && selRes[0].result);
          if (waitForGone ? !visible : visible) {
            await notifyTabEvent(tabId, 'FREEDOMJS_MANUAL_EVENT', { state: 'completed', host: targetHost });
            return { ok: true, completed: true, autoCompleted: true };
          }
        } catch (_) {}
      }
    }

    await notifyTabEvent(tabId, 'FREEDOMJS_MANUAL_EVENT', { state: 'timeout', host: targetHost });
    return { ok: false, completed: false, timedOut: true, error: 'Manual step timed out' };
  } finally {
    await ext.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      func: hideIframeModalInHost
    }).catch(() => {});
  }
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

    if (msg.action === 'detectCaptcha') {
      const customSelector = typeof msg.captchaSelector === 'string'
        ? msg.captchaSelector
        : (typeof msg.selector === 'string' ? msg.selector : '');
      const results = await ext.scripting.executeScript({
        target: { tabId: sender.tab.id, frameIds: [target.frameId] },
        func: detectCaptchaInFrame,
        args: [customSelector]
      });
      return (results && results[0] && results[0].result) || { ok: false, error: 'No result returned from iframe' };
    }

    if (msg.action === 'solveCaptcha') {
      return handleSolveCaptcha(sender.tab, target, frames, msg);
    }

    if (msg.action === 'manualStep') {
      return handleManualStep(sender.tab, senderOrigin, target, frames, msg);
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

// Allowlist-scoped SameSite=None relaxation for cross-origin iframe form sessions
// (e.g. Drupal EVO evo_address_auth cookies set with SameSite=Strict).
// See ADR-08 (docs/adrs/adr-08-cross-origin-iframe-cookie-management.md).
// Never returns or exposes any cookie values to web pages (ADR-02).
async function ensureAllowlistCache() {
  if (activeAllowlistLoaded) return activeAllowlistCache;
  try {
    const sites = await getSites();
    const now = Date.now();
    const active = Object.values(sites).filter(s => isSiteActive(s, now));
    activeAllowlistCache = [...new Set(
      active.flatMap(s => (Array.isArray(s.allowlist) ? s.allowlist : []))
    )];
    activeAllowlistLoaded = true;
  } catch (_) {}
  return activeAllowlistCache;
}

function parseSetCookieHeader(rawHeader) {
  if (!rawHeader || typeof rawHeader !== 'string') return null;
  const parts = rawHeader.split(';').map(p => p.trim()).filter(Boolean);
  if (parts.length === 0) return null;
  const eqIdx = parts[0].indexOf('=');
  if (eqIdx <= 0) return null;
  const name = parts[0].slice(0, eqIdx).trim();
  const value = parts[0].slice(eqIdx + 1).trim();
  if (!name) return null;

  const parsed = {
    name,
    value,
    path: '/',
    domain: null,
    secure: false,
    httpOnly: false,
    partitioned: false,
    sameSite: 'lax',
    expirationDate: null,
    parts
  };

  for (let i = 1; i < parts.length; i++) {
    const seg = parts[i];
    const eq = seg.indexOf('=');
    const k = (eq === -1 ? seg : seg.slice(0, eq)).trim().toLowerCase();
    const v = eq === -1 ? '' : seg.slice(eq + 1).trim();
    if (k === 'path' && v) parsed.path = v;
    else if (k === 'domain' && v) parsed.domain = v;
    else if (k === 'secure') parsed.secure = true;
    else if (k === 'httponly') parsed.httpOnly = true;
    else if (k === 'partitioned') parsed.partitioned = true;
    else if (k === 'samesite' && v) parsed.sameSite = v.toLowerCase();
    else if (k === 'max-age') {
      const secs = Number(v);
      if (!Number.isNaN(secs)) parsed.expirationDate = Math.floor(Date.now() / 1000) + secs;
    } else if (k === 'expires' && v && parsed.expirationDate == null) {
      const ts = Date.parse(v);
      if (!Number.isNaN(ts)) parsed.expirationDate = Math.floor(ts / 1000);
    }
  }
  return parsed;
}

function splitSetCookieHeaderValue(rawValue) {
  if (!rawValue || typeof rawValue !== 'string') return [];
  // Firefox webRequest.onHeadersReceived can concatenate multiple Set-Cookie headers with '\n'
  return rawValue.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
}

function rewriteSingleSetCookieLine(rawLine, reqHost) {
  const c = parseSetCookieHeader(rawLine);
  if (!c) return null;
  // Skip deletions (expired / Max-Age <= 0)
  if (typeof c.expirationDate === 'number' && c.expirationDate <= Math.floor(Date.now() / 1000)) return null;
  if (c.sameSite === 'none' && c.secure) return null;

  const cleanDomain = (c.domain ? c.domain.replace(/^\./, '') : reqHost).toLowerCase();
  if (!isTargetAllowed(`https://${cleanDomain}/`, activeAllowlistCache)) return null;

  const keptAttrs = c.parts.slice(1).filter(seg => {
    const eq = seg.indexOf('=');
    const k = (eq === -1 ? seg : seg.slice(0, eq)).trim().toLowerCase();
    return k !== 'samesite' && k !== 'secure';
  });
  return [c.parts[0], ...keptAttrs, 'Secure', 'SameSite=None'].join('; ');
}

function isAllowlistedIframeCookieRequest(details) {
  if (!details || !details.url || !Array.isArray(details.responseHeaders)) return false;
  if (typeof details.tabId === 'number' && details.tabId < 0) return false;
  // Only touch sub_frame responses or XHRs originating inside an iframe (frameId > 0)
  if (details.type === 'xmlhttprequest' && !(typeof details.frameId === 'number' && details.frameId > 0)) {
    return false;
  }
  return true;
}

// Firefox MV3 blocking path: synchronously rewrites allowlisted iframe Set-Cookie headers in-flight
// before 302 redirects or cookie jar writes, letting Firefox natively handle cookieStoreId & dFPI partitioning.
async function rewriteAllowlistedIframeCookieHeaders(details) {
  if (!isAllowlistedIframeCookieRequest(details)) return {};
  await ensureAllowlistCache();
  if (activeAllowlistCache.length === 0) return {};
  if (!isTargetAllowed(details.url, activeAllowlistCache)) return {};

  let reqUrl;
  try { reqUrl = new URL(details.url); } catch (_) { return {}; }
  if (reqUrl.protocol !== 'https:') return {};

  let modified = false;
  const responseHeaders = details.responseHeaders.flatMap(h => {
    if (!h || !h.name || h.name.toLowerCase() !== 'set-cookie' || !h.value) return [h];
    const lines = splitSetCookieHeaderValue(h.value);
    if (lines.length === 0) return [h];
    let headerChanged = false;
    const outLines = lines.map(line => {
      const rewritten = rewriteSingleSetCookieLine(line, reqUrl.hostname);
      if (rewritten) {
        headerChanged = true;
        return rewritten;
      }
      return line;
    });
    if (!headerChanged) return [h];
    modified = true;
    // Emit each Set-Cookie as its own header object (Firefox expects separate entries, not '\n'-joined)
    return outLines.map(value => ({ name: h.name, value }));
  });

  return modified ? { responseHeaders } : {};
}

function buildTopLevelSiteCandidates(urlStr) {
  try {
    const tu = new URL(urlStr);
    if (tu.protocol !== 'http:' && tu.protocol !== 'https:') return [];
    const host = tu.hostname.toLowerCase();
    const candidates = [`${tu.protocol}//${host}`];
    // For subdomain hosts (e.g. app.example.com), also include eTLD+1 fallback (https://example.com)
    if (host !== 'localhost' && !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) && !host.includes(':')) {
      const labels = host.split('.');
      if (labels.length > 2) {
        candidates.push(`${tu.protocol}//${labels.slice(-2).join('.')}`);
      }
    }
    return candidates;
  } catch (_) {
    return [];
  }
}

async function setPartitionedCookie(setDetails, topLevelCandidates) {
  for (const topLevelSite of topLevelCandidates) {
    // Chrome 130+ CHIPS requires hasCrossSiteAncestor: true for cross-site iframes
    try {
      const res = await ext.cookies.set({
        ...setDetails,
        partitionKey: { topLevelSite, hasCrossSiteAncestor: true }
      });
      if (res) return;
    } catch (_) {}
    // Firefox dFPI / older Chrome expects { topLevelSite } without unknown properties
    try {
      const res = await ext.cookies.set({
        ...setDetails,
        partitionKey: { topLevelSite }
      });
      if (res) return;
    } catch (_) {}
  }
}

// Chrome MV3 observational path (and fallback if blocking webRequest is unavailable)
async function persistAllowlistedIframeCookies(details) {
  if (!isAllowlistedIframeCookieRequest(details)) return;
  await ensureAllowlistCache();
  if (activeAllowlistCache.length === 0) return;
  if (!isTargetAllowed(details.url, activeAllowlistCache)) return;

  let reqUrl;
  try { reqUrl = new URL(details.url); } catch (_) { return; }
  if (reqUrl.protocol !== 'https:') return;

  // Derive top-level URL & storeId (prefer synchronous frameAncestors over async tabs.get)
  let topUrlStr = null;
  let storeId = details.cookieStoreId || null;
  if (Array.isArray(details.frameAncestors) && details.frameAncestors.length > 0) {
    topUrlStr = details.frameAncestors[details.frameAncestors.length - 1]?.url || null;
  }
  if ((!topUrlStr || !storeId) && typeof details.tabId === 'number' && details.tabId >= 0) {
    try {
      const tab = await ext.tabs.get(details.tabId);
      if (tab) {
        if (!topUrlStr && tab.url) topUrlStr = tab.url;
        if (!storeId && tab.cookieStoreId) storeId = tab.cookieStoreId;
      }
    } catch (_) {}
  }
  const topLevelCandidates = topUrlStr ? buildTopLevelSiteCandidates(topUrlStr) : [];

  for (const h of details.responseHeaders) {
    if (!h || !h.name || h.name.toLowerCase() !== 'set-cookie' || !h.value) continue;
    const lines = splitSetCookieHeaderValue(h.value);
    for (const line of lines) {
      const c = parseSetCookieHeader(line);
      if (!c) continue;
      // Skip deletions (expired / Max-Age <= 0)
      if (typeof c.expirationDate === 'number' && c.expirationDate <= Math.floor(Date.now() / 1000)) continue;
      if (c.sameSite === 'none' && c.secure && c.partitioned) continue;

      const cleanDomain = (c.domain ? c.domain.replace(/^\./, '') : reqUrl.hostname).toLowerCase();
      if (!isTargetAllowed(`https://${cleanDomain}/`, activeAllowlistCache)) continue;

      try {
        const setDetails = {
          url: `https://${cleanDomain}${c.path}`,
          name: c.name,
          value: c.value,
          path: c.path,
          secure: true,
          httpOnly: c.httpOnly,
          sameSite: 'no_restriction'
        };
        if (c.domain) setDetails.domain = c.domain;
        if (typeof c.expirationDate === 'number') setDetails.expirationDate = c.expirationDate;
        if (storeId) setDetails.storeId = storeId;

        // 1. Unpartitioned jar (Chrome standard third-party contexts)
        await ext.cookies.set(setDetails).catch(() => {});
        // 2. Partitioned jar (Chrome CHIPS / 3PC-blocked & Firefox dFPI)
        if (topLevelCandidates.length > 0) {
          await setPartitionedCookie(setDetails, topLevelCandidates);
        }
      } catch (_) {
        // Ignore cookies the browser refuses to set
      }
    }
  }
}

if (ext.webRequest?.onHeadersReceived) {
  const filter = { urls: ['https://*/*'], types: ['sub_frame', 'xmlhttprequest'] };
  const isFirefox = typeof globalThis.browser !== 'undefined' && Boolean(globalThis.browser?.runtime?.getBrowserInfo);
  let blockingRegistered = false;

  if (isFirefox) {
    try {
      ext.webRequest.onHeadersReceived.addListener(
        rewriteAllowlistedIframeCookieHeaders,
        filter,
        ['blocking', 'responseHeaders']
      );
      blockingRegistered = true;
    } catch (_) {
      blockingRegistered = false;
    }
  }

  if (!blockingRegistered) {
    const listener = details => {
      persistAllowlistedIframeCookies(details).catch(() => {});
    };
    try {
      ext.webRequest.onHeadersReceived.addListener(listener, filter, ['responseHeaders', 'extraHeaders']);
    } catch (_) {
      ext.webRequest.onHeadersReceived.addListener(listener, filter, ['responseHeaders']);
    }
  }
}

// Secondary fallback for cookies that DO enter the jar (e.g. document.cookie or first-party -> iframe reuse)
ext.cookies?.onChanged?.addListener(async changeInfo => {
  if (!changeInfo || changeInfo.removed || changeInfo.cause !== 'explicit') return;
  const c = changeInfo.cookie;
  if (!c || (c.sameSite === 'no_restriction' && c.secure)) return;

  await ensureAllowlistCache();
  if (activeAllowlistCache.length === 0) return;

  const cleanDomain = String(c.domain || '').replace(/^\./, '').toLowerCase();
  if (!cleanDomain || !isTargetAllowed(`https://${cleanDomain}/`, activeAllowlistCache)) return;

  const partKeyStr = c.partitionKey ? JSON.stringify(c.partitionKey) : '';
  const key = `jar|${c.storeId || ''}|${partKeyStr}|${cleanDomain}|${c.path || '/'}|${c.name}`;
  if (cookieRewriteInFlight.has(key)) return;
  cookieRewriteInFlight.add(key);

  try {
    const details = {
      url: `https://${cleanDomain}${c.path || '/'}`,
      name: c.name,
      value: c.value,
      path: c.path || '/',
      secure: true,
      httpOnly: Boolean(c.httpOnly),
      sameSite: 'no_restriction'
    };
    if (!c.hostOnly && c.domain) details.domain = c.domain;
    if (typeof c.expirationDate === 'number') details.expirationDate = c.expirationDate;
    if (c.storeId) details.storeId = c.storeId;
    if (c.partitionKey) details.partitionKey = c.partitionKey;
    await ext.cookies.set(details);
  } catch (_) {
    // Ignore cookies the browser refuses to rewrite
  } finally {
    setTimeout(() => cookieRewriteInFlight.delete(key), 500);
  }
});

// Warm allowlist cache on background startup
ensureAllowlistCache().catch(() => {});
