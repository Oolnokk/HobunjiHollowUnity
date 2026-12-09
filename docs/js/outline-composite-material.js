// Full-screen outline composite material (extracted from game.js).
// With outlines on, game.js renders the world into an offscreen target and
// this pass copies it to the canvas, optionally darkening furniture/terrain
// material-ID seams (off by default; when off every pixel takes one texture
// read). game.js owns the target, scene/camera and uniform updates:
//   const _postMat = window.OutlineCompositeMaterial.create(THREE);
(() => {
  'use strict';

  function createGlsl(THREE) {
    return new THREE.ShaderMaterial({
      uniforms: {
        tColor: { value: null }, tEdgeId: { value: null },
        tEdgeIdDepth: { value: null }, tSceneDepth: { value: null },
        uTexel: { value: new THREE.Vector2(1, 1) },
        uCameraNear: { value: 0.1 }, uCameraFar: { value: 200 },
        uSeamOutlinesOn: { value: 0 },
        tShellMaskDepth: { value: null }, // Depth of only the curved, shell-tagged geometry.
        uDepthOutlinesOn: { value: 0 }, // Uniform branch: no extra samples in shell/none modes.
        uOrthographic: { value: 0 },
        uDepthOutlineDistanceTaper: { value: 0 }, // Experimental, screen ink only.
        uDepthOutlineWobble: { value: 0 }, // Experimental, screen ink only.
        // Valid identity even before the first enabled frame; the pipeline supplies clip-to-world.
        uOutlineClipToWorld: { value: new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]) },
        uFeyBlurStrength: { value: 0 }, // Smooth local phase-transition progress; zero bypasses all extra samples.
        uFeyFocus: { value: new THREE.Vector2(0, 0) }, // Player's horizontal world position in tiles.
        uFeyBlurRadii: { value: new THREE.Vector2(7, 11) }, // Sharp inner disk, fully blurred beyond outer radius.
        uDepthFogMode: { value: 0 },
        uDepthFogColor: { value: new THREE.Color(0) },
        uDepthFogNear: { value: 0 }, uDepthFogFar: { value: 1 }, uDepthFogDensity: { value: 0 },
        // Defaults from game.js's OUTLINE_RENDERING_DEFAULTS, overwritten in
        // place once config/outline-rendering.json loads.
        uSeamColorDistThresh: { value: 0.1 },
        uSeamOcclusionTolerance: { value: 0.05 },
      },
      depthTest: false, depthWrite: false,
      vertexShader: `
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
      `,
      fragmentShader: `
        uniform sampler2D tColor, tEdgeId;
        // Preserve packed-depth precision even on mobile GLSL implementations.
        uniform highp sampler2D tEdgeIdDepth, tSceneDepth;
        uniform vec2 uTexel;
        uniform float uCameraNear, uCameraFar;
        uniform float uSeamOutlinesOn;
        uniform highp sampler2D tShellMaskDepth;
        uniform float uDepthOutlinesOn, uOrthographic, uDepthFogMode;
        uniform float uDepthOutlineDistanceTaper, uDepthOutlineWobble;
        uniform highp mat4 uOutlineClipToWorld;
        uniform float uFeyBlurStrength;
        uniform vec2 uFeyFocus, uFeyBlurRadii;
        uniform vec3 uDepthFogColor;
        uniform float uDepthFogNear, uDepthFogFar, uDepthFogDensity;
        uniform float uSeamColorDistThresh, uSeamOcclusionTolerance;
        varying vec2 vUv;
        float linearDepth(float z) {
          if (uOrthographic > 0.5) return mix(uCameraNear, uCameraFar, z);
          float zNdc = z * 2.0 - 1.0;
          return (2.0 * uCameraNear * uCameraFar) / (uCameraFar + uCameraNear - zNdc * (uCameraFar - uCameraNear));
        }
        // Only darken a visible eligible pixel, never its untagged neighbor.
        // Matching full-scene depth rejects curves behind portraits, terrain and walls.
        float visibleCurve(float raw, float sceneRaw, float worldDepth) {
          // Both screen-mode targets use 24-bit depth. Never accept a curve
          // behind the visible scene except for a few quantization steps; the
          // old symmetric world-space tolerance let nearby furniture ink cover
          // a foreground PNG. Keep the existing tolerance for forward bias.
          if (raw >= 1.0 || raw - sceneRaw > 4.0 / 16777215.0) return 0.0;
          float maskDepth = linearDepth(raw);
          return step(abs(maskDepth - worldDepth), max(0.012, worldDepth * 0.0005));
        }
        // Raw device depth is affine over a projected planar face in both
        // camera projections. Convert the existing world-space thresholds to
        // raw depth at the center, not the other way around.
        float rawGapThreshold(float centerDepth, float worldGap) {
          if (uOrthographic > 0.5) return worldGap / (uCameraFar - uCameraNear);
          return (uCameraNear * uCameraFar / (uCameraFar - uCameraNear))
            * worldGap / (centerDepth * (centerDepth + worldGap));
        }
        float depthStepStrength(float centerRaw, float otherRaw, float oppositeRaw, float low, float high) {
          float outward = otherRaw - centerRaw;
          float residual = outward + (oppositeRaw - centerRaw);
          // Reject the planar slope and only ink the nearer side of a step.
          // A tolerance on the residual also suppresses gentle curvature.
          return smoothstep(low, high, min(outward, residual));
        }
        vec2 curveSample(vec2 uv) {
          float raw = texture2D(tShellMaskDepth, uv).r;
          // The raw depth is irrelevant to curveAxisEdges if the mask is absent.
          if (raw >= 1.0) return vec2(1.0, 0.0);
          float otherRaw = texture2D(tSceneDepth, uv).r;
          float otherDepth = linearDepth(otherRaw);
          return vec2(otherRaw, visibleCurve(raw, otherRaw, otherDepth));
        }
        vec2 curveAxisEdges(vec2 minus, vec2 plus, float centerRaw, float low, float high, bool axisInterior) {
          // A mask boundary is a silhouette even if its depth is continuous.
          vec2 edges = vec2(1.0 - minus.y, 1.0 - plus.y);
          // Clamped texture samples near the viewport boundary are not
          // symmetric; do not interpret their imbalance as a depth step.
          if (axisInterior && minus.y > 0.5 && plus.y > 0.5) {
            edges.x = depthStepStrength(centerRaw, minus.x, plus.x, low, high);
            edges.y = depthStepStrength(centerRaw, plus.x, minus.x, low, high);
          }
          return edges;
        }
        float protectThinGeometry(float left, float right, float down, float up) {
          float edge = max(max(left, right), max(down, up));
          // Opposing strokes overlap on narrow geometry. Retain some surface
          // color rather than filling its entire projected width with ink.
          float overlap = max(min(left, right), min(down, up));
          return edge * (1.0 - 0.45 * overlap);
        }
        // Camera-axis depth is already available. Keep near ink unchanged, and
        // retain a nonzero far stroke so distant curves do not blink out.
        float outlineDistanceScale(float depth) {
          return 1.0 - 0.65 * smoothstep(5.0, 30.0, depth);
        }
        float outlineWobbleAmplitude(float depth) {
          return 0.32 * (1.0 - smoothstep(8.0, 30.0, depth));
        }
        // Smooth triangle wave: no trig, texture reads or time-dependent seed.
        float inkWave(float phase) {
          float t = 1.0 - abs(fract(phase) * 2.0 - 1.0);
          return 2.0 * t * t * (3.0 - 2.0 * t) - 1.0;
        }
        float worldInkVariation(float rawDepth) {
          highp vec4 p = uOutlineClipToWorld * vec4(vUv * 2.0 - 1.0, rawDepth * 2.0 - 1.0, 1.0);
          highp vec3 world = p.xyz / p.w;
          // Two non-axis-aligned wavelengths; bounded, stable in world space.
          return 0.65 * inkWave(dot(world, vec3(2.1, 1.7, 2.9)))
               + 0.35 * inkWave(dot(world, vec3(-4.7, 3.1, 1.9)) + 0.37);
        }
        vec3 applyScreenOutline(vec3 color) {
          float centerMask = texture2D(tShellMaskDepth, vUv).r;
          // Empty mask pixels never receive screen ink: avoid the scene-depth fetch and conversion.
          if (centerMask >= 1.0) return color;
          float centerRaw = texture2D(tSceneDepth, vUv).r;
          float centerDepth = linearDepth(centerRaw);
          if (visibleCurve(centerMask, centerRaw, centerDepth) < 0.5) return color;
          vec2 stroke = uTexel * 12.0; // Original four symmetric taps; default look unchanged.
          if (uDepthOutlineDistanceTaper > 0.5) stroke *= outlineDistanceScale(centerDepth);
          if (uDepthOutlineWobble > 0.5) {
            // Modulate only the inward ink reach, not the visible center/depth
            // mask. Opposite taps stay symmetric for planar-slope rejection.
            float amplitude = outlineWobbleAmplitude(centerDepth);
            // Distant subpixel noise is both invisible and prone to shimmer;
            // don't reconstruct world coordinates at all when faded out.
            if (amplitude > 0.0) stroke *= 1.0 + amplitude * worldInkVariation(centerRaw);
          }
          float low = rawGapThreshold(centerDepth, max(0.105, centerDepth * 0.009));
          float high = rawGapThreshold(centerDepth, max(0.225, centerDepth * 0.018));
          vec2 margin = min(vUv, vec2(1.0) - vUv);
          vec2 horizontal = curveAxisEdges(curveSample(vUv - vec2(stroke.x, 0.0)),
            curveSample(vUv + vec2(stroke.x, 0.0)), centerRaw, low, high,
            margin.x >= stroke.x + uTexel.x * 0.5);
          vec2 vertical = curveAxisEdges(curveSample(vUv - vec2(0.0, stroke.y)),
            curveSample(vUv + vec2(0.0, stroke.y)), centerRaw, low, high,
            margin.y >= stroke.y + uTexel.y * 0.5);
          float edge = protectThinGeometry(horizontal.x, horizontal.y, vertical.x, vertical.y);
          float fog = 0.0;
          if (uDepthFogMode > 1.5) fog = 1.0 - exp(-uDepthFogDensity * uDepthFogDensity * centerDepth * centerDepth);
          else if (uDepthFogMode > 0.5) fog = smoothstep(uDepthFogNear, uDepthFogFar, centerDepth);
          return mix(color, uDepthFogColor * fog, edge);
        }
        vec3 feyBlur(vec3 sharpColor) {
          if (uFeyBlurStrength <= 0.001) return sharpColor;
          float raw = texture2D(tSceneDepth, vUv).r;
          highp vec4 p = uOutlineClipToWorld * vec4(vUv * 2.0 - 1.0, raw * 2.0 - 1.0, 1.0);
          highp vec2 worldXZ = p.xz / p.w;
          float blur = smoothstep(uFeyBlurRadii.x, uFeyBlurRadii.y, length(worldXZ-uFeyFocus)) * uFeyBlurStrength;
          if (blur <= 0.001) return sharpColor;
          // Eight symmetric taps on the existing world target, only outside the sharp disk.
          vec2 stride = uTexel * (18.0 * blur);
          vec3 sum = sharpColor * 2.0;
          sum += texture2D(tColor, vUv+vec2(stride.x,0.0)).rgb;
          sum += texture2D(tColor, vUv-vec2(stride.x,0.0)).rgb;
          sum += texture2D(tColor, vUv+vec2(0.0,stride.y)).rgb;
          sum += texture2D(tColor, vUv-vec2(0.0,stride.y)).rgb;
          sum += texture2D(tColor, vUv+stride*0.7071068).rgb;
          sum += texture2D(tColor, vUv-stride*0.7071068).rgb;
          sum += texture2D(tColor, vUv+vec2(stride.x,-stride.y)*0.7071068).rgb;
          sum += texture2D(tColor, vUv+vec2(-stride.x,stride.y)*0.7071068).rgb;
          return mix(sharpColor,sum*0.1,blur);
        }
        void main() {
          vec3 color = texture2D(tColor, vUv).rgb;
          if (uDepthOutlinesOn > 0.5) color = applyScreenOutline(color);
          // Seam outlines are off by default. A uniform branch is coherent
          // across the whole draw, so every pixel then pays one texture
          // read instead of seven in this full-screen pass.
          if (uSeamOutlinesOn < 0.5) { gl_FragColor = vec4(feyBlur(color), 1.0); return; }

          vec4 id0 = texture2D(tEdgeId, vUv);
          if (id0.a <= 0.5) { gl_FragColor = vec4(feyBlur(color), 1.0); return; }
          vec4 idL = texture2D(tEdgeId, vUv - vec2(uTexel.x, 0.0));
          vec4 idR = texture2D(tEdgeId, vUv + vec2(uTexel.x, 0.0));
          vec4 idU = texture2D(tEdgeId, vUv + vec2(0.0, uTexel.y));
          vec4 idD = texture2D(tEdgeId, vUv - vec2(0.0, uTexel.y));
          float idEdge = 0.0;
          idEdge = max(idEdge, (id0.a > 0.5 && idL.a > 0.5 && distance(id0.rgb, idL.rgb) > uSeamColorDistThresh) ? 1.0 : 0.0);
          idEdge = max(idEdge, (id0.a > 0.5 && idR.a > 0.5 && distance(id0.rgb, idR.rgb) > uSeamColorDistThresh) ? 1.0 : 0.0);
          idEdge = max(idEdge, (id0.a > 0.5 && idU.a > 0.5 && distance(id0.rgb, idU.rgb) > uSeamColorDistThresh) ? 1.0 : 0.0);
          idEdge = max(idEdge, (id0.a > 0.5 && idD.a > 0.5 && distance(id0.rgb, idD.rgb) > uSeamColorDistThresh) ? 1.0 : 0.0);

          if (idEdge <= 0.0) { gl_FragColor = vec4(feyBlur(color), 1.0); return; }

          // Occlusion test — the ID buffer was rendered with only the
          // tagged objects in view, so it has no idea a wall or other
          // untagged object sits in front of them. Compare its own depth
          // against the real scene depth at this pixel and drop the seam
          // if something closer to the camera is actually there.
          float idDepth    = linearDepth(texture2D(tEdgeIdDepth, vUv).r);
          float sceneDepth = linearDepth(texture2D(tSceneDepth, vUv).r);
          idEdge *= step(idDepth, sceneDepth + uSeamOcclusionTolerance) * uSeamOutlinesOn;

          float edge = idEdge;
          gl_FragColor = vec4(feyBlur(mix(color, vec3(0.0), edge)), 1.0);
        }
      `,
    });
  }

  // WebGPURenderer (?renderer=webgpu, js/renderer-backend.js) runs only node
  // materials, so it gets this TSL port of the GLSL above: same uniforms
  // object and names (game code writes `.uniforms.X.value`), same math. Keep
  // the two in step. Differences: WebGPU stores depth as NDC z in [0, 1]
  // (WebGL: [-1, 1] mapped to [0, 1]), handled in linearDepth() and the
  // clip-to-world reconstruction. The painterly finish, a text patch on the
  // GLSL (js/painterly-postprocess.js), is built in here instead: the same
  // uHobunjiPaintMode / tHobunjiPaint / uHobunjiPaintTexel uniforms, and
  // userData.hobunjiPainterlyNode tells painterly-postprocess.js so.
  function createNode(THREE) {
    const {
      Fn, If, uniform, texture, uv, positionGeometry, vec2, vec3, vec4, float, select,
      mix, step, smoothstep, abs, max, min, exp, fract, dot, distance,
    } = THREE.TSL;
    const material = new THREE.NodeMaterial();
    material.name = 'hobunji_outline_composite';
    material.depthTest = false;
    material.depthWrite = false;

    // Placeholders are render-target textures like the real inputs: TextureNode
    // decides at build time whether to flip V for render-target/depth textures
    // (WebGPU's top-left origin), so a plain DataTexture would render upside down.
    const placeholderTarget = new THREE.RenderTarget(1, 1, { depthTexture: new THREE.DepthTexture(1, 1) });
    const textureUniform = depth => {
      const placeholder = depth ? placeholderTarget.depthTexture : placeholderTarget.texture;
      const node = texture(placeholder);
      return { node, get value() { return node.value === placeholder ? null : node.value; }, set value(v) { if (v) node.value = v; } };
    };
    const u = {
      tColor: textureUniform(false), tEdgeId: textureUniform(false),
      tEdgeIdDepth: textureUniform(true), tSceneDepth: textureUniform(true), tShellMaskDepth: textureUniform(true),
      uTexel: uniform(new THREE.Vector2(1, 1)),
      uCameraNear: uniform(0.1), uCameraFar: uniform(200),
      uSeamOutlinesOn: uniform(0), uDepthOutlinesOn: uniform(0), uOrthographic: uniform(0),
      uDepthOutlineDistanceTaper: uniform(0), uDepthOutlineWobble: uniform(0),
      uOutlineClipToWorld: uniform(new THREE.Matrix4()),
      uFeyBlurStrength: uniform(0), uFeyFocus: uniform(new THREE.Vector2(0,0)), uFeyBlurRadii: uniform(new THREE.Vector2(7,11)),
      uDepthFogMode: uniform(0), uDepthFogColor: uniform(new THREE.Color(0)),
      uDepthFogNear: uniform(0), uDepthFogFar: uniform(1), uDepthFogDensity: uniform(0),
      uSeamColorDistThresh: uniform(0.1), uSeamOcclusionTolerance: uniform(0.05),
      uHobunjiPaintMode: uniform(0), tHobunjiPaint: textureUniform(false), uHobunjiPaintTexel: uniform(new THREE.Vector2(1, 1)),
    };
    material.uniforms = u;
    material.userData = { hobunjiPainterlyNode: true };

    material.vertexNode = vec4(positionGeometry.xy, 0, 1);
    material.fragmentNode = Fn(builder => {
      const zeroToOneDepth = builder.renderer?.coordinateSystem === THREE.WebGPUCoordinateSystem;
      const vUv = uv();
      // Render targets are sampled in texture space: WebGPU stores them top row
      // first, and on the WebGL2 backend TextureNode flips this back for them.
      const texUv = vec2(vUv.x, vUv.y.oneMinus());
      const near = u.uCameraNear, far = u.uCameraFar, ortho = u.uOrthographic.greaterThan(0.5);
      const depthAt = (tex, coord) => float(tex.node.sample(coord));
      const linearDepth = z => select(ortho, mix(near, far, z), zeroToOneDepth
        ? near.mul(far).div(far.sub(z.mul(far.sub(near))))
        : near.mul(far).mul(2).div(far.add(near).sub(z.mul(2).sub(1).mul(far.sub(near)))));
      const visibleCurve = (raw, sceneRaw, worldDepth) => select(
        raw.greaterThanEqual(1).or(raw.sub(sceneRaw).greaterThan(4 / 16777215)), float(0),
        step(abs(linearDepth(raw).sub(worldDepth)), max(0.012, worldDepth.mul(0.0005))));
      const rawGapThreshold = (centerDepth, worldGap) => select(ortho, worldGap.div(far.sub(near)),
        near.mul(far).div(far.sub(near)).mul(worldGap).div(centerDepth.mul(centerDepth.add(worldGap))));
      const depthStepStrength = (centerRaw, otherRaw, oppositeRaw, low, high) => {
        const outward = otherRaw.sub(centerRaw);
        return smoothstep(low, high, min(outward, outward.add(oppositeRaw.sub(centerRaw))));
      };
      const curveSample = coord => {
        const raw = depthAt(u.tShellMaskDepth, coord);
        const otherRaw = depthAt(u.tSceneDepth, coord);
        return select(raw.greaterThanEqual(1), vec2(1, 0), vec2(otherRaw, visibleCurve(raw, otherRaw, linearDepth(otherRaw))));
      };
      const curveAxisEdges = (minus, plus, centerRaw, low, high, axisInterior) => select(
        axisInterior.and(minus.y.greaterThan(0.5)).and(plus.y.greaterThan(0.5)),
        vec2(depthStepStrength(centerRaw, minus.x, plus.x, low, high), depthStepStrength(centerRaw, plus.x, minus.x, low, high)),
        vec2(float(1).sub(minus.y), float(1).sub(plus.y)));
      const inkWave = phase => {
        const t = float(1).sub(abs(fract(phase).mul(2).sub(1)));
        return t.mul(t).mul(float(3).sub(t.mul(2))).mul(2).sub(1);
      };
      const worldInkVariation = rawDepth => {
        const p = u.uOutlineClipToWorld.mul(vec4(vUv.mul(2).sub(1), zeroToOneDepth ? rawDepth : rawDepth.mul(2).sub(1), 1));
        const world = p.xyz.div(p.w);
        return inkWave(dot(world, vec3(2.1, 1.7, 2.9))).mul(0.65)
          .add(inkWave(dot(world, vec3(-4.7, 3.1, 1.9)).add(0.37)).mul(0.35));
      };

      const color = vec3(0).toVar();
      const painted = u.uHobunjiPaintMode.greaterThanEqual(0.5);
      If(painted, () => { color.assign(paintFinish(THREE, u, texUv)); }).Else(() => { color.assign(u.tColor.node.sample(texUv).rgb); });
      If(u.uDepthOutlinesOn.greaterThan(0.5), () => {
        const centerMask = depthAt(u.tShellMaskDepth, texUv);
        If(centerMask.lessThan(1), () => {
          const centerRaw = depthAt(u.tSceneDepth, texUv).toVar();
          const centerDepth = linearDepth(centerRaw).toVar();
          If(visibleCurve(centerMask, centerRaw, centerDepth).greaterThanEqual(0.5), () => {
            const stroke = u.uTexel.mul(12).toVar();
            If(u.uDepthOutlineDistanceTaper.greaterThan(0.5), () => {
              stroke.mulAssign(float(1).sub(smoothstep(5, 30, centerDepth).mul(0.65)));
            });
            If(u.uDepthOutlineWobble.greaterThan(0.5), () => {
              const amplitude = float(1).sub(smoothstep(8, 30, centerDepth)).mul(0.32);
              If(amplitude.greaterThan(0), () => { stroke.mulAssign(amplitude.mul(worldInkVariation(centerRaw)).add(1)); });
            });
            const low = rawGapThreshold(centerDepth, max(0.105, centerDepth.mul(0.009)));
            const high = rawGapThreshold(centerDepth, max(0.225, centerDepth.mul(0.018)));
            const margin = min(vUv, vec2(1).sub(vUv));
            const horizontal = curveAxisEdges(curveSample(texUv.sub(vec2(stroke.x, 0))), curveSample(texUv.add(vec2(stroke.x, 0))),
              centerRaw, low, high, margin.x.greaterThanEqual(stroke.x.add(u.uTexel.x.mul(0.5))));
            const vertical = curveAxisEdges(curveSample(texUv.sub(vec2(0, stroke.y))), curveSample(texUv.add(vec2(0, stroke.y))),
              centerRaw, low, high, margin.y.greaterThanEqual(stroke.y.add(u.uTexel.y.mul(0.5))));
            const edge = max(max(horizontal.x, horizontal.y), max(vertical.x, vertical.y))
              .mul(float(1).sub(max(min(horizontal.x, horizontal.y), min(vertical.x, vertical.y)).mul(0.45)));
            const fog = float(0).toVar();
            If(u.uDepthFogMode.greaterThan(1.5), () => {
              fog.assign(float(1).sub(exp(u.uDepthFogDensity.mul(u.uDepthFogDensity).mul(centerDepth).mul(centerDepth).negate())));
            }).ElseIf(u.uDepthFogMode.greaterThan(0.5), () => {
              fog.assign(smoothstep(u.uDepthFogNear, u.uDepthFogFar, centerDepth));
            });
            color.assign(mix(color, u.uDepthFogColor.mul(fog), edge));
          });
        });
      });

      If(u.uSeamOutlinesOn.greaterThan(0.5), () => {
        const id0 = u.tEdgeId.node.sample(texUv);
        If(id0.a.greaterThan(0.5), () => {
          const seamTo = offset => {
            const other = u.tEdgeId.node.sample(texUv.add(offset));
            return select(other.a.greaterThan(0.5).and(distance(id0.rgb, other.rgb).greaterThan(u.uSeamColorDistThresh)), float(1), float(0));
          };
          const idEdge = max(max(seamTo(vec2(u.uTexel.x.negate(), 0)), seamTo(vec2(u.uTexel.x, 0))),
            max(seamTo(vec2(0, u.uTexel.y)), seamTo(vec2(0, u.uTexel.y.negate()))));
          const idDepth = linearDepth(depthAt(u.tEdgeIdDepth, texUv));
          const sceneDepth = linearDepth(depthAt(u.tSceneDepth, texUv));
          const edge = idEdge.mul(step(idDepth, sceneDepth.add(u.uSeamOcclusionTolerance))).mul(u.uSeamOutlinesOn).toVar();
          // hobunjiPainterlyCompositeEdge: painted frames stain the seam instead of inking it black.
          color.assign(select(painted, mix(color, color.mul(0.24), edge.mul(0.58)), mix(color, vec3(0), edge)));
        });
      });
      If(u.uFeyBlurStrength.greaterThan(0.001), () => {
        const raw=depthAt(u.tSceneDepth,texUv);
        const p=u.uOutlineClipToWorld.mul(vec4(vUv.mul(2).sub(1),zeroToOneDepth?raw:raw.mul(2).sub(1),1));
        const blur=smoothstep(u.uFeyBlurRadii.x,u.uFeyBlurRadii.y,distance(p.xz.div(p.w),u.uFeyFocus)).mul(u.uFeyBlurStrength).toVar();
        If(blur.greaterThan(0.001),()=>{
          const stride=u.uTexel.mul(blur.mul(18));
          const sum=color.mul(2).toVar();
          for(const [x,y] of [[1,0],[-1,0],[0,1],[0,-1],[.7071068,.7071068],[-.7071068,-.7071068],[.7071068,-.7071068],[-.7071068,.7071068]]){
            sum.addAssign(u.tColor.node.sample(texUv.add(stride.mul(vec2(x,y)))).rgb);
          }
          color.assign(mix(color,sum.mul(.1),blur));
        });
      });
      return vec4(color, 1);
    })();
    return material;
  }

  // Plain fullscreen copy of `uniforms.tSource` (screen ink before atmosphere,
  // js/world-render-pipeline.js), on whichever material system the renderer runs.
  function createCopy(THREE) {
    if (!usesNodeMaterials(THREE)) {
      return new THREE.ShaderMaterial({
        uniforms: { tSource: { value: null } },
        vertexShader: 'varying vec2 vUv; void main(){vUv=uv; gl_Position=vec4(position.xy,0.0,1.0);}',
        fragmentShader: 'uniform sampler2D tSource; varying vec2 vUv; void main(){gl_FragColor=texture2D(tSource,vUv);}',
        depthTest: false, depthWrite: false, toneMapped: false,
      });
    }
    const { texture, uv, positionGeometry, vec2, vec4 } = THREE.TSL;
    const material = new THREE.NodeMaterial();
    material.name = 'hobunji_screen_copy';
    material.depthTest = false;
    material.depthWrite = false;
    material.toneMapped = false;
    const source = texture(new THREE.RenderTarget(1, 1).texture); // Render-target placeholder: see createNode().
    material.uniforms = { tSource: { get value() { return source.value; }, set value(v) { if (v) source.value = v; } } };
    material.vertexNode = vec4(positionGeometry.xy, 0, 1);
    material.fragmentNode = source.sample(vec2(uv().x, uv().y.oneMinus())); // Texture-space V: see createNode().
    return material;
  }

  // painterly-postprocess.js's hobunjiFinishReferenceStack: sharpen, edge
  // darken and saturation revive over the tone pass. Offsets are in texture
  // space (V flipped); every tap pattern here is symmetric, so the math holds.
  function paintFinish(THREE, u, coord) {
    const { vec2, vec3, dot, max, min, clamp, length, select, float } = THREE.TSL;
    const t = u.uHobunjiPaintTexel;
    const h = max(t.mul(0.5), vec2(0.000001));
    const read = offset => u.tHobunjiPaint.node.sample(clamp(coord.add(offset), h, vec2(1).sub(h))).rgb.toVar();
    const luma = c => dot(c, vec3(0.2126, 0.7152, 0.0722));
    const c = read(vec2(0));
    const tl = read(vec2(t.x.negate(), t.y)), tc = read(vec2(0, t.y)), tr = read(vec2(t.x, t.y));
    const ml = read(vec2(t.x.negate(), 0)), mr = read(vec2(t.x, 0));
    const bl = read(vec2(t.x.negate(), t.y.negate())), bc = read(vec2(0, t.y.negate())), br = read(vec2(t.x, t.y.negate()));
    const [lTL, lTC, lTR, lML, lC, lMR, lBL, lBC, lBR] = [tl, tc, tr, ml, c, mr, bl, bc, br].map(v => luma(v).toVar());
    const gx = lTR.sub(lTL).sub(lML.mul(2)).add(lMR.mul(2)).sub(lBL).add(lBR);
    const gy = lBL.add(lBC.mul(2)).add(lBR).sub(lTL).sub(lTC.mul(2)).sub(lTR);
    const edge = min(1, length(vec2(gx, gy)).div(1.647058824));
    const edgeMul = float(1).sub(edge.mul(0.76));
    const blur3 = tl.add(tc).add(tr).add(ml).add(c).add(mr).add(bl).add(bc).add(br).div(9).toVar();
    const detail = lC.sub(luma(blur3));
    const color = c.mul(edgeMul).add(vec3(detail)).add(c.sub(blur3)).toVar();
    const maxc = max(color.r, max(color.g, color.b)), minc = min(color.r, min(color.g, color.b));
    const sat = select(maxc.lessThanEqual(0.000001), float(0), maxc.sub(minc).div(maxc));
    const grey = vec3(dot(color, vec3(0.299, 0.587, 0.114))).toVar();
    const revive = float(1).sub(sat).mul(0.8 * 0.9);
    return clamp(grey.add(color.sub(grey).mul(revive.add(1))), 0, 1);
  }

  function usesNodeMaterials(THREE) {
    return !!(THREE.TSL && window.HobunjiRenderer?.nodeMaterials);
  }

  function create(THREE) {
    if (usesNodeMaterials(THREE)) return createNode(THREE);
    return createGlsl(THREE);
  }

  window.OutlineCompositeMaterial = { create, createGlsl, createNode, createCopy, usesNodeMaterials };
})();
