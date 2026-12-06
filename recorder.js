// Screenrr recorder page.
// Video: getDisplayMedia (tab / screen / window) -> MediaRecorder, high bitrate, H.264 MP4 when available.
// Audio: chosen mic -> high-pass -> AI denoiser (GTCRN or RNNoise, WASM) -> noise gate -> EQ -> compressor
//        -> limiter, mixed with tab/system sound. Everything is cleaned live, nothing to fix later.
// Storage: recording streams to disk (Origin Private File System) while recording, so long recordings
//          do not fill RAM and nothing is lost if the tab crashes; then saved where you choose.

import { openEditor, initEditor } from "./editor.js";
import { GtcrnWorkletNode, loadGtcrn, RnnoiseWorkletNode, loadRnnoise } from "./vendor/noise-suppressor/index.js";

const VENDOR = "./vendor/noise-suppressor/";
const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------- settings
const DEFAULTS = {
  source: "browser", sysAudio: true, sysVol: 100,
  quality: "native", fps: "30", bitrate: "high", hint: "detail", format: "mp4",
  micId: "", denoise: "gtcrn", gate: true, gateThr: -50, gain: 4,
  echo: false, chromeNs: false, presence: true,
  baseName: "Recording", saveMode: "ask", countdownOn: true,
  fxToolbar: true, fxHalo: true, fxClicks: true, afterRec: "edit",
};
const S = { ...DEFAULTS, ...safeJSON(localStorage.getItem("screenrr.settings")) };
function save() {
  localStorage.setItem("screenrr.settings", JSON.stringify(S));
  // the service worker and the on-page overlay read these
  chrome.storage.local.set({
    "screenrr.source": S.source, "screenrr.sysAudio": S.sysAudio,
    "screenrr.fx": { toolbar: S.fxToolbar, halo: S.fxHalo, clicks: S.fxClicks },
  });
}
function safeJSON(t) { try { return JSON.parse(t) || {}; } catch { return {}; } }

const QUALITY = {
  native: [3840, 2160], "2160": [3840, 2160], "1440": [2560, 1440], "1080": [1920, 1080], "720": [1280, 720],
};

// ---------------------------------------------------------------- state
let ctx = null;            // AudioContext @ 48 kHz
let micOut = null;         // GainNode: fully processed mic
let analyser = null;
let mic = { stream: null, nodes: [], denoiser: null, gate: null, makeup: null };
const wasm = {};           // cached wasm binaries
const modulesLoaded = new Set();
let monitorOn = false;

let rec = null;            // active recording state
let micBusy = Promise.resolve();

// ---------------------------------------------------------------- UI helpers
function status(text, cls = "") { const el = $("status"); el.textContent = text; el.className = "status " + cls; }
function bindSeg(id, key, onChange) {
  const seg = $(id);
  const paint = () => seg.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.v === S[key]));
  seg.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b || b.disabled) return;
    S[key] = b.dataset.v; save(); paint(); onChange?.();
  });
  paint();
}
function bindSelect(id, key, onChange) {
  const el = $(id); el.value = S[key];
  el.addEventListener("change", () => { S[key] = el.value; save(); onChange?.(); });
}
function bindCheck(id, key, onChange) {
  const el = $(id); el.checked = !!S[key];
  el.addEventListener("change", () => { S[key] = el.checked; save(); onChange?.(); });
}
function bindRange(id, key, fmt, onInput) {
  const el = $(id), out = $(id + "Out");
  el.value = S[key]; if (out) out.textContent = fmt(S[key]);
  el.addEventListener("input", () => { S[key] = Number(el.value); if (out) out.textContent = fmt(S[key]); save(); onInput?.(); });
}
function fmtBytes(n) {
  if (n > 1e9) return (n / 1e9).toFixed(2) + " GB";
  if (n > 1e6) return (n / 1e6).toFixed(1) + " MB";
  return Math.max(1, Math.round(n / 1e3)) + " KB";
}
function fmtTime(ms) {
  const s = Math.floor(ms / 1000);
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map((v) => String(v).padStart(2, "0")).join(":");
}
function stamp() {
  const d = new Date(), p = (v) => String(v).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}
