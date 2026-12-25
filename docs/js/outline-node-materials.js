// TSL versions of the outline override materials (js/world-render-pipeline.js's
// shell / target / material-ID passes and js/outline-render-performance.js's
// target alpha fill), for WebGPURenderer (js/renderer-backend.js). Each keeps
// the GLSL material's `uniforms` names, side, depth and blending settings.
//
// These are drawn as scene.overrideMaterial. WebGLRenderer hands the override
// to object.onBeforeRender, which outline-render-performance.js uses to stamp
// the source material's alpha map into the target shader; WebGPURenderer hands
// it the source material instead. So the alpha-aware nodes here read the
// source material per draw themselves (sourceMaterial()), and the
// `uTarget*` uniform slots stay only for the GLSL code's writes.
(() => {
  'use strict';
  if (window.OutlineNodeMaterials) return;

  function enabled(THREE) {
    return !!(THREE?.TSL && window.HobunjiRenderer?.nodeMaterials);
  }

  // The material the object would have drawn with, while an override draws it.
  function sourceMaterial(frame) {
    const source = frame.renderer?._currentSourceMaterial;
    if (source && source !== frame.material) return source;
    const own = frame.object?.material;
    return Array.isArray(own) ? own[0] : own;
  }

  // Inverted-hull extrusion (the GLSL _targetOutlineVert / shell vertex shader):
  // push the clip position along the screen-space direction of the view normal
  // by uThickness NDC units. positionLocal/normalView already carry skinning
  // and instancing.
  function extrudedClip(THREE, thickness) {
    const { Fn, vec4, positionLocal, normalView, modelViewMatrix, cameraProjectionMatrix, normalize, length, select, vec2 } = THREE.TSL;
    return Fn(() => {
      const viewPos = modelViewMatrix.mul(vec4(positionLocal, 1)).toVar();
      const clip = cameraProjectionMatrix.mul(viewPos).toVar();
      const clipN = cameraProjectionMatrix.mul(viewPos.add(vec4(normalize(normalView), 0))).toVar();
      const dir = clipN.xy.div(clipN.w).sub(clip.xy.div(clip.w)).toVar();
      const len = length(dir);
      const unit = select(len.greaterThan(1e-5), dir.div(len), vec2(0));
      return vec4(clip.xy.add(unit.mul(thickness).mul(clip.w)), clip.zw);
    })();
  }

  // The source material's map as a cutout: { uses, alpha } per draw, the
  // GLSL hook's uTargetUsesAlphaMap / texture2D(uTargetAlphaMap, vTargetUv).a.
  function sourceCutout(THREE) {
    const ports = window.HobunjiNodePorts, { uv, vec3 } = THREE.TSL;
    const cutoutOf = frame => {
      const source = sourceMaterial(frame), map = source?.map, cutoff = Number(source?.alphaTest);
      return map?.isTexture && Number.isFinite(cutoff) && cutoff > 0 ? { map, cutoff } : null;
    };
    const uses = ports.fromDrawn(0, frame => (cutoutOf(frame) ? 1 : 0));
    const cutoff = ports.fromDrawn(0.5, frame => cutoutOf(frame)?.cutoff);
    const matrix = ports.fromDrawn(new THREE.Matrix3(), frame => {
      const map = cutoutOf(frame)?.map;
      if (!map) return null;
      if (map.matrixAutoUpdate !== false) map.updateMatrix?.();
      return map.matrix?.isMatrix3 ? map.matrix : null;
    });
    const map = ports.textureFromDrawn(frame => cutoutOf(frame)?.map);
    const alpha = map.sample(matrix.mul(vec3(uv(), 1)).xy).a;
    return { uses, cutoff, alpha };
  }

  // Write-only slots for the GLSL hook's per-draw uniforms.
  function targetSlots(THREE) {
    return {
      uTargetAlphaMap: { value: null }, uTargetAlphaCutoff: { value: 0.5 },
      uTargetUsesAlphaMap: { value: 0 }, uTargetUvTransform: { value: new THREE.Matrix3() },
    };
  }

  // The drawn object's outline strength (js/zone-tree-fade.js), 1 when unset.
  function inkNode() {
    return window.HobunjiNodePorts.fromDrawn(1, frame => frame.object?.userData?.hobunjiOutlineInk ?? 1);
  }

  // Screen-mode mask: front faces, ink strength in red.
  function mask(THREE) {
    const { vec4 } = THREE.TSL;
    const material = new THREE.NodeMaterial();
    Object.assign(material, { name: 'hobunji_shell_mask', side: THREE.FrontSide, fog: false, lights: false });
    const ink = inkNode();
    material.fragmentNode = vec4(ink, ink, ink, 1);
    return material;
  }

  function shell(THREE) {
    const { uniform, vec4 } = THREE.TSL;
    const material = new THREE.NodeMaterial();
    Object.assign(material, { name: 'hobunji_shell_outline', side: THREE.BackSide, depthWrite: false, depthFunc: THREE.LessDepth, fog: true, lights: false });
    material.userData = { hobunjiGeneratedShellOutline: true };
    material.uniforms = {
      uThickness: uniform(0.006),
      // The GLSL fog slots, kept for API parity; node fog reads the scene directly.
      fogColor: { value: new THREE.Color() }, fogDensity: { value: 0.00025 }, fogNear: { value: 1 }, fogFar: { value: 2000 },
    };
    material.vertexNode = extrudedClip(THREE, material.uniforms.uThickness.mul(inkNode()));
    material.fragmentNode = vec4(0, 0, 0, 1); // Black, then scene fog (material.fog) like the GLSL mix.
    return material;
  }

  // Red/green target outline, already alpha-aware (outline-render-performance's
  // ensureTargetAlphaAwareShader is what the GLSL version gets patched with).
  function target(THREE, color, thickness = 0.009) {
    const { Fn, If, Discard, uniform, vec4 } = THREE.TSL;
    const material = new THREE.NodeMaterial();
    Object.assign(material, { name: 'hobunji_target_outline', side: THREE.BackSide, depthWrite: false, depthFunc: THREE.LessDepth, fog: false, lights: false });
    const u = material.uniforms = { uThickness: uniform(thickness), uColor: uniform(new THREE.Color(color)), ...targetSlots(THREE) };
    material.userData = { hobunjiTargetAlphaAware: true };
    material.vertexNode = extrudedClip(THREE, u.uThickness);
    const cutout = sourceCutout(THREE);
    material.fragmentNode = Fn(() => {
      If(cutout.uses.greaterThan(0.5).and(cutout.alpha.lessThan(cutout.cutoff)), () => { Discard(); });
      return vec4(u.uColor, 1);
    })();
    return material;
  }

  // Flat target fill over alpha-cutout cards (targetAlphaFillMaterial).
  function targetFill(THREE) {
    const { Fn, If, Discard, uniform, vec4 } = THREE.TSL;
    const material = new THREE.NodeMaterial();
    Object.assign(material, {
      name: 'hobunji_target_alpha_fill', transparent: true, depthWrite: false, depthTest: true, depthFunc: THREE.LessEqualDepth,
      blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false, lights: false,
    });
    const u = material.uniforms = { uColor: uniform(new THREE.Color(0xff2a1f)), uAlpha: uniform(0.42), ...targetSlots(THREE) };
    material.userData = { hobunjiTargetAlphaAware: true, hobunjiTargetAlphaFill: true };
    const cutout = sourceCutout(THREE);
    material.fragmentNode = Fn(() => {
      If(cutout.uses.lessThan(0.5), () => { Discard(); });
      const alpha = cutout.alpha.toVar();
      If(alpha.lessThan(cutout.cutoff), () => { Discard(); });
      return vec4(u.uColor, u.uAlpha.mul(alpha));
    })();
    return material;
  }

  // Flat ID colour for the material-seam pass. Parts stamp the shared colour
  // in onBeforeRender, which WebGPURenderer also calls right before the draw;
  // the uniform re-reads it per draw.
  function materialId(THREE) {
    const { uniform, vec4 } = THREE.TSL;
    const material = new THREE.NodeMaterial();
    Object.assign(material, { name: 'hobunji_material_id', fog: false, lights: false });
    const idColor = new THREE.Color(0, 0, 0);
    const node = uniform(idColor).onObjectUpdate(() => idColor);
    material.uniforms = { uIdColor: { get value() { return idColor; }, set value(v) { if (v?.isColor) idColor.copy(v); } } };
    material.fragmentNode = vec4(node, 1);
    return material;
  }

  window.OutlineNodeMaterials = { enabled, sourceMaterial, mask, shell, target, targetFill, materialId };
})();
