import * as THREE from 'three';

/**
 * Cloud shadows.
 *
 * The sky's mid cloud deck (src/skybox.js, DECKS[1] 'altocumulus') is a flat
 * slab of noise. This module samples the SAME noise texture in world XZ and
 * darkens ground materials where the deck is thick, so the land sits in
 * patchy light and the sky reads as weather rather than a backdrop.
 *
 * The projection here is deliberately NOT derived from the dome's plane
 * projection. The dome samples in a perspective-projected space; deriving the
 * exact world-space equivalent is fragile and the payoff is nil, because the
 * sun sits at 7.6 degrees elevation — so a shadow lands roughly 6.8km from
 * the cloud that casts it and no viewer can correlate the two anyway. What
 * matters is that the shadows look like the same WEATHER: same noise field,
 * same channel, same drift direction, similar feature size. Tune SHADOW_SCALE
 * by eye against the sky.
 *
 * Constants below are tuned to match src/skybox.js's DECKS[1] (altocumulus,
 * the hero mid deck) as it stands AFTER task 25's tuning pass — NOT the
 * task 26 spec's original numbers, which predate that pass:
 *   - threshold tracks the deck's actual 0.39 (not the spec's stale 0.50):
 *     the billow (G) channel has measured mean ~0.356 / sd ~0.136, so 0.50
 *     sat a full sigma above the mean and produced almost no cloud.
 *   - drift matches the deck's 1.6 * 0.004 = 0.0064 plane-units/sec.
 *   - wind matches the sky's uWind exactly.
 *
 * Applied to: the terrain field plane, the town slab, the road ribbons
 * (+ pavement/shoulder), the car's body/glass/trim/wheels, and the farmland
 * hedgerow/wall boundary ribbons. NOT applied to buildings, water, near-field
 * grass, instanced foliage/posts/markers/bollards, or the sky dome — see
 * documentation/tasks/26-cloud-shadows-on-terrain.md Part D and this task's
 * final report for the reasoning per material.
 */

// Feature size in world units: 1 / SHADOW_SCALE is roughly the cell pitch.
// Tuned by eye from the start escarpment view (tp.cam('scarp-side')) for
// 4-8 distinct patches, checked across several reloads (the noise texture is
// freshly randomised per load — see textures.js's createCloudNoiseTexture —
// so a single draw is not enough to judge this by). 0.0016 (the spec's
// starting value) produced 10-15 small blobs that read as dirt rather than
// cloud shadow; 0.0008-0.0010 occasionally collapsed to 1-2 patches filling
// the whole frame on some draws. 0.0011 was the most consistent across
// reloads at 4-8 patches.
const SHADOW_SCALE = 0.0011;
// How dark a fully-shadowed patch gets. 0 = black, 1 = no shadow at all.
// Darkened from 0.6 now that the patches are large and soft enough to carry
// real drama without reading as grubby (Part F's tuning order: scale, then
// softness, then floor).
const SHADOW_FLOOR = 0.52;
// Density above this casts shadow; below it the sky is clear. Tracks the mid
// deck's actual threshold (0.39), not the task spec's stale 0.50 — see
// src/skybox.js's DECKS[1] comment.
const SHADOW_THRESHOLD = 0.39;
// Low sun (7.6 degrees) means long, soft-edged shadow boundaries — raised
// from 0.24 so the edges are visibly softer, not crisp cutouts.
const SHADOW_SOFTNESS = 0.32;
// Drift speed and direction — MUST match the sky's uWind and the mid deck's
// drift, or the shadows will slide the wrong way relative to the clouds that
// cast them. Derived as DECKS[1].drift * 0.004 * MOTION_SCALE
// = 1.6 * 0.004 * 0.1. If skybox.js's MOTION_SCALE changes, change this too.
const SHADOW_DRIFT = 0.00064;
// Anisotropic stretch along the wind axis, matching the sky's mid deck
// (skybox.js DECKS[1].stretch = 2.1) so the ground patches elongate along
// the same axis as the cloud streets overhead — "same weather", not just
// same noise. 1.0 = isotropic (no stretch).
//
// TRIED AND REJECTED: set to 2.1 and A/B'd against 1.0 at the escarpment
// view across two reloads (see the task 26 tuning report for screenshots).
// Verdict was inconsistent-to-negative: on one draw the 2.1 stretch merged
// several distinct patches into one large diffuse smear (the along-wind
// axis is close to the escarpment view's look direction, so the elongation
// compresses toward/away from the camera rather than reading as a shape);
// on another draw it was neutral. It never clearly improved patch legibility
// over isotropic, so it stays off by default. The plumbing is left in place
// (uCloudStretch is a uniform, not a compile-time constant) in case a
// different feature size or view angle makes it worth revisiting.
const SHADOW_STRETCH = 1.0;

const _wind = new THREE.Vector2(0.90, 0.44).normalize();