function cleanName(s) { return (s || "Recording").replace(/[\\/:*?"<>|#&']+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "Recording"; }

// ---------------------------------------------------------------- audio engine
async function ensureCtx() {
  if (ctx) return ctx;
  ctx = new AudioContext({ sampleRate: 48000, latencyHint: "interactive" });
  micOut = ctx.createGain();
  analyser = ctx.createAnalyser();
  analyser.fftSize = 2048;
  micOut.connect(analyser);
  await ctx.audioWorklet.addModule("noise-gate.js");
  return ctx;
}

async function makeDenoiser(kind) {
  if (kind === "gtcrn") {
    wasm.gtcrn ??= await loadGtcrn({ url: VENDOR + "gtcrn.wasm" });
    if (!modulesLoaded.has("gtcrn")) { await ctx.audioWorklet.addModule(VENDOR + "gtcrn/workletProcessor.js"); modulesLoaded.add("gtcrn"); }
    return new GtcrnWorkletNode(ctx, { maxChannels: 1, wasmBinary: wasm.gtcrn });
  }
  if (kind === "rnnoise") {
    wasm.rnnoise ??= await loadRnnoise({ url: VENDOR + "rnnoise.wasm", simdUrl: VENDOR + "rnnoise_simd.wasm" });
    if (!modulesLoaded.has("rnnoise")) { await ctx.audioWorklet.addModule(VENDOR + "rnnoise/workletProcessor.js"); modulesLoaded.add("rnnoise"); }
    return new RnnoiseWorkletNode(ctx, { maxChannels: 1, wasmBinary: wasm.rnnoise });
  }
  return null;
}

function teardownMic() {
  for (const n of mic.nodes) { try { n.disconnect(); } catch {} }
  try { mic.denoiser?.destroy?.(); } catch {}
  mic.stream?.getTracks().forEach((t) => t.stop());
  mic = { stream: null, nodes: [], denoiser: null, gate: null, makeup: null };
}

// Serialised so quick setting changes never build two chains at once.
function setupMic() { micBusy = micBusy.then(buildMic, buildMic); return micBusy; }

async function buildMic() {
  await ensureCtx();
  teardownMic();
  if (S.micId === "none") { $("meterHint").textContent = "No microphone - only screen sound will be recorded."; return; }

  const audio = {
    channelCount: { ideal: 1 },
    sampleRate: { ideal: 48000 },
    echoCancellation: S.echo,
    noiseSuppression: S.chromeNs,
    autoGainControl: false, // we level the voice ourselves, Chrome's AGC pumps the background noise up
  };
  if (S.micId) audio.deviceId = { exact: S.micId };
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio });
  } catch (e) {
    if (S.micId && (e.name === "OverconstrainedError" || e.name === "NotFoundError")) {
      delete audio.deviceId; S.micId = ""; save();
      stream = await navigator.mediaDevices.getUserMedia({ audio });
    } else throw e;
  }
  mic.stream = stream;

  const src = ctx.createMediaStreamSource(stream);
  const mono = ctx.createGain();
  mono.channelCount = 1; mono.channelCountMode = "explicit"; mono.channelInterpretation = "speakers";

  // Traffic rumble / engine / AC hum lives below ~90 Hz; a voice has nothing useful there.
  const hp1 = ctx.createBiquadFilter(); hp1.type = "highpass"; hp1.frequency.value = 85; hp1.Q.value = 0.707;
  const hp2 = ctx.createBiquadFilter(); hp2.type = "highpass"; hp2.frequency.value = 85; hp2.Q.value = 0.707; // 24 dB/oct total

  let denoiser = null;
  if (S.denoise !== "off") {
    try { denoiser = await makeDenoiser(S.denoise); }
    catch (e) { console.error(e); status("AI noise removal could not start: " + e.message, "err"); }
  }

  const gate = new AudioWorkletNode(ctx, "noise-gate", {
    numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
    parameterData: { threshold: S.gateThr, enabled: S.gate ? 1 : 0 },
  });

  // Gentle clarity: cut boxiness, add presence, tame harsh hiss.
  const mud = ctx.createBiquadFilter(); mud.type = "peaking"; mud.frequency.value = 300; mud.Q.value = 1; mud.gain.value = S.presence ? -2 : 0;
  const pres = ctx.createBiquadFilter(); pres.type = "peaking"; pres.frequency.value = 3500; pres.Q.value = 0.9; pres.gain.value = S.presence ? 2.5 : 0;
  const air = ctx.createBiquadFilter(); air.type = "lowpass"; air.frequency.value = 16000; air.Q.value = 0.707;

  // Leveler: keeps soft and loud words even (podcast style).
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -22; comp.knee.value = 8; comp.ratio.value = 3.5; comp.attack.value = 0.005; comp.release.value = 0.18;
  const makeup = ctx.createGain(); makeup.gain.value = dbToGain(S.gain);
  // Brick-wall-ish limiter: no clipping even if you shout.
  const lim = ctx.createDynamicsCompressor();
  lim.threshold.value = -2; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.001; lim.release.value = 0.06;

  const chain = [src, mono, hp1, hp2, ...(denoiser ? [denoiser] : []), gate, mud, pres, air, comp, makeup, lim];
  for (let i = 0; i < chain.length - 1; i++) chain[i].connect(chain[i + 1]);
  lim.connect(micOut);

  mic.nodes = chain; mic.denoiser = denoiser; mic.gate = gate; mic.makeup = makeup;
  const label = stream.getAudioTracks()[0]?.label || "microphone";
  $("meterHint").textContent = `Using: ${label}` + (denoiser ? "  ·  AI noise removal on" : "");
}

function dbToGain(db) { return Math.pow(10, db / 20); }

// Live tweaks without rebuilding the chain
function applyGate() {
  if (!mic.gate) return;
  mic.gate.parameters.get("threshold").setValueAtTime(S.gateThr, ctx.currentTime);
  mic.gate.parameters.get("enabled").setValueAtTime(S.gate ? 1 : 0, ctx.currentTime);
  paintGateMark();
}
function applyGain() { mic.makeup?.gain.setTargetAtTime(dbToGain(S.gain), ctx.currentTime, 0.05); }

// ---------------------------------------------------------------- level meter
const meterBuf = new Float32Array(2048);
function meterLoop() {
  if (analyser) {
    analyser.getFloatTimeDomainData(meterBuf);
    let peak = 0;
    for (let i = 0; i < meterBuf.length; i++) peak = Math.max(peak, Math.abs(meterBuf[i]));
    const db = 20 * Math.log10(peak || 1e-6);
    const pct = Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
    const bar = $("meterBar");
    bar.style.width = pct + "%";
    bar.style.background = pct > 85 ? "var(--red)" : pct > 60 ? "var(--yellow)" : "var(--green)";
  }
  requestAnimationFrame(meterLoop);
}
function paintGateMark() {
  // gate acts on the signal before leveling; approximate its position on the meter
  $("gateMark").style.left = Math.max(0, Math.min(100, ((S.gateThr + 60) / 60) * 100)) + "%";
  $("gateMark").style.display = S.gate ? "block" : "none";
  $("gateRow").style.display = S.gate ? "flex" : "none";
}

