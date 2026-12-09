import { PROTOCOL_NAMESPACE, createEnvelope, isProtocolEnvelope } from '@synpler/shared';

let port: chrome.runtime.Port | null = null;

function ensurePort(): chrome.runtime.Port {
  if (port) return port;
  const connected = chrome.runtime.connect({ name: 'synpler-studio' });
  port = connected;

  connected.onMessage.addListener((msg: unknown) => {
    if (!isProtocolEnvelope(msg) || msg.ns !== PROTOCOL_NAMESPACE || msg.from !== 'ext') return;
    window.postMessage(msg, window.location.origin);
  });

  connected.onDisconnect.addListener(() => {
    if (port === connected) {
      port = null;
    }
  });

  window.postMessage(
    createEnvelope('ext', 'EXT_PRESENT', { extVersion: chrome.runtime.getManifest().version }),
    window.location.origin,
  );
  return connected;
}

ensurePort();

window.addEventListener('message', (event: MessageEvent) => {
  if (event.source !== window || event.origin !== window.location.origin) return;
  if (!isProtocolEnvelope(event.data) || event.data.from !== 'studio') return;
  if (event.data.ns !== PROTOCOL_NAMESPACE) return;

  try {
    ensurePort().postMessage(event.data);
  } catch {
    port = null;
  }
});
