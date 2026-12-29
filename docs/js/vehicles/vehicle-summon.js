// The mount button does two things: a tap calls or dismisses the mount (or boards/leaves a wagon), a hold opens the
// shared selection arch with owned vehicles. The arch itself is drawn by js/action-arc-ui.js.
(() => {
  'use strict';
  let deps = null;
  let held = null; // { source, timer, open } for the one press in progress.

  const arc = () => window._desktopSelectionArc;
  const isArch = () => !!arc()?.currentMode?.()?.startsWith('entries:vehicle-');

  function tap() {
    if (!window.WagonPrototype?.handleToggleMount()) window.Mounts?.toggleMount();
  }

  function clear() {
    if (held?.timer) clearTimeout(held.timer);
    held = null;
  }

  function press(source) {
    if (held) return;
    held = { source, open: false, timer: null };
    held.timer = setTimeout(() => {
      if (!held || deps.isMenuOpen()) { clear(); return; }
      held.timer = null;
      held.open = true;
      arc()?.openVehicles(held.source);
    }, window.InputHoldTiming?.thresholdMs?.(320) ?? 320);
  }

  function release(source) {
    if (!held || held.source !== source) return;
    const { open } = held;
    clear();
    if (!open) tap();
    else if (isArch()) arc().releaseSelection(); // Commits a highlighted wagon; a bare category just closes.
  }

  function cancel() {
    if (held?.open && isArch()) arc().close();
    clear();
  }

  function move(x, y) { if (held?.open && isArch()) arc().movePointer(x, y); }

  // Arch entries for one side. Wagons without an animal stay listed so the player learns why they cannot be called.
  function entries(kind) {
    const note = (id, icon, label) => ({ id, icon, label, className: 'potion-category muted', disabled: true });
    if (kind !== 'wagons') return [note('boats-later', '⛵', 'No boats yet')];
    const wagons = window.WagonGarage?.list() || [];
    if (!wagons.length) return [note('no-wagons', '🪚', 'Order at the carpenter')];
    if (!window.WagonGarage.canSummon()) return [note('wagon-locked', '🔒', 'The owner or a permitted farmhand calls it')];
    return wagons.map(wagon => {
      const animal = window.WagonGarage.animalFor(wagon);
      return {
        id: wagon.id, icon: '🛞', label: animal ? `${wagon.name} · ${animal.name}` : `${wagon.name} · needs an animal`,
        className: animal ? 'potion-category' : 'potion-category muted',
        onSelect: () => window.WagonGarage.summon(wagon.id),
      };
    });
  }

  function init(injected) { deps = injected; }

  window.VehicleSummon = { init, press, release, cancel, move, entries };
})();
