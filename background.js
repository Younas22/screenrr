// Toolbar icon click -> open the recorder page (reuse it if it is already open).
const RECORDER_URL = chrome.runtime.getURL("recorder.html");

chrome.action.onClicked.addListener(async () => {
  const views = await chrome.runtime.getContexts?.({ contextTypes: ["TAB"] }).catch(() => []);
  const open = (views || []).find((c) => c.documentUrl && c.documentUrl.startsWith(RECORDER_URL));
  if (open && open.tabId >= 0) {
    await chrome.tabs.update(open.tabId, { active: true });
    if (open.windowId >= 0) await chrome.windows.update(open.windowId, { focused: true });
    return;
  }
  chrome.tabs.create({ url: RECORDER_URL });
});
