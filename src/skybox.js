import * as THREE from 'three';
import { createSunTexture, createCloudNoiseTexture } from './textures.js';

/**
 * Sky: a big gradient dome + a warm sun glow + three sun-lit cloud decks.
 *
 * We've moved the time of day EARLIER — from deep golden-hour dusk to a bright
 * late-afternoon. The dome is a shader sphere (cheap, crease-free) grading from
 * a clear blue zenith down through a soft haze to a warm horizon, with a sun
 * glow baked toward SUN_POSITION. Three procedural cloud decks (cirrus,
 * altocumulus, scud) are generated from a single RGBA noise texture, lit from
 * the sun via Beer's law, domain-warped so they read as cloud rather than
 * noise, and drift/morph slowly with the wind. (Task 25.)
 */

// Shared sun placement — the directional light in main.js points from here too,
// so the sky glow and the cast shadows agree. Sunset: the sun hangs low over
// the horizon, off to the right of the city as seen from the start ridge.
export const SUN_POSITION = new THREE.Vector3(430, 130, -880);

// Single source of truth for the dome's azimuth-varying horizon/mid colours
// and its zenith. Shared with scene.fog (main.js) and getSkyEnvMap
// (skyenv.js — the one shared reflection map for the car, river, and city
// glass, task 28) so nothing can drift out of sync — no literal sky colour
// should appear anywhere else in the codebase.
export const HORIZON_WARM = new THREE.Color(0xff9440); // toward the sun: burning
export const HORIZON_COOL = new THREE.Color(0x6f7a92); // away: cool desaturated grey-blue
export const MID_WARM     = new THREE.Color(0x8a6a68); // warm grey-mauve
export const MID_COOL     = new THREE.Color(0x4c5470);
export const TOP_COLOR    = new THREE.Color(0x1e2436); // dark zenith

// The colour distant geometry should fade into — used for scene.fog so the far
// terrain and the sky behind it agree at the skyline. Derived from the same
// horizon colours the dome uses, weighted toward the warm side because the
// default viewing direction (north, toward the city) is within ~26° of the
// sun's azimuth.
export const HORIZON_FOG_COLOR = HORIZON_COOL.clone().lerp(HORIZON_WARM, 0.72);

// Sun azimuth, normalised, computed from SUN_POSITION so it tracks the sun if
// it ever moves rather than being hardcoded.
export const SUN_DIR_XZ = new THREE.Vector2(SUN_POSITION.x, SUN_POSITION.z).normalize();

/**
 * Cloud decks, far/high first so they composite in the right order.
 *
 * `soften` is the constant added to dir.y in the plane projection: LARGER means
 * less compression toward the horizon, which reads as a LOWER, nearer deck.
 * `scale` sets the apparent cell size (larger = finer detail = feels higher).
 * `stretch` squashes one axis to create wind-aligned cloud streets.
 * `channel` selects which of task 23's four noise fields drives the density:
 *   0 = R fBm (soft), 1 = G billow (puffy), 2 = B ridged (streaky).
 *
 * `warp` values are HALF the spec's originals (per task 25's risk note: start
 * low and raise until it looks like cloud, then stop — the mid deck's warp in
 * particular turns to smeared marble well before the spec's face-value number).
 *
 * `altitude` (H, metres) makes the plane projection a proper ray/slab
 * intersection rather than a camera-invariant direction-only projection:
 * hit.xz = cam.xz + dir.xz * H / dir.y, which divided through by H gives
 * `cam.xz / H + dir.xz / (dir.y + soften)` — the existing direction term plus
 * a camera-position term. Without it (the pre-fix state) the dome is
 * recentred on the camera every frame and vDir comes from local vertex
 * position, so the whole sky — clouds included — is mathematically
 * invariant to camera translation: driving forward never shifted a single
 * cloud relative to another. Lower H = nearer deck = larger apparent shift
 * per metre driven; the values below keep that shift subtle (a few hundredths
 * of a texture unit per 1000m for the mid/high decks, ~0.13 for scud) rather
 * than racing the decks across the sky.
 */

