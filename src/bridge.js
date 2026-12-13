(() => {
  if (window.__freedomJSBridgeLoaded) {
    window.postMessage({ channel: 'FREEDOMJS_READY' }, window.location.origin);
    return;
  }
  window.__freedomJSBridgeLoaded = true;

  window.addEventListener('message', event => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.channel !== 'FREEDOMJS_REQ') return;

    chrome.runtime.sendMessage(data, response => {
      const err = chrome.runtime.lastError;
      window.postMessage(
        {
          channel: 'FREEDOMJS_RES',
          id: data.id,
          ...(err ? { ok: false, error: err.message } : (response || { ok: false, error: 'No response' }))
        },
        window.location.origin
      );
    });
  });

  // Notify the page that freedomJS bridge is ready
  window.postMessage({ channel: 'FREEDOMJS_READY' }, window.location.origin);
})();