// ---------------------------------------------------------------- devices
async function refreshMics() {
  const sel = $("mic");
  let devices = await navigator.mediaDevices.enumerateDevices();
  const inputs = devices.filter((d) => d.kind === "audioinput" && d.deviceId !== "default" && d.deviceId !== "communications");
  sel.innerHTML = "";
  sel.append(new Option("System default mic", ""));
  inputs.forEach((d, i) => sel.append(new Option(d.label || `Microphone ${i + 1}`, d.deviceId)));
  sel.append(new Option("No microphone", "none"));
  if (![...sel.options].some((o) => o.value === S.micId)) { S.micId = ""; save(); }
  sel.value = S.micId;
}

// ---------------------------------------------------------------- mic test & monitor
$("testMic").addEventListener("click", async () => {
  const btn = $("testMic");
  try {
    await ensureCtx(); await ctx.resume();
    if (!mic.stream) await setupMic();
    const dest = ctx.createMediaStreamDestination();
    micOut.connect(dest);
    const mr = new MediaRecorder(dest.stream, { mimeType: "audio/webm;codecs=opus", audioBitsPerSecond: 256000 });
    const parts = [];
    mr.ondataavailable = (e) => e.data.size && parts.push(e.data);
    mr.onstop = () => {
      micOut.disconnect(dest);
      const a = $("testAudio");
      if (a.src) URL.revokeObjectURL(a.src);
      a.src = URL.createObjectURL(new Blob(parts, { type: "audio/webm" }));
      a.hidden = false; a.play();
      btn.disabled = false; btn.textContent = "Test mic (5 s)";
    };
    btn.disabled = true;
    mr.start();
    for (let s = 5; s > 0; s--) { btn.textContent = `Speak now... ${s}`; await sleep(1000); }
    mr.stop();
  } catch (e) { btn.disabled = false; btn.textContent = "Test mic (5 s)"; status("Mic test failed: " + e.message, "err"); }
});

$("monitor").addEventListener("click", async () => {
  await ensureCtx(); await ctx.resume();
  monitorOn = !monitorOn;
  if (monitorOn) micOut.connect(ctx.destination); else micOut.disconnect(ctx.destination);
  $("monitor").classList.toggle("on", monitorOn);
  $("monitor").textContent = monitorOn ? "Stop listening" : "Listen live (headphones)";
});

// ---------------------------------------------------------------- recording
function pickFormat() {
  const mp4 = [
    'video/mp4;codecs="avc1.640033,mp4a.40.2"',
    'video/mp4;codecs="avc1.640033,opus"',
    "video/mp4;codecs=avc1,mp4a.40.2",
    "video/mp4;codecs=avc1,opus",
    "video/mp4",
  ];
  const webm = ["video/webm;codecs=vp9,opus", "video/webm;codecs=h264,opus", "video/webm;codecs=vp8,opus", "video/webm"];
  const order = S.format === "mp4" ? [...mp4, ...webm] : [...webm, ...mp4];
  const mime = order.find((m) => MediaRecorder.isTypeSupported(m));
  if (!mime) throw new Error("This Chrome cannot record video. Please update Chrome.");
  return { mime, ext: mime.startsWith("video/mp4") ? "mp4" : "webm" };
}

function videoBitrate(w, h, fps) {
  const bpp = S.bitrate === "ultra" ? 0.2 : 0.12; // bits per pixel per frame
  return Math.round(Math.min(80e6, Math.max(5e6, w * h * fps * bpp)));
}

// Tell the overlay in every tab (and the badge) what is going on
function publish(state, extra = {}) {
  const v = { state, ...extra };
  if (rec && (state === "recording" || state === "paused")) {
    Object.assign(v, { startedAt: rec.startedAt, pausedTotal: rec.pausedTotal, pausedAt: rec.pausedAt || 0 });
  }
  chrome.storage.local.set({ "screenrr.rec": v });
}

// ext = { kind: "tab" | "desktop", streamId, audio } when started from the Alt+S shortcut
async function acquireFromStreamId(ext) {
  const [W, H] = QUALITY[S.quality];
  const fps = Number(S.fps);
  const src = ext.kind === "tab" ? "tab" : "desktop";
  const video = { mandatory: { chromeMediaSource: src, chromeMediaSourceId: ext.streamId, maxWidth: W, maxHeight: H, maxFrameRate: fps } };
  const wantAudio = S.sysAudio && (ext.kind === "tab" || ext.audio);
  const audio = wantAudio ? { mandatory: { chromeMediaSource: src, chromeMediaSourceId: ext.streamId } } : false;
  try {
    return await navigator.mediaDevices.getUserMedia({ video, audio });
  } catch (e) {
    if (audio) return await navigator.mediaDevices.getUserMedia({ video, audio: false });
    throw e;
  }
}

