let studioPort = null;
let studioTabId = null;
let readyWaiters = [];
let lastStatus = { state: 'idle', elapsedSec: 0, levelDb: -Infinity, error: null, autoplayState: null };

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'synpler-studio') return;
  studioPort = port;
  studioTabId = port.sender?.tab?.id ?? null;
  port.onMessage.addListener((msg) => {
    if (msg?.type === 'READY') {
      readyWaiters.forEach((fn) => fn(studioTabId));
      readyWaiters = [];
    } else if (msg?.type === 'STATUS') {
      lastStatus = { ...lastStatus, ...msg.payload };
    } else if (msg?.type === 'CAPTURE_ERROR') {
      lastStatus = { ...lastStatus, error: msg.payload };
      if (msg.payload?.code === 'NEEDS_GESTURE' && studioTabId) {
        chrome.tabs.update(studioTabId, { active: true });
      }
    } else if (msg?.type === 'CAPTURE_STARTED') {
      lastStatus = { ...lastStatus, ...msg.payload, error: null };
    }
  });
  port.onDisconnect.addListener(() => {
    if (studioPort === port) {
      studioPort = null;
      studioTabId = null;
    }
  });
});

async function ensureStudioTab(studioUrl) {
  const tabs = await chrome.tabs.query({ url: [`http://localhost:5174/*`, `http://localhost:5173/*`, `https://localhost:5173/*`] });
  if (tabs.length > 0 && tabs[0].id !== undefined && studioPort) {
    return tabs[0].id;
  }
  const waitReady = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('NO_STUDIO')), 10000);
    readyWaiters.push((id) => {
      clearTimeout(timer);
      resolve(id);
    });
  });
  if (tabs.length > 0 && tabs[0].id !== undefined) {
    studioTabId = tabs[0].id;
  } else {
    const created = await chrome.tabs.create({ url: studioUrl, active: false });
    studioTabId = created.id;
  }
  return await waitReady;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    if (msg.type === 'GET_STATUS') {
      sendResponse({ ...lastStatus, connected: Boolean(studioPort), studioTabId });
      return;
    }
    if (msg.type === 'START') {
      try {
        const consumerTabId = await ensureStudioTab(msg.studioUrl || 'http://localhost:5174/s1-capture/studio.html');
        const streamId = await new Promise((resolve, reject) => {
          chrome.tabCapture.getMediaStreamId(
            { targetTabId: msg.tabId, consumerTabId },
            (id) => {
              if (chrome.runtime.lastError || !id) {
                reject(new Error(chrome.runtime.lastError?.message || 'getMediaStreamId failed'));
              } else {
                resolve(id);
              }
            },
          );
        });
        studioPort.postMessage({
          ns: 'synpler',
          v: 1,
          from: 'ext',
          type: 'CAPTURE_START',
          payload: { streamId, mode: 'record', source: { tabId: msg.tabId, title: msg.title, url: msg.url } },
        });
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
      return;
    }
    if (msg.type === 'STOP') {
      studioPort?.postMessage({ ns: 'synpler', v: 1, from: 'ext', type: 'CAPTURE_STOP', payload: {} });
      sendResponse({ ok: true });
    }
  })();
  return true;
});
