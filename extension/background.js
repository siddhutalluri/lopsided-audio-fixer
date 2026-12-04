// Service worker: creates the offscreen document (where audio processing runs)
// and relays start/stop messages from the popup to it.

async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  await chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['USER_MEDIA'],
    justification: 'Rebalance the audio of the active tab so a lopsided stereo channel plays in both ears.'
  });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // Messages meant for the offscreen document are not ours to handle.
  if (msg.target === 'offscreen') return false;

  // The offscreen document reports the detected mode; store it for the popup.
  if (msg.target === 'background') {
    if (msg.type === 'mode') chrome.storage.session.set({ mode: msg.mode, note: msg.note || null });
    if (msg.type === 'levels') chrome.storage.session.set({ levels: { left: msg.left, right: msg.right } });
    return false;
  }

  (async () => {
    if (msg.type === 'start') {
      await ensureOffscreen();
      return chrome.runtime.sendMessage({
        target: 'offscreen',
        type: 'start',
        streamId: msg.streamId
      });
    }
    if (msg.type === 'override') {
      try {
        return await chrome.runtime.sendMessage({ target: 'offscreen', type: 'override', value: msg.value });
      } catch {
        return { ok: false, error: 'Fix this tab first, then choose a side.' };
      }
    }
    if (msg.type === 'stop') {
      await chrome.runtime.sendMessage({ target: 'offscreen', type: 'stop' });
      if (await chrome.offscreen.hasDocument()) {
        await chrome.offscreen.closeDocument();
      }
      return { ok: true };
    }
    return { ok: false, error: 'unknown message' };
  })().then(sendResponse, (err) => sendResponse({ ok: false, error: String(err) }));

  return true; // keep the channel open for the async response
});