async function startRecording(ext = null) {
  if (rec) return;
  const btn = $("startBtn");
  btn.disabled = true;
  try {
    await ensureCtx(); await ctx.resume();
    if (!mic.stream && S.micId !== "none") await setupMic();

    const [W, H] = QUALITY[S.quality];
    const fps = Number(S.fps);
    const display = ext ? await acquireFromStreamId(ext) : await navigator.mediaDevices.getDisplayMedia({
      video: {
        displaySurface: S.source,
        // "native": only a ceiling, so Chrome keeps the source's real size (no blurry upscaling)
        ...(S.quality === "native" ? { width: { max: W }, height: { max: H } } : { width: { ideal: W, max: W }, height: { ideal: H, max: H } }),
        frameRate: { ideal: fps, max: fps },
        cursor: "always",
      },
      audio: S.sysAudio ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false, suppressLocalAudioPlayback: false } : false,
      systemAudio: S.sysAudio ? "include" : "exclude",
      selfBrowserSurface: "exclude",
      surfaceSwitching: "include",
      monitorTypeSurfaces: "include",
      preferCurrentTab: false,
    });

    const vTrack = display.getVideoTracks()[0];
    vTrack.contentHint = S.hint;
    const vs = vTrack.getSettings();

    const surface = ext ? (ext.kind === "tab" ? "browser" : vs.displaySurface || S.source) : vs.displaySurface || S.source;

    // Real frame size (getSettings can report the request, the decoded frame is the truth)
    const probe = document.createElement("video");
    probe.muted = true; probe.srcObject = new MediaStream([vTrack]);
    await Promise.race([new Promise((r) => (probe.onloadedmetadata = r)), sleep(2000)]);
    const w = probe.videoWidth || vs.width || W, h = probe.videoHeight || vs.height || H, realFps = Math.round(vs.frameRate || fps);
    probe.srcObject = null;
    showLivePreview(vTrack, surface);

    // Mix: processed mic + tab/system sound
    const dest = ctx.createMediaStreamDestination();
    dest.channelCount = 2;
    const mix = ctx.createGain();
    mix.connect(dest);
    // loudness map for the editor's waveform (measured live, on the audio thread)
    const tap = new AudioWorkletNode(ctx, "level-tap", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
    mix.connect(tap); tap.connect(ctx.destination); // outputs silence; connection keeps it running
    if (mic.stream) micOut.connect(mix);
    let sysNodes = [mix, tap], sysGain = null;
    const sysTrack = display.getAudioTracks()[0];
    if (sysTrack) {
      const sSrc = ctx.createMediaStreamSource(new MediaStream([sysTrack]));
      const sGain = ctx.createGain(); sGain.gain.value = S.sysVol / 100;
      sSrc.connect(sGain).connect(mix);
      sysNodes.push(sSrc, sGain);
      sysGain = sGain;
      // Chrome mutes a tab recorded via the shortcut - play its sound back so you can still hear it
      if (ext?.kind === "tab") sSrc.connect(ctx.destination);
    }

    const { mime, ext: fileExt } = pickFormat();
    const vbps = videoBitrate(w, h, realFps);
    const mixed = new MediaStream([vTrack, ...dest.stream.getAudioTracks()]);

    rec = {
      display, dest, mix, tap, levels: [], sysNodes, sysGain, mixed, mime, fileExt, vbps, surface,
      recorder: null, writable: null, fileHandle: null, name: "", bytes: 0,
      writeChain: Promise.resolve(), writeError: null,
      startedAt: 0, pausedAt: 0, pausedTotal: 0, timer: null,
    };
    await openSegment(rec);
    vTrack.addEventListener("ended", () => stopRecording()); // Chrome's "Stop sharing" bar

    const surfaceName = { browser: "Tab", monitor: "Entire screen", window: "Window" }[surface] || surface;
    $("recInfo").textContent =
      `${surfaceName} · ${w}×${h} @ ${realFps} fps · ${(vbps / 1e6).toFixed(1)} Mbps · ${fileExt.toUpperCase()}` +
      ` · mic ${mic.stream ? (S.denoise !== "off" ? "AI clean" : "on") : "off"} · sound ${sysTrack ? "on" : "off"}`;
    if (S.sysAudio && !sysTrack) status("No tab/computer sound was shared - tick 'Share audio' in Chrome's picker next time.", "err");

    if (ctx.state !== "running") status("Audio engine is paused by Chrome - click anywhere on this page once, then record again.", "err");
    if (S.countdownOn) { publish("countdown", { until: Date.now() + 3000 }); await countdown(3); }
    if (!rec || vTrack.readyState === "ended") { if (rec) await finishRecording(); return; }

    rec.tap.port.onmessage = (e) => { if (rec?.tap) rec.levels.push(e.data); };
    rec.recorder.start(1000);
    rec.tap.port.postMessage("on");
    rec.startedAt = Date.now();
    rec.timer = setInterval(tick, 250);
    chrome.storage.local.set({ "screenrr.barHidden": false });
    publish("recording");
    injectOverlayEverywhere();
    setRecordingUI(true);
    if (!$("status").classList.contains("err")) status("● Recording", "rec");
  } catch (e) {
    console.error(e);
    if (rec) await abortRecording();
    publish("idle");
    status(e.name === "NotAllowedError" ? "Cancelled - nothing was recorded." : "Could not start: " + e.message, e.name === "NotAllowedError" ? "" : "err");
    setRecordingUI(false);
  } finally {
    btn.disabled = !!rec;
  }
}

// Make sure every open tab has a working copy of the control bar (e.g. tabs opened before an update)
async function injectOverlayEverywhere() {
  try {
    const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*", "file:///*"] });
    for (const t of tabs) chrome.scripting.executeScript({ target: { tabId: t.id }, files: ["content.js"] }).catch(() => {});
  } catch {}
}

// Name of the recording in progress. If the page is closed or crashes, it stays set, so next time
// we can say "this one was interrupted, here it is".
const ACTIVE_KEY = "screenrr.active";
function markActive(name) { if (name) localStorage.setItem(ACTIVE_KEY, name); else localStorage.removeItem(ACTIVE_KEY); }
const recoveredName = () => (rec ? null : localStorage.getItem(ACTIVE_KEY));

