// Writes the recording straight into its final file (Origin Private File System) as it is recorded.
// A sync access handle writes in place - no hidden temp file - so if the tab is closed, Chrome crashes
// or the PC shuts down, everything recorded up to the last second is still on disk and can be saved.

let handle = null;
let offset = 0;
let sinceFlush = 0;

self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === "open") {
      if (handle) { try { handle.flush(); handle.close(); } catch {} }
      const root = await navigator.storage.getDirectory();
      const fh = await root.getFileHandle(m.name, { create: true });
      handle = await fh.createSyncAccessHandle();
      handle.truncate(0);
      offset = 0; sinceFlush = 0;
      self.postMessage({ id: m.id, ok: true });
    } else if (m.type === "write") {
      const data = new Uint8Array(m.buf);
      let done = 0;
      while (done < data.length) done += handle.write(data.subarray(done), { at: offset + done });
      offset += done;
      if (++sinceFlush >= 3) { handle.flush(); sinceFlush = 0; } // on disk every ~3 s
      self.postMessage({ id: m.id, ok: true, bytes: offset });
    } else if (m.type === "close") {
      if (handle) { handle.flush(); handle.close(); handle = null; }
      self.postMessage({ id: m.id, ok: true, bytes: offset });
    }
  } catch (err) {
    self.postMessage({ id: m.id, ok: false, error: String(err?.message || err) });
  }
};
