(() => {
  if (window.__freedomJSConnectLoaded) return;
  window.__freedomJSConnectLoaded = true;

  // Minimal listener on all pages ONLY for extension detection and user-approved Connect requests.
  // Never exposes any iframe automation or DOM access.
  window.addEventListener('message', event => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || typeof data !== 'object') return;

    if (data.channel === 'FREEDOMJS_DETECT') {
      window.postMessage({ channel: 'FREEDOMJS_INSTALLED', version: '1.1.0' }, window.location.origin);
      return;
    }

    if (data.channel === 'FREEDOMJS_CONNECT') {
      chrome.runtime.sendMessage(
        {
          channel: 'FREEDOMJS_CONNECT',
          token: data.token,
          allowlist: data.allowlist
        },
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
  });
})();
