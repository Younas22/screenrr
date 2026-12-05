// Screenrr on-page overlay (runs in every tab)
// - floating control bar while recording: timer, pause/resume, stop, draw tools, zoom
// - mouse cursor highlight + click ripples (visible in the recording)
// - pen / highlighter / box / arrow drawing on top of the page
// - zoom into any area of the page (drag a box, or click for 2x)
(() => {
  if (window.top !== window) return; // top frame only

  // After the extension is reloaded/updated, the old copy of this script stays in the page but is
  // cut off from the extension ("orphaned") - it can no longer see recording state, so the bar never
  // shows. Detect that, remove the old copy, and take over.
  const prev = window.__screenrrOverlay;
  if (prev && typeof prev.alive === "function" && prev.alive()) return; // a working copy is already here
  try { prev?.destroy?.(); } catch {}
  // An orphaned copy may keep putting its own (dead) overlay back - park those hidden instead of
  // removing them, so the two copies never fight over the page.
  const hideForeign = () => document.querySelectorAll("screenrr-overlay").forEach((el) => {
    if (el !== host) el.style.setProperty("display", "none", "important");
  });

  const life = new AbortController();
  const on = (target, type, fn, opts = {}) => target.addEventListener(type, fn, { ...(typeof opts === "boolean" ? { capture: opts } : opts), signal: life.signal });
  const alive = () => { try { return !!chrome.runtime?.id; } catch { return false; } };

  const REC_KEY = "screenrr.rec", FX_KEY = "screenrr.fx", POS_KEY = "screenrr.barPos", HIDE_KEY = "screenrr.barHidden";
  let barHidden = false;
  let rec = { state: "idle" };
  let fx = { toolbar: true, halo: true, clicks: true };
  let barPos = null;

  // ---------------------------------------------------------------- DOM (shadow, isolated from page CSS)
  const host = document.createElement("screenrr-overlay");
  host.style.cssText = "all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;display:block;";
  const root = host.attachShadow({ mode: "closed" });
  hideForeign();
  root.innerHTML = `
<style>
  :host { all: initial; }
  * { box-sizing: border-box; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  canvas { position: fixed; inset: 0; width: 100vw; height: 100vh; pointer-events: none; }
  canvas.on { pointer-events: auto; cursor: crosshair; }
  #halo { position: fixed; left: 0; top: 0; width: 44px; height: 44px; margin: -22px 0 0 -22px; border-radius: 50%;
          background: rgba(250, 204, 21, .32); border: 2px solid rgba(250, 204, 21, .75); pointer-events: none;
          display: none; transition: width .12s, height .12s, margin .12s; will-change: transform; }
  #halo.down { width: 34px; height: 34px; margin: -17px 0 0 -17px; background: rgba(250, 204, 21, .5); }
  .ripple { position: fixed; width: 60px; height: 60px; margin: -30px 0 0 -30px; border-radius: 50%;
            border: 3px solid rgba(59, 130, 246, .9); pointer-events: none; animation: rip .55s ease-out forwards; }
  .ripple.right { border-color: rgba(239, 68, 68, .9); }
  @keyframes rip { from { transform: scale(.2); opacity: 1; } to { transform: scale(1.4); opacity: 0; } }

  #zoomLayer { position: fixed; inset: 0; pointer-events: auto; cursor: zoom-in; display: none; background: rgba(0,0,0,.08); }
  #zoomBox { position: fixed; border: 2px dashed #fff; box-shadow: 0 0 0 9999px rgba(0,0,0,.35); display: none; pointer-events: none; }
  #zoomHint, #toast { position: fixed; left: 50%; top: 18px; transform: translateX(-50%); background: rgba(17,24,39,.92); color: #fff;
            padding: 8px 14px; border-radius: 10px; font-size: 13px; pointer-events: none; display: none; }

  #countdown { position: fixed; inset: 0; display: none; place-items: center; font-size: 140px; font-weight: 800; color: #fff;
               text-shadow: 0 4px 30px rgba(0,0,0,.6); background: rgba(0,0,0,.25); pointer-events: none; }

  #bar { position: fixed; left: 50%; bottom: 18px; transform: translateX(-50%); display: none; align-items: center; gap: 2px;
         background: rgba(17, 24, 39, .92); color: #fff; padding: 4px 6px; border-radius: 12px; pointer-events: auto;
         box-shadow: 0 6px 24px rgba(0,0,0,.3); user-select: none; font-size: 12px; border: 1px solid rgba(255,255,255,.08); }
  #bar.placed { transform: none; }
  #bar button { all: unset; cursor: pointer; width: 26px; height: 26px; display: grid; place-items: center; border-radius: 7px; color: #e5e7eb; }
  #bar button.confirm { background: #dc2626; color: #fff; width: auto; padding: 0 8px; font-size: 11px; font-weight: 600; }
  #bar button:hover { background: rgba(255,255,255,.12); }
  #bar button.on { background: #2563eb; color: #fff; }
  #bar svg { width: 15px; height: 15px; }
  .grip { cursor: grab; padding: 0 4px; color: #6b7280; font-size: 14px; letter-spacing: -2px; }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: #ef4444; margin-left: 2px; animation: blink 1.2s infinite; }
  .paused .dot { background: #eab308; animation: none; }
  @keyframes blink { 50% { opacity: .35; } }
  #time { font-variant-numeric: tabular-nums; font-weight: 600; min-width: 44px; padding: 0 4px; }
  .sep { width: 1px; height: 16px; background: rgba(255,255,255,.15); margin: 0 3px; }
  #stop { color: #fca5a5 !important; }
  .sw { width: 13px !important; height: 13px !important; border-radius: 50% !important; border: 2px solid transparent; margin: 0 2px; }
  .sw.on { border-color: #fff; background-clip: padding-box; }
</style>
<canvas id="draw"></canvas>
<div id="fx"></div>
<div id="halo"></div>
<div id="zoomLayer"></div>
<div id="zoomBox"></div>
<div id="zoomHint">Drag a box to zoom in · click for 2× · Esc to cancel</div>
<div id="toast"></div>
<div id="countdown"></div>
<div id="bar">
  <span class="grip" title="Drag to move">⋮⋮</span>
  <span class="dot"></span><span id="time">00:00</span>
  <button id="pause" title="Pause / resume (Alt+P)"></button>
  <button id="restart" title="Start again from zero (Alt+R twice)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg></button>
  <button id="stop" title="Stop (Alt+S)"><svg viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg></button>
  <span class="tools" style="display:contents">
    <span class="sep"></span>
    <button data-tool="pen" title="Pen (Alt+H)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg></button>
    <button data-tool="hl" title="Highlighter"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/></svg></button>
    <button data-tool="rect" title="Box"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="6" width="16" height="12" rx="2"/></svg></button>
    <button data-tool="arrow" title="Arrow"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 19 19 5"/><path d="M9 5h10v10"/></svg></button>
    <button class="sw" data-color="#ef4444" style="background:#ef4444" title="Red"></button>
    <button class="sw" data-color="#facc15" style="background:#facc15" title="Yellow"></button>
    <button class="sw" data-color="#22c55e" style="background:#22c55e" title="Green"></button>
    <button class="sw" data-color="#3b82f6" style="background:#3b82f6" title="Blue"></button>
    <button id="undo" title="Undo (Ctrl+Z)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg></button>
    <button id="clear" title="Clear drawing (C)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M6 6l1 14h10l1-14"/></svg></button>
    <span class="sep"></span>
    <button id="zoom" title="Zoom into an area (Alt+M)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/><path d="M11 8v6M8 11h6"/></svg></button>
  </span>
  <button id="hide" title="Hide this bar (Alt+B to show again)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg></button>
</div>`;
  const $ = (id) => root.getElementById(id);
  const bar = $("bar"), canvas = $("draw"), g = canvas.getContext("2d");
  const ICON_PAUSE = '<svg viewBox="0 0 24 24"><rect x="6" y="5" width="4" height="14" rx="1" fill="currentColor"/><rect x="14" y="5" width="4" height="14" rx="1" fill="currentColor"/></svg>';
  const ICON_RESTART = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>';
  const ICON_PLAY = '<svg viewBox="0 0 24 24"><path d="M7 5v14l12-7z" fill="currentColor"/></svg>';

  function mounted() { return host.isConnected; }
  function mount() {
    if (!mounted()) (document.documentElement || document.body).appendChild(host);
    host.style.setProperty("display", "block", "important");
    hideForeign();
    resizeCanvas();
  }
  function maybeUnmount() {
    if (rec.state === "idle" && !tool && !zoomMode && !zoomed && strokes.length === 0 && mounted()) host.remove();
  }
  // Some single-page apps wipe <html> children; put the overlay back if needed
  const mo = new MutationObserver(() => {
    if (!alive()) { destroy(); return; }   // we were orphaned: step aside
    hideForeign();
    if (needOverlay() && !mounted()) mount();
  });
  mo.observe(document.documentElement, { childList: true });
  function needOverlay() { return rec.state !== "idle" || tool || zoomMode || zoomed || strokes.length > 0; }

  // ---------------------------------------------------------------- recording state -> bar
  let tickTimer = null;
  function elapsed() {
    if (!rec.startedAt) return 0;
    const end = rec.state === "paused" && rec.pausedAt ? rec.pausedAt : Date.now();
    return Math.max(0, end - rec.startedAt - (rec.pausedTotal || 0));
  }
  function fmt(ms) {
    const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, ss = s % 60;
    const p = (v) => String(v).padStart(2, "0");
    return h ? `${h}:${p(m)}:${p(ss)}` : `${p(m)}:${p(ss)}`;
  }
  function renderRec() {
    const active = rec.state === "recording" || rec.state === "paused";
    if (active || rec.state === "countdown") mount();

    // countdown overlay
    const cd = $("countdown");
    clearInterval(renderRec.cdTimer);
    if (rec.state === "countdown" && rec.until) {
      cd.style.display = "grid";
      const paint = () => {
        const left = Math.ceil((rec.until - Date.now()) / 1000);
        if (left <= 0) { cd.style.display = "none"; clearInterval(renderRec.cdTimer); } else cd.textContent = left;
      };
      paint(); renderRec.cdTimer = setInterval(paint, 100);
    } else cd.style.display = "none";

    bar.style.display = active && fx.toolbar && !barHidden ? "flex" : "none";
    bar.classList.toggle("paused", rec.state === "paused");
    $("pause").innerHTML = rec.state === "paused" ? ICON_PLAY : ICON_PAUSE;
    $("pause").title = rec.state === "paused" ? "Resume (Alt+P)" : "Pause (Alt+P)";
    $("time").textContent = fmt(elapsed());
    clearInterval(tickTimer);
    if (active) tickTimer = setInterval(() => ($("time").textContent = fmt(elapsed())), 500);
    applyBarPos();
    updateHalo();
    if (!active && rec.state !== "countdown") maybeUnmount();
  }

  function applyBarPos() {
    if (!barPos) { bar.classList.remove("placed"); bar.style.left = ""; bar.style.top = ""; bar.style.bottom = ""; return; }
    bar.classList.add("placed");
    const w = bar.offsetWidth || 400, h = bar.offsetHeight || 42;
    bar.style.left = Math.min(Math.max(4, barPos.x * innerWidth), innerWidth - w - 4) + "px";
    bar.style.top = Math.min(Math.max(4, barPos.y * innerHeight), innerHeight - h - 4) + "px";
    bar.style.bottom = "auto";
  }

  // drag the bar
  root.querySelector(".grip").addEventListener("pointerdown", (e) => {
    e.preventDefault();
    const r = bar.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
    const move = (ev) => { barPos = { x: (ev.clientX - dx) / innerWidth, y: (ev.clientY - dy) / innerHeight }; applyBarPos(); };
    const up = () => { removeEventListener("pointermove", move, true); removeEventListener("pointerup", up, true); chrome.storage.local.set({ [POS_KEY]: barPos }); };
    addEventListener("pointermove", move, true); addEventListener("pointerup", up, true);
  });

  const send = (msg) => chrome.runtime.sendMessage(msg).catch(() => toast("Recorder page is not open"));
  $("pause").onclick = () => send({ type: "control", action: "toggle-pause" });
  $("stop").onclick = () => send({ type: "control", action: "stop" });
  $("hide").onclick = () => { chrome.storage.local.set({ [HIDE_KEY]: true }); toast("Bar hidden · press Alt+B to show it"); };
  // Restart needs a second click so a recording is never thrown away by accident
  let restartArmed = null;
  $("restart").onclick = () => {
    const b = $("restart");
    if (restartArmed) {
      clearTimeout(restartArmed); restartArmed = null; b.classList.remove("confirm"); b.innerHTML = ICON_RESTART;
      send({ type: "control", action: "restart" });
      return;
    }
    b.classList.add("confirm"); b.textContent = "Restart?";
    restartArmed = setTimeout(() => { restartArmed = null; b.classList.remove("confirm"); b.innerHTML = ICON_RESTART; }, 3000);
  };

  // ---------------------------------------------------------------- mouse effects
  const halo = $("halo");
  let mouse = { x: -100, y: -100, inside: false };
  function updateHalo() {
    const on = fx.halo && (rec.state === "recording" || rec.state === "paused") && mouse.inside;
    halo.style.display = on ? "block" : "none";
    if (on) halo.style.transform = `translate(${mouse.x}px, ${mouse.y}px)`;
  }
  on(window, "pointermove", (e) => { mouse = { x: e.clientX, y: e.clientY, inside: true }; if (fx.halo && rec.state !== "idle") updateHalo(); }, { capture: true, passive: true });
  on(document, "mouseleave", () => { mouse.inside = false; updateHalo(); });
  on(window, "pointerdown", (e) => {
    if (rec.state !== "recording" && rec.state !== "paused") return;
    halo.classList.add("down");
    if (!fx.clicks) return;
    const r = document.createElement("div");
    r.className = "ripple" + (e.button === 2 ? " right" : "");
    r.style.left = e.clientX + "px"; r.style.top = e.clientY + "px";
    $("fx").appendChild(r);
    setTimeout(() => r.remove(), 600);
  }, { capture: true, passive: true });
  on(window, "pointerup", () => halo.classList.remove("down"), { capture: true, passive: true });

  // ---------------------------------------------------------------- drawing
  let tool = null, color = "#ef4444", strokes = [], current = null;
  function resizeCanvas() {
    const dpr = devicePixelRatio || 1;
    canvas.width = Math.round(innerWidth * dpr); canvas.height = Math.round(innerHeight * dpr);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    redraw();
  }
  on(window, "resize", () => { if (mounted()) { resizeCanvas(); applyBarPos(); } });

  function setTool(t) {
    tool = t;
    if (t) { mount(); exitZoomMode(); }
    canvas.classList.toggle("on", !!t);
    root.querySelectorAll("[data-tool]").forEach((b) => b.classList.toggle("on", b.dataset.tool === t));
    if (t && rec.state === "idle") toast("Drawing on · Esc to stop · C to clear");
    if (!t) maybeUnmount();
  }
  function setColor(c) {
    color = c;
    root.querySelectorAll("[data-color]").forEach((b) => b.classList.toggle("on", b.dataset.color === c));
  }
  root.querySelectorAll("[data-tool]").forEach((b) => (b.onclick = () => setTool(tool === b.dataset.tool ? null : b.dataset.tool)));
  root.querySelectorAll("[data-color]").forEach((b) => (b.onclick = () => { setColor(b.dataset.color); if (!tool) setTool("pen"); }));
  $("undo").onclick = () => { strokes.pop(); redraw(); };
  $("clear").onclick = () => { strokes = []; redraw(); };
  setColor(color);

  function drawStroke(s) {
    g.save();
    g.lineCap = "round"; g.lineJoin = "round";
    if (s.tool === "hl") {
      g.globalAlpha = 0.38; g.globalCompositeOperation = "multiply";
      g.strokeStyle = s.color;
      g.lineWidth = 22; g.lineCap = "butt";
    } else { g.strokeStyle = s.color; g.lineWidth = 4; }
    const p = s.points;
    if (s.tool === "pen" || s.tool === "hl") {
      g.beginPath(); g.moveTo(p[0][0], p[0][1]);
      for (let i = 1; i < p.length - 1; i++) {
        const mx = (p[i][0] + p[i + 1][0]) / 2, my = (p[i][1] + p[i + 1][1]) / 2;
        g.quadraticCurveTo(p[i][0], p[i][1], mx, my);
      }
      const last = p[p.length - 1]; g.lineTo(last[0], last[1]);
      g.stroke();
    } else if (s.tool === "rect") {
      const [a, b] = [p[0], p[p.length - 1]];
      g.beginPath(); g.roundRect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]), 6); g.stroke();
    } else if (s.tool === "arrow") {
      const [a, b] = [p[0], p[p.length - 1]];
      const ang = Math.atan2(b[1] - a[1], b[0] - a[0]), head = 18;
      g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]);
      g.moveTo(b[0], b[1]); g.lineTo(b[0] - head * Math.cos(ang - 0.45), b[1] - head * Math.sin(ang - 0.45));
      g.moveTo(b[0], b[1]); g.lineTo(b[0] - head * Math.cos(ang + 0.45), b[1] - head * Math.sin(ang + 0.45));
      g.stroke();
    }
    g.restore();
  }
  function redraw() {
    g.clearRect(0, 0, innerWidth, innerHeight);
    for (const s of strokes) drawStroke(s);
    if (current) drawStroke(current);
  }
  canvas.addEventListener("pointerdown", (e) => {
    if (!tool || e.button !== 0) return;
    e.preventDefault(); canvas.setPointerCapture(e.pointerId);
    current = { tool, color, points: [[e.clientX, e.clientY]] };
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!current) return;
    const pts = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    if (current.tool === "pen" || current.tool === "hl") for (const pe of pts) current.points.push([pe.clientX, pe.clientY]);
    else current.points[1] = [e.clientX, e.clientY];
    redraw();
  });
  const endStroke = () => { if (current) { if (current.points.length > 1 || current.tool === "pen") strokes.push(current); current = null; redraw(); } };
  canvas.addEventListener("pointerup", endStroke);
  canvas.addEventListener("pointercancel", endStroke);

  // ---------------------------------------------------------------- zoom
  let zoomMode = false, zoomed = false, saved = null, zoomStart = null;
  const zl = $("zoomLayer"), zb = $("zoomBox");
  function enterZoomMode() {
    if (zoomed) { zoomOut(); return; }
    mount(); setTool(null);
    zoomMode = true; zl.style.display = "block"; $("zoomHint").style.display = "block";
    $("zoom").classList.add("on");
  }
  function exitZoomMode() {
    zoomMode = false; zl.style.display = "none"; zb.style.display = "none"; $("zoomHint").style.display = "none";
    $("zoom").classList.toggle("on", zoomed);
  }
  zl.addEventListener("pointerdown", (e) => { e.preventDefault(); zl.setPointerCapture(e.pointerId); zoomStart = [e.clientX, e.clientY]; });
  zl.addEventListener("pointermove", (e) => {
    if (!zoomStart) return;
    const x = Math.min(zoomStart[0], e.clientX), y = Math.min(zoomStart[1], e.clientY);
    Object.assign(zb.style, { display: "block", left: x + "px", top: y + "px", width: Math.abs(e.clientX - zoomStart[0]) + "px", height: Math.abs(e.clientY - zoomStart[1]) + "px" });
  });
  zl.addEventListener("pointerup", (e) => {
    if (!zoomStart) return;
    const [sx, sy] = zoomStart; zoomStart = null;
    let w = Math.abs(e.clientX - sx), h = Math.abs(e.clientY - sy), x = Math.min(sx, e.clientX), y = Math.min(sy, e.clientY);
    if (w < 20 || h < 20) { w = innerWidth / 2; h = innerHeight / 2; x = e.clientX - w / 2; y = e.clientY - h / 2; } // click = 2x
    exitZoomMode();
    zoomTo({ x, y, w, h });
  });

  function zoomTo(r) {
    const b = document.body; if (!b) return;
    saved = { transform: b.style.transform, origin: b.style.transformOrigin, transition: b.style.transition };
    b.style.transition = "none"; b.style.transform = "";
    const br = b.getBoundingClientRect();
    const s = Math.min(innerWidth / r.w, innerHeight / r.h, 6);
    const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
    const tx = innerWidth / 2 - br.left - (cx - br.left) * s;
    const ty = innerHeight / 2 - br.top - (cy - br.top) * s;
    b.style.transformOrigin = "0 0";
    b.style.transform = "translate(0px, 0px) scale(1)";
    void b.offsetWidth;
    b.style.transition = "transform 450ms cubic-bezier(.2,.8,.2,1)";
    b.style.transform = `translate(${tx}px, ${ty}px) scale(${s})`;
    zoomed = true; $("zoom").classList.add("on");
    $("zoom").title = "Zoom out (Alt+M / Esc)";
    toast("Zoomed in · Alt+M or Esc to zoom out");
  }
  function zoomOut() {
    const b = document.body; if (!b || !zoomed) return;
    b.style.transition = "transform 400ms cubic-bezier(.2,.8,.2,1)";
    b.style.transform = "translate(0px, 0px) scale(1)";
    zoomed = false; $("zoom").classList.remove("on"); $("zoom").title = "Zoom into an area (Alt+M)";
    const sv = saved;
    setTimeout(() => { if (zoomed) return; b.style.transform = sv?.transform || ""; b.style.transformOrigin = sv?.origin || ""; b.style.transition = sv?.transition || ""; maybeUnmount(); }, 420);
  }
  $("zoom").onclick = () => (zoomMode ? exitZoomMode() : enterZoomMode());

  // ---------------------------------------------------------------- toast
  let toastTimer;
  function toast(t) {
    mount(); const el = $("toast"); el.textContent = t; el.style.display = "block";
    clearTimeout(toastTimer); toastTimer = setTimeout(() => (el.style.display = "none"), 2200);
  }

  // ---------------------------------------------------------------- keys (only while a tool is active)
  on(window, "keydown", (e) => {
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.code === "KeyH" || e.code === "KeyM")) {
      if (e.code === "KeyH") setTool(tool ? null : "pen"); else (zoomMode ? exitZoomMode() : enterZoomMode());
      e.preventDefault(); e.stopPropagation(); return;
    }
    if (!tool && !zoomMode && !zoomed) return;
    if (e.key === "Escape") {
      if (zoomMode) exitZoomMode(); else if (tool) setTool(null); else if (zoomed) zoomOut();
      e.preventDefault(); e.stopPropagation(); return;
    }
    if (!tool) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { strokes.pop(); redraw(); e.preventDefault(); e.stopPropagation(); }
    else if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === "c") { strokes = []; redraw(); e.preventDefault(); e.stopPropagation(); }
  }, true);

  // ---------------------------------------------------------------- messages & storage
  const onMsg = (msg) => {
    if (msg?.type === "toast") { toast(msg.text); return; }
    if (msg?.type !== "tool") return;
    if (msg.action === "toggle-draw") setTool(tool ? null : "pen");
    if (msg.action === "toggle-zoom") (zoomMode ? exitZoomMode() : enterZoomMode());
  };
  chrome.runtime.onMessage.addListener(onMsg);
  const onStore = (ch, area) => {
    if (area !== "local") return;
    if (ch[FX_KEY]) fx = { ...fx, ...(ch[FX_KEY].newValue || {}) };
    if (ch[POS_KEY]) barPos = ch[POS_KEY].newValue || null;
    if (ch[HIDE_KEY]) barHidden = !!ch[HIDE_KEY].newValue;
    if (ch[REC_KEY]) {
      const was = rec.state;
      rec = ch[REC_KEY].newValue || { state: "idle" };
      if (rec.state === "idle" && was !== "idle") { setTool(null); if (zoomed) zoomOut(); exitZoomMode(); strokes = []; redraw(); }
    }
    if (ch[FX_KEY] || ch[POS_KEY] || ch[REC_KEY] || ch[HIDE_KEY]) renderRec();
  };
  chrome.storage.onChanged.addListener(onStore);

  function destroy() {
    life.abort(); mo.disconnect();
    clearInterval(tickTimer); clearInterval(renderRec.cdTimer);
    try { if (zoomed && document.body) { document.body.style.transform = saved?.transform || ""; document.body.style.transformOrigin = saved?.origin || ""; document.body.style.transition = saved?.transition || ""; } } catch {}
    try { chrome.runtime.onMessage.removeListener(onMsg); chrome.storage.onChanged.removeListener(onStore); } catch {}
    host.remove();
  }
  window.__screenrrOverlay = { alive, destroy };
  // If this copy gets orphaned later, clean up as soon as we notice
  const orphanCheck = setInterval(() => { if (!alive()) { clearInterval(orphanCheck); destroy(); } }, 3000);

  chrome.storage.local.get([REC_KEY, FX_KEY, POS_KEY, HIDE_KEY]).then((v) => {
    rec = v[REC_KEY] || rec; fx = { ...fx, ...(v[FX_KEY] || {}) }; barPos = v[POS_KEY] || null; barHidden = !!v[HIDE_KEY];
    renderRec();
  });
})();
