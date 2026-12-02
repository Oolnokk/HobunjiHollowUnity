// Data-only authoring helpers. Import files are parsed as JSON, never executed.
(() => {
  'use strict';
  const prefix = 'window.CompendiumLoreData = '; // File envelope shared with the game catalog.
  const normalize = value => value.normalize('NFC').replace(/[’‘]/g, "'"); // Match the game's proper-name normalization.
  function validate(rows) {
    if (!Array.isArray(rows) || !rows.length) throw Error('Expected a nonempty lore catalog.');
    const seen = new Set(); // Unique save keys.
    const aliases = new Map(); // Reject aliases that could silently route to another entry.
    for (const row of rows) {
      if (!row || typeof row.title !== 'string' || !row.title.trim() || seen.has(row.title) ||
          typeof row.description !== 'string' || !Array.isArray(row.aliases) ||
          !row.aliases.length || !row.aliases.every(alias => typeof alias === 'string' && alias.trim()) ||
          !row.aliases.includes(row.title)) throw Error('Invalid lore entry: ' + (row?.title || '(unnamed)'));
      seen.add(row.title);
      for (const alias of row.aliases) {
        const key = normalize(alias); // Straight and curly apostrophes share a lookup key.
        if (aliases.has(key) && aliases.get(key) !== row.title) throw Error('Ambiguous lore alias: ' + alias);
        aliases.set(key,row.title);
      }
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
  function readDraft(draft) {
    if (!draft || typeof draft.baseline !== 'string' || !Array.isArray(draft.edited)) throw Error('Invalid draft backup.');
    const base = parse(draft.baseline); // Read the previous published version without executing code.
    const edits = new Map(); // Previously authored descriptions by their original title.
    const titles = new Set(base.map(row => row.title));
    for (const pair of draft.edited) {
      if (!Array.isArray(pair) || pair.length !== 2 || !titles.has(pair[0]) || typeof pair[1] !== 'string' || edits.has(pair[0])) throw Error('Invalid draft entry.');
      edits.set(pair[0],pair[1]);
    }
    return {base, rows:base.map(row => ({...row, description:edits.has(row.title) ? edits.get(row.title) : row.description}))};
  }
  function recoverDraft(base, current, draft) {
    const previous = readDraft(draft); // Three-way merge: published old, authored old, current.
    const rows = importDescriptions(base,current);
    const byAlias = new Map(); // Current aliases can resolve former canonical names.
    for (const row of rows) for (const alias of row.aliases) byAlias.set(normalize(alias),row);
    const published = new Map(base.map(row => [row.title,row.description]));
    const proposals = new Map(); // Multiple former names can now refer to the same entry.
    const conflicts = [];
    let recovered = 0;
    for (let i=0;i<previous.rows.length;i++) {
      const old = previous.base[i], edited = previous.rows[i];
      if (edited.description === old.description) continue;
      const target = byAlias.get(normalize(old.title));
      if (!target) { conflicts.push(old.title); continue; }
      if (!proposals.has(target.title)) proposals.set(target.title,[]);
      proposals.get(target.title).push({old,edited,target});
    }
    for (const group of proposals.values()) {
      const {target,edited} = group[0];
      if (group.some(item => item.edited.description !== edited.description ||
          (target.description !== item.old.description && target.description !== edited.description) ||
          (published.get(target.title) !== item.old.description && published.get(target.title) !== edited.description))) {
        conflicts.push(...group.map(item=>item.old.title));
        continue;
      }
      if (target.description !== edited.description) { target.description = edited.description; recovered++; }
    }
    return {rows,recovered,conflicts};
  }
  window.CompendiumLoreEditorCore = Object.freeze({parse, serialize, importDescriptions, readDraft, recoverDraft});
})();
