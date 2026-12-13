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

  chrome.runtime.onMessage.addListener(msg => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.channel === 'FREEDOMJS_CAPTCHA_EVENT' || msg.channel === 'FREEDOMJS_MANUAL_EVENT') {
      window.postMessage(msg, window.location.origin);
    }
  });

  // Notify the page that freedomJS bridge is ready
  window.postMessage({ channel: 'FREEDOMJS_READY' }, window.location.origin);
})();
