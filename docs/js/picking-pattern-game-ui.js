// Loadout → Instrument entry points for players' own picking patterns: the pattern editor and JSON import.
// The editor is the Music Lab's piano roll in player mode, shown over the game.
(() => {
  'use strict';
  if (window.PickingPatternGameUI) return;
  const EDITOR_SRC = 'tools/kurraya-music-lab/index.html?player=1&v=20261224kurlab1';

  function button(text,onClick) {
    const node = document.createElement('button');
    node.type = 'button'; node.className = 'ii-btn'; node.textContent = text;
    node.addEventListener('click',onClick);
    return node;
  }

  let openOverlay = null; // MusicSystem ducks the soundtrack while the editor is up, as it does for a played instrument.

  function openEditor(onClose) {
    const overlay = document.createElement('div');
    overlay.id = 'pickingPatternEditor';
    overlay.setAttribute('data-ctrl-panel', ''); // Controller B can close it.
    overlay.style.cssText = 'position:fixed;inset:0;z-index:100000;display:flex;flex-direction:column;background:#090e17';
    const frame = document.createElement('iframe');
    frame.src = EDITOR_SRC;
    frame.title = 'Picking pattern editor';
    frame.style.cssText = 'flex:1;border:0;width:100%';
    const close = button('✕ Close pattern editor',() => { overlay.remove(); openOverlay = null; onClose?.(); });
    close.style.cssText = 'min-height:44px;margin:6px';
    overlay.append(close,frame);
    document.body.appendChild(overlay);
    openOverlay = overlay;
  }

  // `onChange` redraws the caller's pattern lists after the player's library may have changed.
  function mount(container,onChange) {
    const row = document.createElement('div');
    row.className = 'ranged-loadout-dev-row';
    const status = document.createElement('div');
    status.className = 'settings-desc';
    status.setAttribute('role','status');
    const input = document.createElement('input');
    input.type = 'file'; input.accept = '.json,application/json'; input.hidden = true;
    input.addEventListener('change',async () => {
      const file = input.files?.[0];
      if (!file) return;
      try {
        const count = window.PickingPatterns.importText(await file.text());
        onChange?.(`Imported ${count} pattern(s).`);
      } catch (error) { status.textContent = `Import failed: ${error.message}`; }
      input.value = '';
    });
    row.append(button('Make your own pattern',() => openEditor(() => onChange?.())),button('Import patterns (JSON)',() => input.click()),input);
    container.append(row,status);
    return status;
  }

  window.PickingPatternGameUI = Object.freeze({mount,openEditor,isOpen:() => !!openOverlay?.isConnected});
})();
