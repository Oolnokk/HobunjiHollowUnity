// Held-seed input/reticle adapter.
//
// game.js deliberately hides the equipped tool and returns early from
// updateToolMesh() while an inventory item is held. Tool actions normally fire
// at the strike point inside that update loop, so a plant_* action queued while
// holding seeds can remain frozen until the player switches back to a tool.
// Planting is an immediate item action. GameplayInputRouter drives the native arch
// and game.js delegates mutation to the inventory metadata bridge.
(() => {
  'use strict';

  if (window.HobunjiHeldSeedActionBridge) return;

  const ARCH_IDS = ['btnAction1', 'btnAction2', 'btnAction3', 'btnItemAction1', 'btnItemAction2']; // Used to map the five visible action-arch buttons back to semantic action1..action5 slots.
  const pointerStates = new Map(); // Used to distinguish an ordinary Plant tap from the existing drag-to-aim gesture.
  let cachedReticleMesh = null; // Used to avoid traversing the farm scene on every rendered frame once its unique wireframe tile reticle is found.
  let plantReticleMaterial = null; // Used to render a valid held-seed target with the game's normal gold reticle color.
  let previousRendererRender = null; // Used to preserve the existing renderer hook chain while adding the seed-validity visual override.

  function plantApi() {
    return window.HobunjiInventoryActionMetadataBridge || null;
  }

  function visiblePlantSlot() {
    if (typeof document === 'undefined') return null;
    for (let index = 0; index < ARCH_IDS.length; index++) {
      const button = document.getElementById(ARCH_IDS[index]); // Used to inspect the exact slot currently populated by refreshActionBar().
      const action = button?.dataset?.action || '';
      if (!button || button.classList.contains('abt-hidden') || !action.startsWith('plant_')) continue;
      return { button, action, slot: index + 1 };
    }
    return null;
  }

  function dispatchPlant(action) {
    const api = plantApi(); // Used as the single public owner of planting validation, inventory mutation, persistence, and feedback.
    if (!api?.tryPlantAction || !String(action || '').startsWith('plant_')) return false;
    const result = api.tryPlantAction(action);
    return result?.handled !== false;
  }

  function isReticleMesh(object) {
    const p = object?.geometry?.parameters;
    if (!object?.isMesh || !p || !object.material?.wireframe) return false;
    return Math.abs(Number(p.width) - 1) < 0.0001
      && Math.abs(Number(p.height) - 0.06) < 0.0001
      && Math.abs(Number(p.depth) - 1) < 0.0001;
  }

  function reticleForScene(scene) {
    if (cachedReticleMesh?.parent && cachedReticleMesh.parent === scene) return cachedReticleMesh;
    cachedReticleMesh = null;
    scene?.traverse?.(object => {
      if (!cachedReticleMesh && isReticleMesh(object)) cachedReticleMesh = object;
    });
    return cachedReticleMesh;
  }

  function applyPlantReticle(scene) {
    const plant = visiblePlantSlot();
    if (!plant || plant.button.classList.contains('blocked')) return;
    const reticle = reticleForScene(scene); // Used only after refreshActionBar has already declared the selected seed valid on this exact target tile.
    if (!reticle || !window.THREE?.MeshBasicMaterial) return;
    if (!plantReticleMaterial) {
      plantReticleMaterial = new window.THREE.MeshBasicMaterial({
        color: 0xf9e28a,
        wireframe: true,
        transparent: true,
        opacity: 0.85,
      });
    }
    reticle.material = plantReticleMaterial;
  }

  function installReticleRenderHook() {
    // The reticle material choice is idempotent within a frame: once per
    // world frame (js/render-hooks.js) instead of on every pass.
    if (window.RenderHooks?.register) {
      window.RenderHooks.register({
        id: 'held-seed-reticle',
        owner: 'held-seed-action-bridge.js',
        order: window.RenderHooks.ORDER.HELD_SEED_RETICLE,
        scope: 'frame',
        before: ctx => applyPlantReticle(ctx.scene),
      });
      return;
    }
    const prototype = window.THREE?.WebGLRenderer?.prototype; // Fallback for pages without render-hooks.js.
    if (!prototype || prototype.__heldSeedReticleHookInstalled || typeof prototype.render !== 'function') return;
    previousRendererRender = prototype.render; // Used to chain after PlayerBodyTransformComposer/other renderer wrappers already installed by the loader.
    prototype.render = function heldSeedAwareRender(scene, camera, ...rest) {
      applyPlantReticle(scene);
      return previousRendererRender.call(this, scene, camera, ...rest);
    };
    // held-object-render-order.js's internal depth-replay passes look for the
    // TRUE, undecorated render() by walking a chain of __hobunji*Original
    // markers (see its unwrapRendererRender) — without this marker those
    // replay passes stop unwrapping here instead of reaching the real render.
    prototype.render.__hobunjiHeldSeedActionOriginal = previousRendererRender;
    prototype.__heldSeedReticleHookInstalled = true;
  }

  installReticleRenderHook();

  window.HobunjiHeldSeedActionBridge = {
    dispatchPlant,
    getDebug: () => {
      const plant = visiblePlantSlot(); // Used by Pixel-Probe-adjacent diagnostics without exposing private game.js state.
      return {
        visibleAction: plant?.action || null,
        slot: plant?.slot || null,
        blocked: plant ? plant.button.classList.contains('blocked') : null,
      };
    },
  };
})();
