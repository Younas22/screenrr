// Screenrr editor: cut out parts and change speed before saving.
//
// How export works: the edited video is played back inside this page (kept parts only, at the chosen
// speed, pitch-corrected) and re-recorded at high bitrate. So exporting takes about as long as the
// final video. The recorder is paused around every jump, so cuts are clean.

const $ = (id) => document.getElementById(id);
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3];

let st = null;      // current editing session
let audio = null;   // { ac, src, dest } - one MediaElementSource per <video>, made once

function fmt(t) {
  if (!isFinite(t)) t = 0;
  const s = Math.max(0, t), m = Math.floor(s / 60), ss = Math.floor(s % 60), ds = Math.floor((s * 10) % 10);
  return `${String(m).padStart(2, "0")}:${String(ss).padStart(2, "0")}.${ds}`;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const once = (el, ev) => new Promise((r) => el.addEventListener(ev, r, { once: true }));

async function knownDuration(v) {
  if (v.readyState < 1) await once(v, "loadedmetadata");
  if (!isFinite(v.duration)) {           // some recordings report Infinity until scanned
    v.currentTime = 1e101;
    await Promise.race([once(v, "durationchange"), sleep(4000)]);
    v.currentTime = 0;
    await Promise.race([once(v, "seeked"), sleep(2000)]);
  }
  return v.duration;
}

function nextFrame(v) {
  // a paused, just-seeked video may never present a "new" frame - never wait forever
  return Promise.race([
    new Promise((r) => (v.requestVideoFrameCallback ? v.requestVideoFrameCallback(() => r()) : r())),
    sleep(250),
  ]);
}

// ------------------------------------------------------------------ segments model
function keptDuration() {
  return st.segs.filter((s) => s.keep).reduce((a, s) => a + (s.e - s.s), 0);
}
function segAt(t) {
  return st.segs.findIndex((s) => t >= s.s && t < s.e) ?? -1;
}
function snapshot() { st.undo.push(JSON.stringify(st.segs)); if (st.undo.length > 50) st.undo.shift(); }

function split() {
  const v = $("edVideo"), t = v.currentTime;
  const i = segAt(t);
  if (i < 0) return;
  const s = st.segs[i];
  if (t - s.s < 0.15 || s.e - t < 0.15) return hint("Too close to an existing cut");
  snapshot();
  st.segs.splice(i, 1, { s: s.s, e: t, keep: s.keep }, { s: t, e: s.e, keep: s.keep });
  st.sel = i + 1;
  render();
}
function toggleRemove() {
  const i = st.sel ?? segAt($("edVideo").currentTime);
  if (i < 0 || i == null) return;
  const s = st.segs[i];
  if (s.keep && st.segs.filter((x) => x.keep).length === 1) return hint("You can't remove everything");
  snapshot();
  s.keep = !s.keep;
  render();
}
function undo() {
  const prev = st.undo.pop();
  if (!prev) return;
  st.segs = JSON.parse(prev); st.sel = null; render();
}
function resetAll() {
  snapshot();
  st.segs = [{ s: 0, e: st.dur, keep: true }]; st.sel = null; render();
}

let hintTimer;
function hint(t) {
  const el = $("edMsg"); el.textContent = t; el.classList.add("show");
  clearTimeout(hintTimer); hintTimer = setTimeout(() => el.classList.remove("show"), 2000);
}

// ------------------------------------------------------------------ UI
function render() {
  const box = $("edSegs");
  box.innerHTML = "";
  st.segs.forEach((s, i) => {
    const d = document.createElement("div");
    d.className = "seg" + (s.keep ? "" : " removed") + (i === st.sel ? " sel" : "");
    d.style.left = (s.s / st.dur) * 100 + "%";
    d.style.width = ((s.e - s.s) / st.dur) * 100 + "%";
    d.title = `${fmt(s.s)} – ${fmt(s.e)}${s.keep ? "" : " (removed)"}`;
    box.append(d);
  });
  const out = keptDuration() / st.speed;
  $("edOut").textContent = `Final video: ${fmt(out)}` + (Math.abs(out - st.dur) > 0.05 ? `  (was ${fmt(st.dur)})` : "");
  $("edDelete").textContent = st.sel != null && !st.segs[st.sel]?.keep ? "↩ Bring part back" : "🗑 Remove part";
  $("edUndo").disabled = st.undo.length === 0;
  const edited = st.segs.length > 1 || st.speed !== 1 || st.segs.some((s) => !s.keep);
  $("edExport").disabled = !edited;
  $("edExport").title = edited ? "" : "Make a cut or change the speed first";
  paintHead();
}

function paintHead() {
  const v = $("edVideo");
  $("edHead").style.left = (v.currentTime / st.dur) * 100 + "%";
  $("edTime").textContent = `${fmt(v.currentTime)} / ${fmt(st.dur)}`;
}

// Preview plays only the kept parts, at the chosen speed
function previewLoop() {
  if (!st || st.exporting) return;
  const v = $("edVideo");
  if (!v.paused) {
    const t = v.currentTime;
    const i = segAt(t);
    if (i >= 0 && !st.segs[i].keep) {
      const next = st.segs.slice(i).find((s) => s.keep);
      if (next) v.currentTime = next.s; else { v.pause(); v.currentTime = lastKeptEnd() - 0.01; }
    }
  }
  paintHead();
  st.raf = requestAnimationFrame(previewLoop);
}
function lastKeptEnd() { const k = st.segs.filter((s) => s.keep); return k[k.length - 1].e; }

function togglePlay() {
  const v = $("edVideo");
  if (v.paused) {
    audio?.ac.resume();
    if (v.currentTime >= lastKeptEnd() - 0.05) v.currentTime = st.segs.find((s) => s.keep).s;
    v.play();
  } else v.pause();
}

function seekFromEvent(e) {
  const r = $("edTimeline").getBoundingClientRect();
  const t = Math.max(0, Math.min(st.dur - 0.01, ((e.clientX - r.left) / r.width) * st.dur));
  $("edVideo").currentTime = t;
  st.sel = segAt(t);
  render();
}

// ------------------------------------------------------------------ audio waveform
const WAVE_BUCKETS = 4000;
async function makeWave(file, levels) {
  st.peaks = null; drawWave();
  // Fast path: loudness measured while recording (20 values per second) - no need to read the file
  if (levels && levels.length > 5) {
    const peaks = Float32Array.from(levels);
    let max = 0; for (const p of peaks) if (p > max) max = p;
    const k = max > 0 ? 0.95 / max : 1;
    for (let i = 0; i < peaks.length; i++) peaks[i] *= k;
    st.peaks = peaks; st.peakDur = Math.min(st.dur, peaks.length / 20) || st.dur;
    drawWave(); return;
  }
  // Slow path (old or recovered recordings): decode the audio - only for files that fit in memory
  if (file.size > 400e6) { st.waveNote = "Sound map is only shown for recordings made with this version"; drawWave(); return; }
  try {
    const buf = await file.arrayBuffer();
    if (!st) return;
    const ab = await audio.ac.decodeAudioData(buf);
    if (!st) return;
    const chans = Array.from({ length: ab.numberOfChannels }, (_, i) => ab.getChannelData(i));
    const n = chans[0].length, per = Math.max(1, Math.floor(n / WAVE_BUCKETS));
    const peaks = new Float32Array(Math.ceil(n / per));
    for (let b = 0; b < peaks.length; b++) {
      let m = 0;
      const end = Math.min(n, (b + 1) * per);
      for (const c of chans) for (let i = b * per; i < end; i += 2) { const a = c[i] < 0 ? -c[i] : c[i]; if (a > m) m = a; }
      peaks[b] = m;
    }
    // normalise so quiet recordings are still readable
    let max = 0; for (const p of peaks) if (p > max) max = p;
    const k = max > 0 ? 0.95 / max : 1;
    for (let i = 0; i < peaks.length; i++) peaks[i] *= k;
    st.peaks = peaks; st.peakDur = ab.duration;
  } catch (e) {
    console.warn("waveform:", e);
    if (st) st.waveNote = "No sound found in this recording";
  }
  drawWave();
}

function drawWave() {
  const c = $("edWave"); if (!c || !st) return;
  const dpr = devicePixelRatio || 1, W = c.clientWidth, H = c.clientHeight;
  c.width = Math.max(1, W * dpr); c.height = Math.max(1, H * dpr);
  const g = c.getContext("2d"); g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = "#0a0f18"; g.fillRect(0, 0, W, H);
  const mid = H / 2;
  g.fillStyle = "rgba(255,255,255,.08)"; g.fillRect(0, mid, W, 1);
  if (!st.peaks) {
    g.fillStyle = "#64748b"; g.font = "11px system-ui"; g.textBaseline = "middle";
    g.fillText(st.waveNote || "Reading sound…", 8, mid);
    return;
  }
  const P = st.peaks, cover = Math.min(1, (st.peakDur || st.dur) / st.dur); // share of the timeline the audio covers
  for (let x = 0; x < W * cover; x++) {
    const a = Math.floor((x / (W * cover)) * P.length), b = Math.max(a + 1, Math.floor(((x + 1) / (W * cover)) * P.length));
    let m = 0; for (let i = a; i < b && i < P.length; i++) if (P[i] > m) m = P[i];
    const h = Math.max(1, m * (H - 4));
    g.fillStyle = m < 0.06 ? "#334155" : m < 0.25 ? "#22a3a3" : "#34d399"; // grey = silence, teal = quiet, green = speech
    g.fillRect(x, mid - h / 2, 1, h);
  }
}

// ------------------------------------------------------------------ full screen
function toggleFull() {
  const box = document.querySelector("#editor .ed-box");
  if (document.fullscreenElement) document.exitFullscreen();
  else box.requestFullscreen?.().catch(() => hint("Full screen is not available here"));
}

async function makeThumbs(url, dur) {
  const c = $("edThumbs"), g = c.getContext("2d");
  const W = c.clientWidth || 800, H = c.clientHeight || 54, dpr = devicePixelRatio || 1;
  c.width = W * dpr; c.height = H * dpr; g.scale(dpr, dpr);
  g.fillStyle = "#0d131e"; g.fillRect(0, 0, W, H);
  const v = document.createElement("video");
  v.muted = true; v.src = url; v.preload = "auto";
  try { await knownDuration(v); } catch { return; }
  const tw = Math.max(40, H * (v.videoWidth / v.videoHeight || 16 / 9));
  const n = Math.ceil(W / tw);
  for (let i = 0; i < n; i++) {
    if (!st || st.url !== url) return;
    v.currentTime = Math.min(dur - 0.05, ((i + 0.5) / n) * dur);
    await Promise.race([once(v, "seeked"), sleep(1500)]);
    try { g.drawImage(v, i * tw, 0, tw, H); } catch {}
  }
  v.removeAttribute("src"); v.load();
}

// ------------------------------------------------------------------ export
async function exportEdited() {
  const v = $("edVideo");
  const keep = st.segs.filter((s) => s.keep && s.e - s.s > 0.05);
  const total = keep.reduce((a, s) => a + (s.e - s.s), 0);
  st.exporting = true;
  v.pause();
  setBusy(true);

  const { mime, ext } = st.pickFormat();
  const base = st.name.replace(/\.[^.]+$/, "");
  const outName = `${base} (edited).${ext}`;
  const root = await navigator.storage.getDirectory();
  const fh = await root.getFileHandle(outName, { create: true });
  const writable = await fh.createWritable();
  let chain = Promise.resolve(), writeErr = null;

  // audio: element -> (pitch-corrected) -> recorder, silent on speakers while exporting
  audio.src.disconnect();
  audio.src.connect(audio.dest);
  await audio.ac.resume();

  const vTrack = v.captureStream().getVideoTracks()[0];
  const stream = new MediaStream([vTrack, ...audio.dest.stream.getAudioTracks()]);
  const vbps = st.bitrate(v.videoWidth, v.videoHeight, Math.round(30 * Math.max(1, st.speed)));
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: vbps, audioBitsPerSecond: 256000 });
  rec.ondataavailable = (e) => { if (e.data.size) chain = chain.then(() => writable.write(e.data)).catch((err) => (writeErr ??= err)); };
  const stopped = once(rec, "stop");

  v.playbackRate = st.speed;
  v.preservesPitch = true;
  let done = 0;
  const progress = (extra) => { $("edProgBar").style.width = Math.min(100, ((done + extra) / total) * 100) + "%"; };

  try {
    rec.start(1000);
    rec.pause();
    for (const seg of keep) {
      if (!st.exporting) throw new Error("cancelled");
      v.currentTime = seg.s;
      await Promise.race([once(v, "seeked"), sleep(3000)]);
      await nextFrame(v).catch(() => {});
      rec.resume();
      await Promise.race([v.play(), sleep(3000)]);
      if (v.paused) throw new Error("the video would not play - click the page once and try again");
      await new Promise((res) => {
        let finished = false;
        const finish = () => { if (!finished) { finished = true; clearInterval(poll); res(); } };
        const test = (t) => {
          progress(Math.max(0, t - seg.s));
          $("edHead").style.left = (t / st.dur) * 100 + "%";
          if (!st.exporting || t >= seg.e - 0.02 || v.ended || v.paused) finish();
        };
        const onFrame = (now, md) => { if (finished) return; test(md?.mediaTime ?? v.currentTime); if (!finished) v.requestVideoFrameCallback(onFrame); };
        v.requestVideoFrameCallback(onFrame);
        const poll = setInterval(() => test(v.currentTime), 40); // backup if frames are not being presented
      });
      v.pause();
      rec.pause();
      done += seg.e - seg.s;
      progress(0);
    }
    rec.stop();
    await stopped;
    await chain;
    await writable.close();
    if (writeErr) throw writeErr;
    if (!st.exporting) throw new Error("cancelled");
    const keepOriginal = $("edKeepOrig").checked;
    const cb = st.onExported;
    close();
    await cb(outName, keepOriginal);
  } catch (e) {
    try { if (rec.state !== "inactive") rec.stop(); } catch {}
    try { await writable.abort(); } catch {}
    try { await root.removeEntry(outName); } catch {}
    if (st) {
      st.exporting = false;
      setBusy(false);
      if (e.message !== "cancelled") hint("Export failed: " + e.message);
      restorePreviewAudio();
      v.playbackRate = st.speed;
      previewLoop();
    }
  } finally {
    vTrack.stop();
  }
}

