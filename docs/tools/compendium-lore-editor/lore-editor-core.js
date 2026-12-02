// Data-only authoring helpers. Import files are parsed as JSON, never executed.
(() => {
  'use strict';
  const prefix = 'window.CompendiumLoreData = '; // File envelope shared with the game catalog.
  function validate(rows) {
    if (!Array.isArray(rows) || !rows.length) throw Error('Expected a nonempty lore catalog.');
    const seen = new Set(); // Unique save keys.
    for (const row of rows) {
      if (!row || typeof row.title !== 'string' || !row.title.trim() || seen.has(row.title) ||
          typeof row.description !== 'string' || !Array.isArray(row.aliases) ||
          !row.aliases.length || !row.aliases.every(alias => typeof alias === 'string' && alias.trim()) ||
          !row.aliases.includes(row.title)) throw Error('Invalid lore entry: ' + (row?.title || '(unnamed)'));
      seen.add(row.title);
    }
    return rows;
  }
  function parse(source) {
    const text = source.trim(); // Permit only the expected assignment and JSON payload.
    if (!text.startsWith(prefix) || !text.endsWith(';')) throw Error('Not a compendium-lore-data.js file.');
    return validate(JSON.parse(text.slice(prefix.length, -1)));
  }
  function serialize(rows) {
    return prefix + JSON.stringify(validate(rows), null, 2) + ';\n';
  }
  function importDescriptions(base, imported) {
    validate(base);
    validate(imported);
    const byTitle = new Map(imported.map(row => [row.title, row])); // Imported descriptions indexed by save key.
    if (base.length !== imported.length) throw Error('Catalog entries differ; use a matching game version.');
    return base.map(row => {
      const incoming = byTitle.get(row.title); // Preserve canonical titles, ordering and aliases.
      if (!incoming || JSON.stringify(row.aliases) !== JSON.stringify(incoming.aliases)) {
        throw Error('Catalog names or aliases differ: ' + row.title);
      }
      return {...row, description:incoming.description};
    });
  }
  window.CompendiumLoreEditorCore = Object.freeze({parse, serialize, importDescriptions});
})();