// ---------------------------------------------------------------- crash-safe disk writer
// Every chunk goes straight into the final file from a worker (sync access handle, no temp file),
// so closing the tab or a crash never throws the recording away.
class DiskWriter {
  constructor(name) { this.name = name; this.seq = 0; this.waiting = new Map(); this.queue = Promise.resolve(); this.error = null; }
  async open() {
    try {
      this.worker = new Worker("writer-worker.js");
      this.worker.onmessage = (e) => { const w = this.waiting.get(e.data.id); if (w) { this.waiting.delete(e.data.id); e.data.ok ? w.res(e.data) : w.rej(new Error(e.data.error)); } };
      this.worker.onerror = (e) => { this.error ??= new Error(e.message || "writer crashed"); };
      await this.call({ type: "open", name: this.name });
      this.mode = "sync";
    } catch (e) {
      // Fallback (older Chrome): normal writable stream
      console.warn("Sync writer unavailable, falling back:", e);
      this.worker?.terminate(); this.worker = null;
      const fh = await (await navigator.storage.getDirectory()).getFileHandle(this.name, { create: true });
      this.writable = await fh.createWritable();
      this.mode = "stream";
    }
  }
  call(msg, transfer = []) {
    const id = ++this.seq;
    return new Promise((res, rej) => { this.waiting.set(id, { res, rej }); this.worker.postMessage({ ...msg, id }, transfer); });
  }
  write(blob) {
    this.queue = this.queue.then(async () => {
      if (this.mode === "sync") { const buf = await blob.arrayBuffer(); await this.call({ type: "write", buf }, [buf]); }
      else await this.writable.write(blob);
    }).catch((err) => { this.error ??= err; });
    return this.queue;
  }
  pending() { return this.waiting.size; }
  async close() {
    await this.queue;
    if (this.mode === "sync") { await this.call({ type: "close" }); this.worker.terminate(); this.worker = null; }
    else await this.writable.close();
  }
  async abort() {
    try { await this.queue; } catch {}
    try { if (this.mode === "sync") { await this.call({ type: "close" }); this.worker.terminate(); } else await this.writable.abort(); } catch {}
    this.worker = null;
  }
}

// A "segment" = one output file + one MediaRecorder on the same captured streams.
// Restart throws the current segment away and opens a fresh one - no need to pick the screen again.
async function openSegment(r) {
  r.name = `${cleanName(S.baseName)} ${stamp()}.${r.fileExt}`;
  const root = await navigator.storage.getDirectory();
  r.writable = new DiskWriter(r.name);
  await r.writable.open();
  r.fileHandle = await root.getFileHandle(r.name);
  r.bytes = 0; r.writeChain = Promise.resolve(); r.writeError = null; r.lastData = Date.now();
  markActive(r.name);
  const recorder = new MediaRecorder(r.mixed, { mimeType: r.mime, videoBitsPerSecond: r.vbps, audioBitsPerSecond: 256000 });
  recorder.ondataavailable = (e) => {
    if (!e.data.size) return;
    r.bytes += e.data.size;
    r.lastData = Date.now();
    r.writeChain = r.writable.write(e.data).then(() => { if (r.writable.error) r.writeError ??= r.writable.error; });
  };
  recorder.onstop = () => { if (!r.restarting) finishRecording(); };
  recorder.onerror = (e) => { status("Recorder error: " + (e.error?.message || "unknown"), "err"); stopRecording(); };
  r.recorder = recorder;
}

let restarting = false;
async function restartRecording() {
  const r = rec;
  if (!r || restarting || !r.recorder || r.recorder.state === "inactive") return;
  restarting = true; r.restarting = true;
  try {
    status("Restarting...");
    await new Promise((res) => { r.recorder.addEventListener("stop", res, { once: true }); r.recorder.stop(); });
    await r.writeChain.catch(() => {});
    try { await r.writable.abort(); } catch {}
    try { await (await navigator.storage.getDirectory()).removeEntry(r.name); } catch {}
    r.restarting = false;
    await openSegment(r);
    r.pausedAt = 0; r.pausedTotal = 0;
    $("pauseBtn").textContent = "Pause";
    if (S.countdownOn) { publish("countdown", { until: Date.now() + 3000 }); await countdown(3); }
    if (rec !== r) return;
    r.levels.length = 0;
    r.recorder.start(1000);
    r.tap.port.postMessage("on");
    r.startedAt = Date.now();
    publish("recording"); tick();
    status("● Recording (restarted)", "rec");
  } catch (e) {
    console.error(e); status("Restart failed: " + e.message, "err");
  } finally { restarting = false; }
}

function showLivePreview(track, surface) {
  const pv = $("preview"), empty = $("empty");
  pv.removeAttribute("src"); pv.controls = false; pv.muted = true;
  if (surface === "monitor") {
    // Showing the whole screen inside itself makes an endless mirror and makes the screen feel stuck
    pv.srcObject = null;
    empty.innerHTML = "<b>Recording your entire screen</b><br>Live preview is off here so the screen doesn't mirror itself.<br>Use the bar on any tab, or <kbd>Alt+S</kbd> to stop.";
    empty.hidden = false;
  } else {
    pv.srcObject = new MediaStream([track]); pv.play().catch(() => {});
    empty.hidden = true;
  }
}

async function countdown(n) {
  const el = $("countdown"); el.hidden = false; el.textContent = n;
  for (let i = n; i > 0; i--) { el.textContent = i; await sleep(1000); }
  el.hidden = true;
}

function tick() {
  if (!rec) return;
  const now = rec.pausedAt || Date.now();
  const t = fmtTime(now - rec.startedAt - rec.pausedTotal);
  $("timer").textContent = t;
  document.title = (rec.pausedAt ? "❚❚ " : "● ") + t + " · Screenrr";
  $("recInfo").dataset.size = fmtBytes(rec.bytes);
  if (rec.writeError) { status("Disk write failed: " + rec.writeError.message, "err"); stopRecording(); return; }
  // Watchdog: while recording, data must keep arriving every second
  if (rec.recorder?.state === "recording") {
    const quiet = Date.now() - (rec.lastData || rec.startedAt);
    if (quiet > 6000) { try { rec.recorder.requestData(); } catch {} }
    if (quiet > 20000 && !rec.warnedStall) {
      rec.warnedStall = true;
      status("Recording seems stuck - press Stop to keep what is recorded so far.", "err");
    } else if (quiet < 3000 && rec.warnedStall) { rec.warnedStall = false; status("● Recording", "rec"); }
  }
}