function setBusy(on) {
  $("editor").classList.toggle("busy", on);
  $("edProg").hidden = !on;
  $("edProgBar").style.width = "0%";
  $("edExport").textContent = on ? "Saving… keep this tab open" : "✓ Save edited video";
  for (const id of ["edExport", "edSaveOrig", "edSplit", "edDelete", "edUndo", "edReset", "edSpeed", "edPlay"]) $(id).disabled = on;
  $("edCancel").hidden = !on;
}

function restorePreviewAudio() {
  try { audio.src.disconnect(); } catch {}
  audio.src.connect(audio.ac.destination);
}

// ------------------------------------------------------------------ open / close
function close() {
  if (!st) return;
  cancelAnimationFrame(st.raf);
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  const v = $("edVideo");
  v.pause(); v.removeAttribute("src"); v.load();
  $("editor").hidden = true;
  document.removeEventListener("keydown", onKey, true);
  st = null;
}

function onKey(e) {
  if (!st || st.exporting) return;
  if (e.target.closest?.("input, select, textarea")) return;
  const k = e.key;
  if (k === " ") { togglePlay(); e.preventDefault(); }
  else if (k === "s" || k === "S") { split(); e.preventDefault(); }
  else if (k === "Delete" || k === "Backspace") { toggleRemove(); e.preventDefault(); }
  else if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === "z") { undo(); e.preventDefault(); }
  else if (k === "ArrowLeft" || k === "ArrowRight") {
    const v = $("edVideo"); v.currentTime = Math.max(0, Math.min(st.dur, v.currentTime + (k === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 5 : 1)));
    st.sel = segAt(v.currentTime); render(); e.preventDefault();
  } else if (k === "f" || k === "F") { toggleFull(); e.preventDefault(); }
  else if (k === "Escape") { if (!document.fullscreenElement) { close(); e.preventDefault(); } }
}