// One shared uniform object, so a single per-frame update drives every patched
// material. All patched shaders reference these exact objects.
export const cloudShadowUniforms = {
  uCloudTex:    { value: null },
  uCloudTime:   { value: 0 },
  uCloudWind:   { value: _wind },
  uCloudScale:  { value: SHADOW_SCALE },
  uCloudFloor:  { value: SHADOW_FLOOR },
  uCloudThresh: { value: SHADOW_THRESHOLD },
  uCloudSoft:   { value: SHADOW_SOFTNESS },
  uCloudDrift:  { value: SHADOW_DRIFT },
  uCloudStretch: { value: SHADOW_STRETCH },
};

/** Call once at init with the texture returned by createSky(). */
export function setCloudShadowTexture(tex) {
  cloudShadowUniforms.uCloudTex.value = tex;
}

/** Advance the drift. Call once per frame from main.js's loop. */
export function updateCloudShadows(dt) {
  cloudShadowUniforms.uCloudTime.value += dt;
}

// onBeforeCompile string-replaces shader chunks by NAME. If a chunk name does
// not exist in the shader being compiled, .replace() is a silent no-op: the
// shader still compiles, nothing throws, and the material simply never gets
// a cloud shadow — which is the single most likely way this task goes wrong
// and the hardest to notice. Guard every replacement so a future three.js
// version bump (or a material type without one of these chunks) fails loudly
// instead of silently.
function mustReplace(src, find, replaceWith, label) {
  if (!src.includes(find)) {
    throw new Error(`[cloudshadow] shader chunk "${find}" not found (${label}). ` +
      `three.js version may have changed — check the chunk name.`);
  }
  return src.replace(find, replaceWith);
}

/**
 * Patch a MeshStandardMaterial/MeshPhysicalMaterial (or Lambert/Phong) so its
 * output is multiplied by a cloud shadow term sampled in world XZ.
 *
 * Multiplying the FINAL colour dims ambient and fill light as well as the
 * sun, which is not strictly correct — but it is what a real cloud shadow
 * looks like (the cloud blocks skylight too), it is one line, and it avoids
 * patching the far more fragile lighting chunks.
 *
 * NOT valid for InstancedMesh materials: `modelMatrix * vec4(transformed, 1)`
 * does not include the per-instance transform, so every instance would get
 * an identical shadow value. Only apply to ordinary (non-instanced) meshes.
 */
export function applyCloudShadow(material) {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, cloudShadowUniforms);

    // --- vertex: carry world XZ through to the fragment stage ---
    shader.vertexShader = mustReplace(shader.vertexShader, '#include <common>', `
      #include <common>
      varying vec2 vCloudXZ;
    `, 'vertex #include <common>');
    shader.vertexShader = mustReplace(shader.vertexShader, '#include <begin_vertex>', `
      #include <begin_vertex>
      vCloudXZ = (modelMatrix * vec4(transformed, 1.0)).xz;
    `, 'vertex #include <begin_vertex>');

    // --- fragment: sample the deck and darken ---
    shader.fragmentShader = mustReplace(shader.fragmentShader, '#include <common>', `
      #include <common>
      varying vec2 vCloudXZ;
      uniform sampler2D uCloudTex;
      uniform float uCloudTime;
      uniform vec2  uCloudWind;
      uniform float uCloudScale;
      uniform float uCloudFloor;
      uniform float uCloudThresh;
      uniform float uCloudSoft;
      uniform float uCloudDrift;
      uniform float uCloudStretch;
    `, 'fragment #include <common>');
    shader.fragmentShader = mustReplace(shader.fragmentShader, '#include <dithering_fragment>', `
      #include <dithering_fragment>
      {
        // Stretch into the wind basis BEFORE scaling, mirroring skybox.js's
        // deckGLSL(): the along-wind component is compressed by uCloudStretch
        // so patches elongate along the same axis as the cloud streets
        // overhead (same wind, same "same weather" premise as everywhere
        // else in this module).
        vec2 windN = normalize(uCloudWind);
        vec2 acrossN = vec2(-windN.y, windN.x);
        vec2 stretched = windN * (dot(vCloudXZ, windN) / uCloudStretch) + acrossN * dot(vCloudXZ, acrossN);
        vec2 cp = stretched * uCloudScale + uCloudWind * uCloudTime * uCloudDrift;
        // Channel G = billow, matching the sky's mid deck (see task 23's layout).
        float cd = texture2D(uCloudTex, cp).g;
        float shade = smoothstep(uCloudThresh, uCloudThresh + uCloudSoft, cd);
        gl_FragColor.rgb *= mix(1.0, uCloudFloor, shade);
      }
    `, 'fragment #include <dithering_fragment>');
  };
  // Materials sharing a program must not collide in the cache once patched —
  // without this three.js may serve a cached UNPATCHED program to a material
  // with matching parameters, and the shadow appears on some meshes but not
  // others.
  material.customProgramCacheKey = () => 'cloudshadow';
}