function togglePause() {
  if (!rec) return;
  const r = rec.recorder;
  if (r.state === "recording") { r.pause(); rec.tap?.port.postMessage("off"); rec.pausedAt = Date.now(); $("pauseBtn").textContent = "Resume"; status("Paused"); publish("paused"); }
  else if (r.state === "paused") { r.resume(); rec.tap?.port.postMessage("on"); rec.pausedTotal += Date.now() - rec.pausedAt; rec.pausedAt = 0; $("pauseBtn").textContent = "Pause"; status("● Recording", "rec"); publish("recording"); }
  tick();
}

function stopRecording() {
  if (!rec) return;
  if (rec.recorder.state !== "inactive") rec.recorder.stop(); // -> onstop -> finishRecording
  else finishRecording();
}

function releaseCapture(r) {
  clearInterval(r.timer);
  publish("idle");
  document.title = "Screenrr - Clear Screen Recorder";
  r.display.getTracks().forEach((t) => t.stop());
  try { micOut.disconnect(r.mix); } catch {}
  try { r.tap.port.postMessage("off"); r.tap.port.onmessage = null; } catch {}
  r.sysNodes.forEach((n) => { try { n.disconnect(); } catch {} });
  $("preview").srcObject = null;
  $("empty").textContent = "Your recording preview appears here";
}

async function abortRecording() {
  const r = rec; rec = null;
  releaseCapture(r);
  try { await r.writable.abort(); } catch {}
  try { await (await navigator.storage.getDirectory()).removeEntry(r.name); } catch {}
  markActive(null);
}

let finishing = false;
async function finishRecording() {
  if (!rec || finishing) return;
  finishing = true;
  const r = rec;
  try {
    releaseCapture(r);
    status("Finishing file...");
    await r.writeChain;
    await r.writable.close();
    markActive(null);
    try { await kvSet("levels:" + r.name, Float32Array.from(r.levels)); } catch {}
    rec = null;
    setRecordingUI(false);
    if (r.writeError) throw r.writeError;
    const file = await r.fileHandle.getFile();
    showPlayback(file);
    const dur = (r.pausedAt || Date.now()) - r.startedAt - r.pausedTotal;
    status(`Recorded ${fmtTime(dur)} · ${fmtBytes(file.size)}`, "ok");
    await renderPending();
    if (S.afterRec === "edit") await editRecording(r.name, file);
    else await saveRecording(r.name, true);
  } catch (e) {
    console.error(e);
    status("Problem finishing the recording: " + e.message, "err");
    rec = null; setRecordingUI(false);
    await renderPending();
  } finally { finishing = false; }
}

function showPlayback(file) {
  const pv = $("preview");
  if (pv.dataset.url) URL.revokeObjectURL(pv.dataset.url);
  const url = URL.createObjectURL(file);
  pv.dataset.url = url;
  pv.srcObject = null; pv.src = url; pv.muted = false; pv.controls = true;
  $("empty").hidden = true;
}

function setRecordingUI(on) {
  $("startBtn").disabled = on;
  $("pauseBtn").disabled = !on; $("pauseBtn").textContent = "Pause";
  $("stopBtn").disabled = !on;
  $("restartBtn").disabled = !on;
  // settings that need a rebuild are locked while recording
  for (const id of ["mic", "denoise", "echo", "chromeNs", "presence", "quality", "fps", "bitrate", "hint", "format", "sysAudio", "testMic"]) $(id).disabled = on;
  document.querySelectorAll("#sourceSeg button").forEach((b) => (b.disabled = on));
  if (!on) { $("timer").textContent = "00:00:00"; }
}

// ---------------------------------------------------------------- saving
// Recordings live in OPFS until saved. Saved ones are remembered and cleaned up later
// (not immediately, so the preview keeps playing).
const SAVED_KEY = "screenrr.saved";
const savedSet = () => new Set(safeJSONArr(localStorage.getItem(SAVED_KEY)));
function safeJSONArr(t) { try { const v = JSON.parse(t); return Array.isArray(v) ? v : []; } catch { return []; } }
function markSaved(name) { const s = savedSet(); s.add(name); localStorage.setItem(SAVED_KEY, JSON.stringify([...s])); if (!rec && localStorage.getItem(ACTIVE_KEY) === name) markActive(null); }

async function cleanupSaved() {
  const root = await navigator.storage.getDirectory();
  const s = savedSet(), keep = [];
  for (const n of s) {
    const inUse = $("preview").dataset.name === n;
    if (inUse) { keep.push(n); continue; }
    try { await root.removeEntry(n); } catch {}
  }
  localStorage.setItem(SAVED_KEY, JSON.stringify(keep));
}

async function editRecording(name, file) {
  if (!file) file = await (await (await navigator.storage.getDirectory()).getFileHandle(name)).getFile();
  status("Edit your video, or save it as it is");
  const levels = await kvGet("levels:" + name).catch(() => null);
  await openEditor({
    file, name, levels, pickFormat, bitrate: (w, h, fps) => videoBitrate(w, h, fps),
    onSaveOriginal: () => saveRecording(name, false),
    onExported: async (newName, keepOriginal) => {
      if (!keepOriginal) markSaved(name);
      await renderPending();
      const f = await (await (await navigator.storage.getDirectory()).getFileHandle(newName)).getFile();
      showPlayback(f);
      await saveRecording(newName, false);
    },
  });
}

