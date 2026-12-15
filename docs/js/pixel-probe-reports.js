(() => {
  'use strict';

  const providers = new Map(); // One formatter per diagnostic domain, collected only on an armed tap.

  function register(id, format, { atClick = false } = {}) {
    if (!id || typeof format !== 'function') throw new TypeError('Pixel Probe provider requires an ID and a formatter');
    providers.set(id, { id, format, atClick });
  }

  function formatLines(provider, sample) {
    try {
      const result = provider.format(sample); // Domains return copyable text or a list of plain-text lines.
      if (typeof result === 'string') return result.split('\n');
      return Array.isArray(result) ? result.filter(line => typeof line === 'string') : [];
    } catch (error) {
      return [provider.id + ' diagnostics unavailable: ' + String(error?.message || error)];
    }
  }

  function begin(sample) {
    // Keep tap-time results local to this capture. Late-formatting providers run
    // only after the existing Pixel Probe has finished its async work.
    const entries = Array.from(providers.values()); // A provider loaded mid-capture joins the following report.
    const clickLines = new Map(); // Ray sections must sample collision before any probe-only renders.
    for (const provider of entries) {
      if (provider.atClick) clickLines.set(provider, formatLines(provider, sample));
    }
    return () => entries.flatMap(provider => clickLines.get(provider) ?? formatLines(provider, sample));
  }

  window.PixelProbeReports = Object.freeze({ register, begin });
})();