/**
 * Global multiplier on ALL cloud motion — both each deck's `drift` along the
 * wind and the rate its warp field evolves (the morph). Scaling the two
 * together keeps their ratio, so shapes still morph as they travel rather than
 * sliding rigidly; scaling only the drift would give clouds that sit still but
 * boil.
 *
 * Cloud movement that is plainly visible over a ten-second look reads as
 * time-lapse rather than weather, so this is deliberately far slower than
 * feels right while tuning.
 *
 * NOTE: src/cloudshadow.js's SHADOW_DRIFT is derived from the mid deck's rate
 * (drift 1.6 * 0.004 * MOTION_SCALE). If you change this, change that in step
 * or the ground shadows will slide relative to the clouds casting them.
 */
const MOTION_SCALE = 0.1;

const DECKS = [
  { // High cirrus — thin, bright, streaky filaments high overhead.
    name: 'cirrus',
    soften: 0.06, scale: 0.020, stretch: 3.4, channel: 2, altitude: 6000,
    // B (ridged) measured mean~0.47 sd~0.165 -> 0.54 was already only +0.4 sigma
    // (~28-30% coverage), close to the spec's target. Left essentially alone.
    threshold: 0.55, softness: 0.26, opacity: 0.55,
    drift: 0.9, warp: 0.45,
    litColor:    [0.98, 0.86, 0.74],
    shadowColor: [0.52, 0.46, 0.50],
    absorb: 1.4,
  },
  { // Mid altocumulus — THE HERO LAYER. The mackerel band the reference leads with.
    name: 'altocumulus',
    soften: 0.14, scale: 0.055, stretch: 2.1, channel: 1, altitude: 2500,
    // G (billow) measured mean~0.36 sd~0.136 -> the old 0.50 sat a full sigma
    // ABOVE the channel's own mean (~14% coverage). Dropped to ~0.39, roughly
    // +0.2 sigma, for the ~40-45% coverage this hero deck needs to dominate
    // the frame. Combined with the zero-mean erosion fix below (which no
    // longer silently subtracts ~0.07 density from every pixel).
    threshold: 0.39, softness: 0.19, opacity: 0.94,
    drift: 1.6, warp: 0.75,
    litColor:    [0.92, 0.72, 0.58],
    // Task 24 dropped Reinhard tone compression, so the sky is brighter overall;
    // the belly colour needed to darken to compensate and give real tonal range
    // against the hot horizon (was 0.13/0.11/0.16 — a mid-tone wash, not a shadow).
    shadowColor: [0.045, 0.038, 0.06],
    // Raised from 3.4 so the sunward/anti-sunward contrast is strong enough to
    // read as genuine light-and-shadow rather than a uniform warm tint.
    absorb: 4.4,
    // Dedicated high-frequency erosion fetch at q*3.7 for this deck only (the
    // densest, most visible one) — see deckGLSL(). Own offset so it doesn't
    // correlate with the warp fetch's (0.11, 0.63) or the other decks' patterns.
    dedicatedErosion: true,
    erosionOffset: [0.37, 0.91],
  },
  { // Low scud — dark, sparse, fast, close. Adds foreground weight.
    name: 'scud',
    soften: 0.30, scale: 0.115, stretch: 1.4, channel: 0, altitude: 900,
    // R (fBm) measured mean~0.48 sd~0.129 -> old 0.62 was +1.07 sigma (~14%).
    // Dropped to 0.60 (still ~+0.9 sigma) for the ~18% sparse/dark/foreground
    // coverage the spec asks for.
    threshold: 0.60, softness: 0.14, opacity: 0.80,
    drift: 3.1, warp: 0.55,
    litColor:    [0.62, 0.46, 0.44],
    // Darkened alongside the mid deck for the same de-Reinhard reason, so the
    // foreground scud reads as genuinely dark rather than dark-grey.
    shadowColor: [0.035, 0.03, 0.045],
    absorb: 4.6,
  },
];