/**
 * opts: { file, name, pickFormat, bitrate(w,h,fps), onSaveOriginal(), onExported(newName, keepOriginal) }
 */
export async function openEditor(opts) {
  close();
  const v = $("edVideo");
  if (!audio) {
    const ac = new AudioContext({ sampleRate: 48000 });
    audio = { ac, src: ac.createMediaElementSource(v), dest: ac.createMediaStreamDestination() };
    audio.src.connect(ac.destination);
  }
  restorePreviewAudio();

  const url = URL.createObjectURL(opts.file);
  st = { ...opts, url, segs: [], undo: [], sel: null, speed: 1, dur: 0, exporting: false, raf: 0, peaks: null, waveNote: "" };
  $("edName").textContent = opts.name;
  $("editor").hidden = false;
  setBusy(false);
  $("edKeepOrig").checked = false;
  $("edSpeed").value = "1";
  v.src = url; v.playbackRate = 1; v.preservesPitch = true;

  const dur = await knownDuration(v);
  if (!st || st.url !== url) return;
  st.dur = dur;
  st.segs = [{ s: 0, e: dur, keep: true }];
  render();
  previewLoop();
  document.addEventListener("keydown", onKey, true);
  makeThumbs(url, dur);
  makeWave(opts.file, opts.levels);
}