async function saveRecording(name, auto = false) {
  const root = await navigator.storage.getDirectory();
  const file = await (await root.getFileHandle(name)).getFile();
  $("preview").dataset.name = name;
  if (S.saveMode === "folder") {
    const ok = await saveToFolder(file, name, auto);
    if (ok) return;
    if (auto) return; // needs a click; the Save buttons in the list handle it
  }
  await saveWithDialog(file, name);
}

function saveWithDialog(file, name) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    chrome.downloads.download({ url, filename: name, saveAs: true, conflictAction: "uniquify" }, (id) => {
      if (chrome.runtime.lastError || id === undefined) {
        URL.revokeObjectURL(url);
        status("Save cancelled - the recording is kept below, click Save when ready.");
        resolve(false); return;
      }
      const onChange = async (d) => {
        if (d.id !== id || !d.state) return;
        if (d.state.current === "complete") {
          chrome.downloads.onChanged.removeListener(onChange);
          URL.revokeObjectURL(url);
          markSaved(name); await renderPending();
          status("Saved ✓", "ok");
          showSavedLink(id);
          resolve(true);
        } else if (d.state.current === "interrupted") {
          chrome.downloads.onChanged.removeListener(onChange);
          URL.revokeObjectURL(url);
          status("Save cancelled - the recording is kept below, click Save when ready.");
          resolve(false);
        }
      };
      chrome.downloads.onChanged.addListener(onChange);
    });
  });
}

function showSavedLink(downloadId) {
  const info = $("recInfo");
  info.textContent = "";
  const b = document.createElement("button");
  b.className = "ghost"; b.textContent = "Show in folder";
  b.onclick = () => chrome.downloads.show(downloadId);
  info.append(b);
}

