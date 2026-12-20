// Exact UTF-16 fingerprint used by local-save-folder-core; no save format change.
self.onmessage = ({ data: { id, raw, records } }) => {
  if (records) {
    // Only immutable JSON strings cross this boundary. Preserve native JSON
    // semantics of the synchronous live capture (including custom toJSON).
    try {
      const meta = JSON.parse(raw);
      for (const field of ['characters', 'worlds']) {
        const replacements = new Map(records[field].map(record => [record.id, JSON.parse(record.raw)]));
        if (replacements.size !== records[field].length) throw new Error('Duplicate replacement owner');
        for (let i = 0; i < meta[field].length; i++) {
          const entity = meta[field][i];
          if (!replacements.has(entity.id)) continue;
          const next = replacements.get(entity.id);
          if (next?.id !== entity.id || meta[field].filter(item => item.id === entity.id).length !== 1) throw new Error('Invalid replacement scope');
          meta[field][i] = next;
          replacements.delete(entity.id);
        }
        if (replacements.size) throw new Error('Missing replacement owner');
      }
      self.postMessage({ id, merged: JSON.stringify(meta) });
    } catch (_) { self.postMessage({ id, merged: null }); }
    return;
  }
  let a = 2166136261, b = 0x9e3779b9; // Match the synchronous legacy hash.
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charCodeAt(i);
    a = Math.imul(a ^ ch, 16777619);
    b = Math.imul(b ^ ch, 2246822519);
  }
  self.postMessage({ id, digest: raw.length + ':' + (a >>> 0).toString(36) + ':' + (b >>> 0).toString(36) });
};
