(() => {
  if (window.__freedomJSConnectLoaded) return;
  window.__freedomJSConnectLoaded = true;

  function readMetaConfig() {
    let token = '';
    let allowlist = [];
    const jsonMeta = document.querySelector('meta[name="freedomjs-config"]');
    if (jsonMeta?.content) {
      try {
        const parsed = JSON.parse(jsonMeta.content);
        if (parsed && typeof parsed === 'object') {
          if (typeof parsed.token === 'string') token = parsed.token.trim();
          if (Array.isArray(parsed.allowlist)) allowlist = parsed.allowlist;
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
    return { token, allowlist };
  }

  function sendConnect(token, allowlist) {
    chrome.runtime.sendMessage(
      { channel: 'FREEDOMJS_CONNECT', token, allowlist },
      res => {
        const err = chrome.runtime.lastError;
        window.postMessage(
          {
            channel: 'FREEDOMJS_CONNECT_RES',
            ...(err ? { ok: false, error: err.message } : (res || { ok: false, error: 'No response' }))
          },
          window.location.origin
        );
      }
    );
  }

  // Relay approval/decline completion from background.js back to the website
  chrome.runtime.onMessage.addListener(msg => {
    if (msg && msg.channel === 'FREEDOMJS_CONNECT_COMPLETE') {
      window.postMessage(
        { channel: 'FREEDOMJS_CONNECT_COMPLETE', approved: Boolean(msg.approved) },
        window.location.origin
      );
    }
  });

  // Declarative HTML button support: <button data-freedomjs-connect data-freedomjs-token="..." data-freedomjs-allowlist="*.gov">
  document.addEventListener('click', event => {
    if (!event.isTrusted) return;
    const targetEl = event.target?.nodeType === 1 ? event.target : event.target?.parentElement;
    const btn = targetEl?.closest?.('[data-freedomjs-connect]');
    if (!btn) return;
    const meta = readMetaConfig();
    const token = (btn.getAttribute('data-freedomjs-token') || meta.token || '').trim();
    const rawAllow = btn.getAttribute('data-freedomjs-allowlist');
    const allowlist = rawAllow != null
      ? rawAllow.split(/[\s,;]+/).filter(Boolean)
      : meta.allowlist;
    sendConnect(token, allowlist);
  }, true);

  // Programmatic postMessage support
  window.addEventListener('message', event => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || typeof data !== 'object') return;

    if (data.channel === 'FREEDOMJS_DETECT') {
      window.postMessage({ channel: 'FREEDOMJS_INSTALLED', version: '1.2.0' }, window.location.origin);
      return;
    }

    if (data.channel === 'FREEDOMJS_CONFIG_READY') {
      chrome.runtime.sendMessage({ channel: 'FREEDOMJS_CONFIG_READY' }, () => {
        void chrome.runtime.lastError;
      });
      return;
    }

    if (data.channel === 'FREEDOMJS_CONNECT') {
      if (navigator.userActivation && !navigator.userActivation.isActive) {
        window.postMessage(
          { channel: 'FREEDOMJS_CONNECT_RES', ok: false, error: 'Connect must be triggered by a user click' },
          window.location.origin
        );
        return;
      }
      sendConnect(data.token, data.allowlist);
    }
  });
})();
