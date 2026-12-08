// Exact UTF-16 fingerprint used by local-save-folder-core; no save format change.
self.onmessage = ({ data: { id, raw } }) => {
  let a = 2166136261, b = 0x9e3779b9; // Match the synchronous legacy hash.
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charCodeAt(i);
    a = Math.imul(a ^ ch, 16777619);
    b = Math.imul(b ^ ch, 2246822519);
  }
  self.postMessage({ id, digest: raw.length + ':' + (a >>> 0).toString(36) + ':' + (b >>> 0).toString(36) });
};