/**
 * Generate one deck's GLSL block. Each deck's constants are baked in as
 * literals (rather than uniform-array lookups) so the compiler can fold them.
 *
 * Edge erosion is zero-mean: (channel - 0.5), not (1.0 - channel). The old
 * form subtracted (1 - w.a), and w.a has mean ~0.5, so it shifted density down
 * by ~0.07 EVERYWHERE — raising every deck's effective threshold uniformly
 * rather than nibbling edges. Zero-mean erosion instead adds density in some
 * spots and removes it in others, net near-zero, which is what edge erosion
 * is supposed to do.
 *
 * Cirrus and scud reuse the warp sample's alpha channel (w.a) — cheap, and
 * each deck already fetches w at a different (pd, scale, drift) position so
 * they don't correlate on an identical pattern. The altocumulus (hero) deck
 * gets its OWN dedicated fetch at q*3.7 (matching the spec's original
 * intent: erosion should be HIGHER frequency than the density lookup, and
 * w.a comes from the warp fetch at pd*0.31, which is lower frequency than q).
 * That extra sample costs ~+0.07ms measured (a full dedicated fetch on all
 * three decks measured 4.8ms p50 vs a 4.5ms baseline; hero-only is the chosen
 * middle ground) for crisper edges on the deck that's densest and most
 * visible.
 */
function deckGLSL(d, i) {
  const erosionSample = d.dedicatedErosion
    ? `texture2D(cloudTex, q * 3.7 + vec2(${d.erosionOffset[0].toFixed(3)}, ${d.erosionOffset[1].toFixed(3)})).a`
    : `w.a`;
  return /* glsl */`
      // ── Deck ${i}: ${d.name} ──────────────────────────────────────────────
      {
        // Ray/slab intersection: hit.xz = cam.xz + dir.xz * H / dir.y, divided
        // through by H. The dir-only term is the same horizon-softened
        // projection as before; uCamXZ / altitude is what makes the deck sit
        // at a genuine finite altitude rather than riding along with the
        // camera forever, so nearer (lower-altitude) decks shift more per
        // metre driven than farther ones — real parallax between the decks.
        vec2 p = uCamXZ / ${d.altitude.toFixed(1)} + dir.xz / (dir.y + ${d.soften.toFixed(3)});
        // Anisotropic stretch → wind-aligned cloud streets. Scale the component
        // along the wind axis down (streaks run WITH the wind).
        vec2 along  = uWind;
        vec2 across = vec2(-uWind.y, uWind.x);
        p = along * dot(p, along) / ${d.stretch.toFixed(3)} + across * dot(p, across);
        p *= ${d.scale.toFixed(4)};
        // Drift: the deck slides with the wind, and its warp field evolves at a
        // different rate so shapes MORPH rather than translating rigidly.
        vec2 pd = p + uWind * uTime * ${(d.drift * 0.004 * MOTION_SCALE).toFixed(7)};

        // Domain warp — one sample, two channels used as a 2D offset vector.
        // This is what turns noise into cloud shapes.
        vec4 w = texture2D(cloudTex, pd * 0.31 + uTime * ${(0.0012 * MOTION_SCALE).toFixed(7)} + vec2(0.11, 0.63));
        vec2 warp = (vec2(w.b, w.a) - 0.5) * ${d.warp.toFixed(3)} * detailFade * zenithFade;
        vec2 q = pd + warp;

        // Density at this pixel, and one step UP-SUN for the shadow term.
        float dHere = texture2D(cloudTex, q).${'rgb'.charAt(d.channel)};
        float dSun  = texture2D(cloudTex, q + sunStep).${'rgb'.charAt(d.channel)};

        // Erode the edges: zero-mean so it nibbles density away at edges
        // rather than shifting the whole distribution down (see deckGLSL()
        // doc comment). ${d.dedicatedErosion
          ? 'Dedicated high-frequency fetch at q*3.7 for this (hero) deck.'
          : 'Reuses the warp sample\'s alpha channel (w.a).'}
        dHere -= (${erosionSample} - 0.5) * 0.14 * detailFade;

        float thresh = ${d.threshold.toFixed(3)};
        float soft   = ${d.softness.toFixed(3)};
        float cover  = smoothstep(thresh, thresh + soft, dHere);
        float body   = smoothstep(thresh, thresh + soft * 1.9, dHere);

        // Beer's law through the up-sun density: how much sunlight reaches here.
        float lit = exp(-${d.absorb.toFixed(2)} * max(dSun - thresh, 0.0) * 6.0);
        vec3 cCol = mix(vec3(${d.shadowColor.map((v) => v.toFixed(3)).join(', ')}),
                        vec3(${d.litColor.map((v) => v.toFixed(3)).join(', ')}), lit);

        // Silver lining: thin cloud near the sun transmits and glows. Strongest
        // where the cloud is thin (low body) and we are looking toward the sun.
        cCol += sunColor * pow(sunDot, 4.0) * lit * (1.0 - body) * 1.5;

        // Dissolve the deck right at the horizon so it never cuts a hard line, and
        // fade it in as we look up out of the ground haze.
        cover *= smoothstep(0.010, 0.075, dir.y);
        col = mix(col, cCol, cover * ${d.opacity.toFixed(3)});
        totalCover = max(totalCover, cover * ${d.opacity.toFixed(3)});
      }
  `;
}

