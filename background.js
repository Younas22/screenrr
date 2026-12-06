// Screenrr service worker
// - opens / focuses the recorder page
// - keyboard shortcuts (Alt+S start/stop, Alt+P pause, Alt+B bar, Alt+R restart; Alt+H/Alt+M live in content.js)
// - starts a recording of the tab you are on straight from Alt+S (tabCapture), or shows Chrome's picker
// - REC badge on the toolbar icon

const RECORDER_URL = chrome.runtime.getURL("recorder.html");
const REC_KEY = "screenrr.rec";

// ------------------------------------------------------------ helpers
async function findRecorderTab() {
  const ctxs = await chrome.runtime.getContexts({ contextTypes: ["TAB"] }).catch(() => []);
  const c = ctxs.find((x) => x.documentUrl && x.documentUrl.startsWith(RECORDER_URL) && x.tabId >= 0);
  return c ? c.tabId : null;
}

let readyWaiters = [];
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type === "recorder-ready") {
    readyWaiters.forEach((r) => r(sender.tab?.id));
    readyWaiters = [];
  }
});

async function ensureRecorderTab({ focus = false } = {}) {
  let id = await findRecorderTab();
  if (id == null) {
    const ready = new Promise((res, rej) => {
      readyWaiters.push(res);
      setTimeout(() => rej(new Error("Recorder page did not load")), 15000);
    });
    const tab = await chrome.tabs.create({ url: RECORDER_URL, active: focus });
    await ready;
    id = tab.id;
  } else if (focus) {
    const t = await chrome.tabs.update(id, { active: true });
    if (t?.windowId >= 0) await chrome.windows.update(t.windowId, { focused: true });
  }
  return id;
}

async function getRec() {
  return (await chrome.storage.local.get(REC_KEY))[REC_KEY] || { state: "idle" };
}

function toRecorder(msg) {
  return chrome.runtime.sendMessage(msg).catch(() => {});
}

async function injectInto(tabId) {
  try { await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] }); return true; }
  catch { return false; }
}

async function toTab(tabId, msg) {
  try { await chrome.tabs.sendMessage(tabId, msg); }
  catch {
    if (await injectInto(tabId)) { try { await chrome.tabs.sendMessage(tabId, msg); } catch {} }
  }
}

// ------------------------------------------------------------ toolbar icon
chrome.action.onClicked.addListener(() => ensureRecorderTab({ focus: true }));

// ------------------------------------------------------------ install / startup
chrome.runtime.onInstalled.addListener(async () => {
  await chrome.storage.local.set({ [REC_KEY]: { state: "idle" } });
  // Put the overlay into tabs that were already open before install
  const tabs = await chrome.tabs.query({});
  for (const t of tabs) if (t.id >= 0 && /^(https?|file):/.test(t.url || "")) injectInto(t.id);
});
chrome.runtime.onStartup.addListener(() => chrome.storage.local.set({ [REC_KEY]: { state: "idle" } }));

// Recorder page closed while recording -> reset state
chrome.tabs.onRemoved.addListener(async () => {
  const rec = await getRec();
  if (rec.state !== "idle" && (await findRecorderTab()) == null) {
    chrome.storage.local.set({ [REC_KEY]: { state: "idle" } });
    // The recorder tab was closed mid-recording: open it again so the recovered video is right there
    chrome.tabs.create({ url: RECORDER_URL, active: true });
  }
});

// ------------------------------------------------------------ badge
function paintBadge(rec) {
  const s = rec?.state || "idle";
  chrome.action.setBadgeText({ text: s === "recording" ? "REC" : s === "paused" ? "II" : "" });
  chrome.action.setBadgeBackgroundColor({ color: s === "paused" ? "#a16207" : "#dc2626" });
}
chrome.storage.onChanged.addListener((ch, area) => {
  if (area === "local" && ch[REC_KEY]) paintBadge(ch[REC_KEY].newValue);
});

// ------------------------------------------------------------ shortcuts
let lastRestartPress = 0;
chrome.commands.onCommand.addListener(async (command, tab) => {
  try {
    if (command === "toggle-record") {
      const rec = await getRec();
      if (rec.state === "idle") await startFromShortcut(tab);
      else toRecorder({ type: "control", action: "stop" });
    } else if (command === "toggle-pause") {
      toRecorder({ type: "control", action: "toggle-pause" });
    } else if (command === "toggle-bar") {
      const v = (await chrome.storage.local.get("screenrr.barHidden"))["screenrr.barHidden"];
      await chrome.storage.local.set({ "screenrr.barHidden": !v });
      if (tab?.id >= 0) toTab(tab.id, { type: "toast", text: !v ? "Bar hidden · Alt+B to show" : "Bar shown" });
    } else if (command === "restart") {
      const rec = await getRec();
      if (rec.state === "idle") return;
      const now = Date.now();
      if (now - lastRestartPress < 2500) { lastRestartPress = 0; toRecorder({ type: "control", action: "restart" }); }
      else { lastRestartPress = now; if (tab?.id >= 0) toTab(tab.id, { type: "toast", text: "Press Alt+R again to restart from zero" }); }
    }
  } catch (e) {
    console.error("Screenrr shortcut failed:", e);
  }
});

async function startFromShortcut(activeTab) {
  const st = await chrome.storage.local.get(["screenrr.source", "screenrr.sysAudio"]);
  const source = st["screenrr.source"] || "browser";
  const sysAudio = st["screenrr.sysAudio"] !== false;

  const recTabId = await ensureRecorderTab();
  const canCaptureTab =
    activeTab && activeTab.id >= 0 && activeTab.id !== recTabId && /^(https?|file):/.test(activeTab.url || "");

  if (source === "browser" && canCaptureTab) {
    // Record exactly the tab you are looking at - no picker needed
    try {
      const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: activeTab.id, consumerTabId: recTabId });
      toRecorder({ type: "start", kind: "tab", streamId, tabId: activeTab.id, title: activeTab.title || "" });
      return;
    } catch (e) {
      console.warn("Direct tab capture not allowed here, showing the picker instead:", e.message);
    }
  }

  // Entire screen / window (or a tab when you're on a page that can't be captured): Chrome's picker
  const recTab = await chrome.tabs.get(recTabId);
  const types = source === "monitor" ? ["screen"] : source === "window" ? ["window"] : ["tab"];
  if (sysAudio) types.push("audio");
  chrome.desktopCapture.chooseDesktopMedia(types, recTab, (streamId, opts) => {
    if (!streamId) return; // cancelled
    toRecorder({ type: "start", kind: "desktop", streamId, audio: !!opts?.canRequestAudioTrack });
  });
}