// ------------------------------------------------------------------ wiring (once)
export function initEditor() {
  const sel = $("edSpeed");
  sel.innerHTML = SPEEDS.map((s) => `<option value="${s}">${s}×</option>`).join("");
  sel.value = "1";
  sel.addEventListener("change", () => { st.speed = Number(sel.value); $("edVideo").playbackRate = st.speed; render(); });
  $("edPlay").onclick = togglePlay;
  $("edSplit").onclick = split;
  $("edDelete").onclick = toggleRemove;
  $("edUndo").onclick = undo;
  $("edReset").onclick = resetAll;
  $("edClose").onclick = () => { if (!st?.exporting) close(); };
  $("edCancel").onclick = () => { if (st) st.exporting = false; };
  $("edSaveOrig").onclick = async () => { const cb = st.onSaveOriginal; close(); await cb(); };
  $("edExport").onclick = () => exportEdited();
  $("edFull").onclick = toggleFull;
  document.addEventListener("fullscreenchange", () => {
    $("edFull").textContent = document.fullscreenElement ? "🗗 Exit full screen" : "⛶ Full screen";
    setTimeout(drawWave, 60);
  });
  addEventListener("resize", () => { if (st) drawWave(); });
  const v = $("edVideo");
  v.addEventListener("dblclick", toggleFull);
  v.addEventListener("play", () => ($("edPlay").textContent = "❚❚"));
  v.addEventListener("pause", () => ($("edPlay").textContent = "▶"));
  v.addEventListener("click", togglePlay);

  const tl = $("edTimeline");
  tl.addEventListener("pointerdown", (e) => {
    if (!st || st.exporting) return;
    tl.setPointerCapture(e.pointerId);
    seekFromEvent(e);
    const move = (ev) => seekFromEvent(ev);
    tl.addEventListener("pointermove", move);
    tl.addEventListener("pointerup", () => tl.removeEventListener("pointermove", move), { once: true });
  });
}