function skyDome(cloudTex) {
  // sunStepDir: constant in-plane direction toward the sun. For a flat slab
  // lit by a distant sun the shadow direction is the same everywhere, so this
  // is just SUN_DIR_XZ again (NOT "toward the sun's projected position" —
  // that would vary per-pixel and cost more for no benefit).
  const sunStepDir = SUN_DIR_XZ.clone();
  const uWind = new THREE.Vector2(0.90, 0.44).normalize();

  const uniforms = {
    topColor:    { value: TOP_COLOR.clone() },
    horizonWarm: { value: HORIZON_WARM.clone() },
    horizonCool: { value: HORIZON_COOL.clone() },
    midWarm:     { value: MID_WARM.clone() },
    midCool:     { value: MID_COOL.clone() },
    sunDir:      { value: SUN_POSITION.clone().normalize() },
    sunDirXZ:    { value: SUN_DIR_XZ.clone() },
    sunColor:    { value: new THREE.Color(0xffc890) },
    cloudTex:    { value: cloudTex },
    sunStepDir:  { value: sunStepDir },
    uWind:       { value: uWind },
    uTime:       { value: 0 },
    // Camera XZ, used by each deck's ray/slab projection (see DECKS' altitude
    // doc comment) so the sky is no longer camera-translation-invariant.
    uCamXZ:      { value: new THREE.Vector2(0, 0) },
    // A/B toggle for the zenith domain-warp damping (see the zenithFade
    // comment below): 1 = damped, 0 = the original undamped swirl. Left as a
    // uniform rather than baked in so both looks could be screenshotted
    // without a shader recompile; not exposed anywhere in the UI.
    uZenithDamp: { value: 1 },
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    vertexShader: /* glsl */`
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */`
      varying vec3 vDir;
      uniform vec3 topColor;
      uniform vec3 horizonWarm;
      uniform vec3 horizonCool;
      uniform vec3 midWarm;
      uniform vec3 midCool;
      uniform vec3 sunDir;
      uniform vec2 sunDirXZ;
      uniform vec3 sunColor;
      uniform vec2 sunStepDir;
      uniform vec2 uWind;
      uniform float uTime;
      uniform vec2 uCamXZ;
      uniform float uZenithDamp;
      uniform sampler2D cloudTex;

      // Soft-knee highlight compression.
      //
      // This shader writes straight to gl_FragColor and never includes
      // <tonemapping_fragment>, so anything above 1.0 here goes into the bloom
      // pass unchecked and blooms the whole sky. But Reinhard (col/(col+1))
      // compresses from zero and halves the bright horizon, which is exactly the
      // contrast this image depends on.
      //
      // Instead: identity below KNEE, asymptotic to 1.0 above it. The base sky
      // keeps its full range; only genuinely hot values get rolled off. The sun
      // core is added AFTER this, deliberately above 1.0, so bloom lands on the
      // sun and nowhere else.
      const float KNEE = 0.78;
      vec3 softClip(vec3 c) {
        vec3 over = max(c - KNEE, 0.0);
        return min(c, vec3(KNEE)) + (1.0 - KNEE) * (1.0 - exp(-over / (1.0 - KNEE)));
      }

      void main() {
        vec3 dir = normalize(vDir);
        float h = clamp(dir.y, 0.0, 1.0);

        // Azimuth: 1 looking straight at the sun, 0 looking directly away.
        // Real sunsets are strongly asymmetric — burning on the sun's side, cool
        // grey-blue opposite. Without this the sky is identical in every
        // horizontal direction, which is one of the clearest tells of a fake sky.
        // The + vec2(1e-5) guards normalize() when looking straight up/down,
        // where dir.xz is (0,0) and would otherwise produce a NaN.
        vec2 hdir = normalize(dir.xz + vec2(1e-5));
        float az = dot(hdir, sunDirXZ) * 0.5 + 0.5;
        // Bias toward the warm side — atmospheric scattering spreads the sun's
        // colour much wider than a linear falloff suggests.
        float warmth = pow(az, 0.65);

        vec3 horizonColor = mix(horizonCool, horizonWarm, warmth);
        vec3 midColor     = mix(midCool,     midWarm,     warmth);

        // The warm band reaches higher on the sun's side. The sun sits at only
        // 7.6° elevation, so the light travels through a huge air mass and the
        // glow spreads far up the sky — much further than a fixed low cutoff.
        float bandTop = mix(0.22, 0.52, warmth);
        // Two-stage vertical gradient: horizon -> mid -> top. Starting the first
        // stage slightly below the horizon (-0.02) means the lowest visible sky
        // is already fully at horizonColor rather than still transitioning.
        vec3 col = mix(horizonColor, midColor, smoothstep(-0.02, bandTop, h));
        col = mix(col, topColor, smoothstep(bandTop, 0.95, h));

        float sunDot = max(dot(dir, normalize(sunDir)), 0.0);

        // Fade high-frequency contributions out as we approach the horizon. The
        // plane projection magnifies dir.xz by up to ~1/0.06 there, so detail and
        // warp would alias badly even with mipmaps (the projection is strongly
        // anisotropic, which defeats isotropic mip selection).
        float detailFade = smoothstep(0.020, 0.220, dir.y);

        // Damp the domain warp out toward the zenith. As dir.y -> 1 the plane
        // projection dir.xz / (dir.y + soften) collapses toward the origin,
        // so a roughly-constant-magnitude warp vector becomes a large
        // rotation in that shrunk neighbourhood — the warp acts rotationally
        // there and produces visible pinwheel/spiral arcs (see task 25
        // follow-up notes). uZenithDamp is a 0/1 A/B toggle, left in the
        // shader (not exposed in any UI) so both looks stay screenshot-able
        // without a recompile.
        float zenithFade = mix(1.0, 1.0 - smoothstep(0.55, 0.92, dir.y), uZenithDamp);

        // In-plane step toward the sun, for the shadow lookup. The sun sits at only
        // 7.6 degrees elevation, so light travels almost horizontally through the
        // decks and the throw is long.
        vec2 sunStep = sunStepDir * 0.085;

        float totalCover = 0.0;
        if (dir.y > 0.008) {
          ${DECKS.map(deckGLSL).join('\n')}
        }

        // Warm halo around the sun, dimmed where cloud covers it.
        col += sunColor * pow(sunDot, 8.0) * 0.28 * (1.0 - totalCover * 0.65);
        // Lift the whole sky near the horizon on the sun's side.
        col += sunColor * pow(sunDot, 3.0) * 0.12 * (1.0 - h);

        // This shader writes straight to gl_FragColor and never runs through
        // the renderer's tonemapping (that only applies to materials whose
        // fragment shader includes <tonemapping_fragment>), so left alone the
        // halo/horizon terms above push huge swaths of raw color past 1.0 and
        // bloom picks up the whole sky. softClip leaves everything below KNEE
        // untouched (unlike Reinhard, which compressed from zero) and only
        // rolls off genuinely hot values, then the sun disc is added on top
        // so only that tight highlight can spike hot enough to bloom.
        col = softClip(col);
        // Sun core, added AFTER the clip so only this tight highlight exceeds 1.0
        // and bloom lands on the sun rather than the whole sky.
        col += sunColor * pow(sunDot, 260.0) * 1.2 * (1.0 - totalCover);

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  const geo = new THREE.SphereGeometry(2400, 32, 20);
  const mesh = new THREE.Mesh(geo, material);
  mesh.frustumCulled = false;
  mesh.userData.domeMaterial = material;

  // Dev-only console hook for A/B-ing the zenith warp damping without a
  // reload: `zenithDamp(0)` / `zenithDamp(1)`. Mirrors the window.tp/perf
  // pattern elsewhere in this codebase (gated on import.meta.env.DEV, never
  // ships). Not wired to any UI.
  if (import.meta.env.DEV) {
    window.zenithDamp = (v = 1) => {
      material.uniforms.uZenithDamp.value = v;
      console.log(`[sky] zenith warp damping ${v ? 'ON' : 'OFF'}`);
    };
  }

  return mesh;
}

/**
 * Build the whole sky (dome + sun flare + cloud decks) and add it to the scene.
 * @returns {{ cloudTex: THREE.Texture, update(dt: number, camera: THREE.Camera): void }}
 */
export function createSky(scene) {
  // Built once here (not inside skyDome()) because task 26's cloud-shadow term
  // on the terrain needs the SAME texture instance the sky reads, not a second
  // independently-seeded copy.
  const cloudTex = createCloudNoiseTexture();

  const dome = skyDome(cloudTex);
  scene.add(dome);
  const domeMat = dome.userData.domeMaterial;

  // Sun flare sprite sitting in the sky toward SUN_POSITION.
  const sunTex = createSunTexture();
  const sunSprite = new THREE.Sprite(new THREE.SpriteMaterial({
    map: sunTex,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    transparent: true,
    opacity: 0.95,
    fog: false,
  }));
  sunSprite.scale.set(320, 320, 1);
  sunSprite.position.copy(SUN_POSITION.clone().normalize().multiplyScalar(2000));
  // Layer 1: excluded from GTAOPass's own depth/normal prepass (see main.js). That
  // pass ignores material alpha entirely, so a billboard sprite this size reads as
  // a giant solid quad and darkens everything behind it.
  sunSprite.layers.set(1);
  scene.add(sunSprite);

  let elapsed = 0;

  return {
    cloudTex,
    update(dt, camera) {
      elapsed += dt;
      domeMat.uniforms.uTime.value = elapsed;
      // Keep the dome + sun centred on the camera so they never clip.
      if (camera) {
        dome.position.copy(camera.position);
        sunSprite.position.copy(camera.position).add(
          SUN_POSITION.clone().normalize().multiplyScalar(2000),
        );
        // Feed the camera's world XZ into each deck's ray/slab projection
        // (see DECKS' altitude doc comment) so the clouds sit at a genuine
        // finite altitude instead of riding along with the camera forever.
        // NOTE: this means the clouds no longer follow the car around — that
        // is the correct, intended behaviour now that they have a real
        // altitude rather than being projected purely from view direction.
        domeMat.uniforms.uCamXZ.value.set(camera.position.x, camera.position.z);
      }
    },
  };
}

// Back-compat shims (main.js now uses createSky instead).
export function createSkybox(scene) { return createSky(scene); }
export function createSun() { /* folded into createSky */ }
