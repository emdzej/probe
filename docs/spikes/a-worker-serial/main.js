const log = document.getElementById("log");
const say = (s, cls) => {
  const d = document.createElement("div");
  if (cls) d.className = cls;
  d.textContent = s;
  log.append(d);
};
const worker = new Worker("worker.js", { type: "module" });
worker.onmessage = (e) => say(`worker: ${e.data.msg}`, e.data.ok === true ? "ok" : e.data.ok === false ? "no" : "");
worker.onerror = (e) => say(`worker error: ${e.message}`, "no");

document.getElementById("probe").onclick = () => {
  say(`main: navigator.serial=${"serial" in navigator}, showDirectoryPicker=${"showDirectoryPicker" in window}, secure=${isSecureContext}`);
  worker.postMessage({ cmd: "caps" });
  try {
    const sw = new SharedWorker("shared.js", { type: "module" });
    sw.port.onmessage = (e) => say(`shared worker: ${e.data}`);
    sw.port.start();
  } catch (e) {
    say(`shared worker: cannot start (${e.message})`, "no");
  }
};
document.getElementById("grant").onclick = async () => {
  try {
    const p = await navigator.serial.requestPort();
    const i = p.getInfo();
    say(`main: granted port vendor=${i.usbVendorId?.toString(16)} product=${i.usbProductId?.toString(16)}`, "ok");
  } catch (e) {
    say(`main: requestPort failed: ${e.message}`, "no");
  }
};
document.getElementById("serial").onclick = () => worker.postMessage({ cmd: "serial" });
document.getElementById("echo").onclick = () => worker.postMessage({ cmd: "echo" });
document.getElementById("dir").onclick = async () => {
  try {
    const h = await window.showDirectoryPicker({ mode: "read" });
    worker.postMessage({ cmd: "dir", handle: h }); // FileSystemDirectoryHandle is structured-cloneable
  } catch (e) {
    say(`main: picker failed: ${e.message}`, "no");
  }
};
