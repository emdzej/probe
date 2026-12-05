const out = (msg, ok) => postMessage({ msg, ok });
let port;

async function firstPort() {
  const ports = await navigator.serial.getPorts();
  out(`getPorts() -> ${ports.length} port(s)`, ports.length > 0 ? true : undefined);
  return ports[0];
}

onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.cmd === "caps") {
      out(`navigator.serial in a dedicated worker: ${"serial" in navigator}`, "serial" in navigator);
      out(`showDirectoryPicker in a worker: ${"showDirectoryPicker" in self} (expected false: handles come from the page)`);
      out(`WebAssembly: ${typeof WebAssembly}, SharedArrayBuffer: ${typeof SharedArrayBuffer}, crossOriginIsolated: ${self.crossOriginIsolated}`);
    } else if (m.cmd === "serial") {
      port = await firstPort();
      if (!port) return out("no granted port: press 2 first (the grant is per origin and shared with workers)", false);
      await port.open({ baudRate: 9600 });
      out("port.open() from the worker succeeded", true);
      out(`readable=${!!port.readable} writable=${!!port.writable}`, !!port.readable && !!port.writable);
    } else if (m.cmd === "echo") {
      port ??= await firstPort();
      if (!port) return out("no granted port", false);
      if (!port.readable) await port.open({ baudRate: 9600 });
      const w = port.writable.getWriter(), r = port.readable.getReader();
      await w.write(new Uint8Array([0x68, 0x69]));
      const t = setTimeout(() => r.cancel().catch(() => {}), 1500);
      const { value } = await r.read();
      clearTimeout(t);
      w.releaseLock(); r.releaseLock();
      out(value ? `echo: ${[...value].map((b) => b.toString(16)).join(" ")} (loopback works)` : "no echo (no loopback fitted; the API itself works)", value ? true : undefined);
    } else if (m.cmd === "dir") {
      const h = m.handle;
      out(`handle arrived: ${h.kind} "${h.name}", permission=${await h.queryPermission({ mode: "read" })}`);
      let n = 0, size = 0, first = "";
      for await (const [name, e2] of h.entries()) {
        n++;
        if (e2.kind === "file" && !first) {
          const f = await e2.getFile();
          first = name; size = f.size;
          await f.slice(0, 16).arrayBuffer();
        }
      }
      out(`worker listed ${n} entries; read a file (${first}, ${size} bytes) through the handle`, true);
    }
  } catch (err) {
    out(`${m.cmd} failed: ${err.name}: ${err.message}`, false);
  }
};
