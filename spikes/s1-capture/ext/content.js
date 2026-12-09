const port = chrome.runtime.connect({ name: 'synpler-studio' });

port.onMessage.addListener((msg) => {
  window.postMessage(msg, window.location.origin);
});

window.addEventListener('message', (event) => {
  if (event.source !== window || event.origin !== window.location.origin) return;
  if (event.data?.ns !== 'synpler' || event.data?.from !== 'studio') return;
  port.postMessage(event.data);
});

window.postMessage(
  { ns: 'synpler', v: 1, from: 'ext', type: 'EXT_PRESENT', payload: { extVersion: '0.1.0-spike' } },
  window.location.origin,
);
