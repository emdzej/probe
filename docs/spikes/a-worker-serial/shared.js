onconnect = (e) => {
  const p = e.ports[0];
  p.postMessage(`navigator.serial in a SharedWorker: ${typeof navigator !== "undefined" && "serial" in navigator}`);
};
