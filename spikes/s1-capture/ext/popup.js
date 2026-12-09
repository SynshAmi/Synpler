const info = document.getElementById('info');
const statusEl = document.getElementById('status');

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

document.getElementById('start').addEventListener('click', async () => {
  const tab = await getActiveTab();
  if (!tab?.id) return;
  info.textContent = `Target: ${tab.title}`;
  const res = await chrome.runtime.sendMessage({
    type: 'START',
    tabId: tab.id,
    title: tab.title || '',
    url: tab.url || '',
    studioUrl: 'http://localhost:5174/s1-capture/studio.html',
  });
  statusEl.textContent = JSON.stringify(res, null, 2);
});

document.getElementById('stop').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'STOP' });
});

setInterval(async () => {
  const st = await chrome.runtime.sendMessage({ type: 'GET_STATUS' });
  statusEl.textContent = JSON.stringify(st, null, 2);
}, 300);