// ---- fixed folder (File System Access API, handle kept in IndexedDB)
function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open("screenrr", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("kv");
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function kvGet(k) { const db = await idb(); return new Promise((res, rej) => { const q = db.transaction("kv").objectStore("kv").get(k); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }); }
async function kvSet(k, v) { const db = await idb(); return new Promise((res, rej) => { const t = db.transaction("kv", "readwrite"); t.objectStore("kv").put(v, k); t.oncomplete = res; t.onerror = () => rej(t.error); }); }

async function pickFolder() {
  try {
    const dir = await window.showDirectoryPicker({ id: "screenrr", mode: "readwrite", startIn: "videos" });
    await kvSet("dir", dir);
    S.saveMode = "folder"; save(); paintSave();
  } catch (e) { if (e.name !== "AbortError") status("Could not use that folder: " + e.message, "err"); }
}

async function saveToFolder(file, name, auto) {
  const dir = await kvGet("dir");
  if (!dir) { status("Choose a folder first (Save section)."); return false; }
  let perm = await dir.queryPermission({ mode: "readwrite" });
  if (perm !== "granted") {
    try { perm = await dir.requestPermission({ mode: "readwrite" }); } catch { perm = "prompt"; }
  }
  if (perm !== "granted") {
    status(auto ? `Click "Save to ${dir.name}" below to allow saving into that folder.` : "Folder permission was not given.");
    return false;
  }
  let finalName = name, n = 2;
  const [base, ext] = [name.replace(/\.[^.]+$/, ""), name.split(".").pop()];
  while (await dir.getFileHandle(finalName).then(() => true, () => false)) finalName = `${base} (${n++}).${ext}`;
  status(`Saving to ${dir.name}...`);
  const out = await (await dir.getFileHandle(finalName, { create: true })).createWritable();
  await file.stream().pipeTo(out);
  markSaved(name); await renderPending();
  status(`Saved ✓  ${dir.name}/${finalName}`, "ok");
  return true;
}

async function paintSave() {
  document.querySelectorAll("#saveSeg button").forEach((b) => b.classList.toggle("on", b.dataset.v === S.saveMode));
  const dir = await kvGet("dir").catch(() => null);
  $("folderRow").style.display = S.saveMode === "folder" ? "flex" : "none";
  $("folderName").textContent = dir ? `📁 ${dir.name}` : "No folder chosen";
  $("pickFolder").textContent = dir ? "Change folder" : "Choose folder";
  $("saveSummary").textContent = S.saveMode === "folder" ? (dir ? `Folder: ${dir.name}` : "Folder not chosen") : "Ask every time";
}

// ---- pending (unsaved) list
async function renderPending() {
  const ul = $("pending"); ul.innerHTML = "";
  const root = await navigator.storage.getDirectory();
  const saved = savedSet();
  const dir = await kvGet("dir").catch(() => null);
  let count = 0;
  for await (const [name, handle] of root.entries()) {
    if (handle.kind !== "file" || name.endsWith(".crswap") || saved.has(name) || (rec && rec.name === name)) continue;
    let file;
    try { file = await handle.getFile(); } catch { continue; } // still being written
    if (file.size === 0) { try { await root.removeEntry(name); } catch {} continue; }
    count++;
    const li = document.createElement("li");
    li.innerHTML = `<span class="name"></span><span class="size">${fmtBytes(file.size)}</span>`;
    li.querySelector(".name").textContent = name;
    if (name === recoveredName()) {
      const tag = document.createElement("span"); tag.className = "tag"; tag.textContent = "recovered";
      tag.title = "This recording was interrupted (tab closed or Chrome crashed). Everything up to that moment is here.";
      li.querySelector(".name").after(tag);
    }
    const btn = (label, fn) => { const b = document.createElement("button"); b.textContent = label; b.onclick = fn; li.append(b); return b; };
    btn("Play", () => { showPlayback(file); $("preview").dataset.name = name; $("preview").play(); });
    btn("✂ Edit", () => editRecording(name, file));
    btn("Save as…", () => saveWithDialog(file, name));
    if (dir) btn(`Save to ${dir.name}`, () => saveToFolder(file, name, false).catch((e) => status(e.message, "err")));
    btn("Delete", async () => { if (confirm(`Delete "${name}"? It has not been saved.`)) { await root.removeEntry(name); renderPending(); } });
    ul.append(li);
  }
  $("pendingEmpty").hidden = count > 0;
}

// ---------------------------------------------------------------- misc
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// Ask before closing this tab while recording or editing (Chrome shows its own "Leave site?" box)
window.addEventListener("beforeunload", (e) => {
  if (rec || !$("editor").hidden) { e.preventDefault(); e.returnValue = ""; }
});
document.addEventListener("click", () => ctx?.resume(), { capture: true });

// ---------------------------------------------------------------- init
async function paintShortcuts() {
  const cmds = await chrome.commands.getAll();
  for (const c of cmds) {
    const el = document.querySelector(`[data-cmd="${c.name}"]`);
    if (el) { el.textContent = c.shortcut || "not set"; el.classList.toggle("unset", !c.shortcut); }
  }
}

async function init() {
  bindSeg("sourceSeg", "source");
  bindCheck("sysAudio", "sysAudio", () => ($("sysVolRow").style.display = S.sysAudio ? "flex" : "none"));
  $("sysVolRow").style.display = S.sysAudio ? "flex" : "none";
  bindRange("sysVol", "sysVol", (v) => v + "%", () => rec?.sysGain?.gain.setTargetAtTime(S.sysVol / 100, ctx.currentTime, 0.05));
  const paintVideo = () => {
    const q = $("quality").selectedOptions[0].textContent.replace(/ \(.*\)/, "");
    $("videoSummary").textContent = `${q} · ${S.fps} fps · ${S.format.toUpperCase()}${S.bitrate === "ultra" ? " · Ultra" : ""}`;
  };
  for (const [id, key] of [["quality", "quality"], ["fps", "fps"], ["bitrate", "bitrate"], ["hint", "hint"], ["format", "format"]]) bindSelect(id, key, paintVideo);
  paintVideo();

  const rebuild = () => setupMic().catch((e) => status("Mic error: " + e.message, "err"));
  bindSelect("mic", "micId", rebuild);
  bindSelect("denoise", "denoise", rebuild);
  bindCheck("echo", "echo", rebuild);
  bindCheck("chromeNs", "chromeNs", rebuild);
  bindCheck("presence", "presence", rebuild);
  bindCheck("gate", "gate", applyGate);
  bindRange("gateThr", "gateThr", (v) => v + " dB", applyGate);
  bindRange("gain", "gain", (v) => (v > 0 ? "+" : "") + v + " dB", applyGain);
  paintGateMark();

  $("baseName").value = S.baseName;
  $("baseName").addEventListener("input", () => { S.baseName = $("baseName").value; save(); });
  $("saveSeg").addEventListener("click", async (e) => {
    const b = e.target.closest("button"); if (!b) return;
    S.saveMode = b.dataset.v; save();
    if (S.saveMode === "folder" && !(await kvGet("dir").catch(() => null))) await pickFolder();
    paintSave(); renderPending();
  });
  $("pickFolder").addEventListener("click", async () => { await pickFolder(); renderPending(); });
  paintSave();

  bindCheck("countdownOn", "countdownOn");
  bindSelect("afterRec", "afterRec");
  initEditor();
  bindCheck("fxToolbar", "fxToolbar"); bindCheck("fxHalo", "fxHalo"); bindCheck("fxClicks", "fxClicks");
  $("editKeys").addEventListener("click", () => chrome.tabs.create({ url: "chrome://extensions/shortcuts" }));
  paintShortcuts();
  document.addEventListener("visibilitychange", () => { if (!document.hidden) paintShortcuts(); });
  save();
  if (!rec) publish("idle");
  $("startBtn").addEventListener("click", () => startRecording());
  $("pauseBtn").addEventListener("click", togglePause);
  $("stopBtn").addEventListener("click", stopRecording);
  $("restartBtn").addEventListener("click", () => { if (confirm("Start again from zero? The current recording will be thrown away.")) restartRecording(); });

  navigator.mediaDevices.addEventListener("devicechange", () => refreshMics());
  meterLoop();

  await cleanupSaved().catch(() => {});
  const lost = recoveredName();
  if (lost) {
    const exists = await (await navigator.storage.getDirectory()).getFileHandle(lost).then(() => true, () => false);
    if (exists) setTimeout(() => status(`Your last recording was interrupted - it was saved up to that moment. Find it under "Not saved yet" (recovered).`, "ok"), 3000);
    else markActive(null);
  }
  await renderPending().catch((e) => console.error(e));

  try {
    // Ask for mic permission once so device names show up, then build the clean chain.
    const probe = await navigator.mediaDevices.getUserMedia({ audio: true });
    probe.getTracks().forEach((t) => t.stop());
    await refreshMics();
    await setupMic();
    status("Ready");
  } catch (e) {
    await refreshMics().catch(() => {});
    status("Microphone blocked - allow it from the 🔒 icon in the address bar, then reload.", "err");
  }
}

// Messages from the on-page control bar and the keyboard shortcuts
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "control") {
    if (msg.action === "stop") stopRecording();
    else if (msg.action === "restart") restartRecording();
    else if (msg.action === "toggle-pause") togglePause();
  } else if (msg?.type === "start") {
    startRecording(msg);
  }
});

init().finally(() => chrome.runtime.sendMessage({ type: "recorder-ready" }).catch(() => {}));
