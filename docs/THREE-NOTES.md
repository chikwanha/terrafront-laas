# three.js 0.184.0 — verified API notes (append as discovered)

> RULE: before using an unfamiliar three/TSL API, verify it against `node_modules/three`
> (impl) and `node_modules/@types/three` (what tsc accepts). Record findings here.

## Package layout
- `three` ships **no TS types**; we use `@types/three@0.184.1`.
- Imports: `three/webgpu` (renderer + node materials + storage attrs + `TSL` namespace),
  `three/tsl` (flat TSL function re-exports), `three/addons/*` → `examples/jsm/*`.
- Core classes (Vector3 etc.): import from `three` — but note `three/webgpu` re-exports core too.
  **Convention: import core math/geometry from `three`, renderer/nodes from `three/webgpu`, TSL fns
  from `three/tsl`.** (three.webgpu.js includes core; bundler dedupes — fine with Vite.)

## Verified exports (0.184.0)
- `three/webgpu`: `WebGPURenderer`, `PostProcessing`, `PMREMGenerator`, `QuadMesh`,
  `NodeMaterial`, `MeshStandardNodeMaterial`, `MeshPhysicalNodeMaterial`, `SpriteNodeMaterial`,
  `StorageBufferAttribute`, `StorageInstancedBufferAttribute`, `IndirectStorageBufferAttribute`,
  `StorageTexture`, `Storage3DTexture`, `RenderTarget3D`, `TimestampQuery`.
- `three/tsl` (subset we checked): `Fn, If, Loop, Break, Continue, Return, Switch`,
  `uniform, uniformArray, storage, storageTexture, textureStore, texture3D, instancedArray,
  attributeArray, instanceIndex, vertexIndex, drawIndex, time, deltaTime, velocity, hash, range,
  atomicAdd, atomicStore, workgroupBarrier, wgslFn, mrt, pass, varying, positionLocal,
  positionWorld, normalWorld, uv, vec2/3/4, ivec/uvec*, reflector`, tone-mapping fns
  (`agxToneMapping`, `acesFilmicToneMapping`), shadow filters (`PCFShadowFilter`,
  `PCFSoftShadowFilter`, `VSMShadowFilter`, …).
- Addons (`three/addons/...`): `csm/CSMShadowNode.js` (WebGPU CSM), `tsl/display/`:
  `GTAONode, TRAANode, BloomNode, DepthOfFieldNode, SSGINode, SSRNode, SSAAPassNode, FXAANode,
  SMAANode, TAAUNode, DenoiseNode, GodraysNode, Lut3DNode, ChromaticAberrationNode…`

## Compute idioms (verified from types)
- Buffers: `const buf = instancedArray(count, 'vec4')` → `StorageBufferNode`;
  `buf.element(i)` read/write inside `Fn`; also `attributeArray` for non-instanced.
- Kernel: `const k = Fn(() => { ... })().compute(count, [64])` (NodeElements `.compute(count,
  workgroupSize?)`); run with `await renderer.computeAsync(k)` or sync queue `renderer.compute(k)`.
- **Indirect dispatch supported**: `computeAsync(node, IndirectStorageBufferAttribute)`.
- Storage textures: `new StorageTexture(w,h)`; write in kernel via
  `textureStore(tex, uvCoordIntNode, vec4Node)`; sample elsewhere via `texture(tex, uv)`.
  `Storage3DTexture(w,h,d)` exists for 3D (clouds/froxels/probes).
- `ComputeNode.onInit(({renderer}) => …)`, `.setName()` for GPU timestamp labels.

## Open questions (verify when reached)
- Reversed-Z / depth format default in WebGPURenderer 0.184 (for 4 km range) — check
  `renderer.depthBuffer`/camera near-far handling + logarithmicDepthBuffer option.
- `renderer.compute()` sync variant exists? (we saw `computeAsync`; check `compute`.)
- PMREMGenerator on WebGPU: `fromScene` availability/perf.
- CSMShadowNode usage pattern (examples/jsm/csm/CSMShadowNode.js) + custom shadow filter hook.
- TRAANode vs manual TAA; whether TRAA works with custom post chain & MRT.
- Readback: `renderer.getArrayBufferAsync(StorageBufferAttribute)` — confirm name.
- `hash(instanceIndex)` TSL — distribution quality; fine for jitter.

## Gotchas (append-only)
- `three/package.json` has no `./package.json` export — read version via fs, not require.
- **`shadow.normalBias` is in WORLD METRES** (r18x, `ShadowNode.js`:
  `shadowPositionWorld.add(normalWorld.mul(normalBias))`) — it is NOT texels. `shadow.bias`
  is normalized depth (× the cascade's `far-near`), so the same number means a different
  world offset per cascade. Both must be derived from each cascade's own texel size; a
  constant pair tuned on huge texels erases small-object shadows entirely (P247: 2.2 m
  normalBias deleted a soldier's shadow). See `src/render/ShadowBias.ts`.
- `CSMShadowNode` has `mode:'custom'` + `customSplitsCallback(cascades, near, far, breaks)`
  where breaks are normalized by `far = min(camera.far, maxFar)`; `updateFrustums()` is the
  only event that changes a cascade's extents, so it is the only hook needed to keep
  per-cascade bias in sync (wrap the instance method to cover the lazy fit in `_init`).

- @types/three Fn typing: `Fn(fn)` returns callable; calling with no args then `.compute()` —
  typed via `FnNode`/NodeElements; if tsc complains about `Fn(() => {...})()` use explicit
  zero-arg tuple generic or `Fn<[]>`.

## Phase 7 (perf) findings — three 0.184 WebGPU internals

- **Timestamp pools**: every render context / `renderer.compute()` CALL
  allocates a query pair keyed `r:<frameCalls>:<ctxId>:f<frame>` /
  `c:...`; `resolveTimestampsAsync` computes PER-UID durations into
  `backend.timestampQueryPool[type].timestamps` (a Map that three never
  clears — prune it or it grows forever) and only reports the sum. The
  2048-query pool resets its write index ONLY on resolve — resolve every
  frame or attribution dies after ~10 frames. Compute arrays get ONE uid
  for the whole array (the DataMap keys on the array instance).
- **Per-pass GPU timestamps on Apple are encoder wall spans** including
  waits on prior passes. Sums match wall only when serialized; individual
  values inflate for dependency-stalled passes (bloom bright/h0 showed
  4-6.6 ms each; ablating the whole chain moved wall fps ~0). Rank with
  them, verify with fps + ablation.
- **`@builtin(position)` is NOT invariant by default**: a depth-prepass
  (depthFunc EQUAL) needs `@invariant` or Metal fuses position math
  differently across pipelines (last-ulp depth mismatch = shaded pass
  drops out). three has no API; patch the WGSL builder prototype obtained
  from `backend.createNodeBuilder(...)` (the class is not exported and
  `three/src/...` imports load a SECOND module instance — patching that
  does nothing).
- **BundleGroup (static) is not production-ready here**: it records
  whatever pipelines exist at first render (async shader compiles ⇒
  objects silently missing forever), children encode in TRAVERSAL order
  (renderOrder ignored inside), and per-cascade shadow cameras lost the
  caster layer filtering (every cascade rendered the full veg = GPU 2×).
- **CSMShadowNode cascade caching**: `lwLight.shadow.autoUpdate=false` +
  scheduled `needsUpdate=true` works (ShadowNode.updateBefore contract),
  but the light pose must freeze WITH the map — CSM updateBefore refits
  texel-snapped centers per frame; override it (CsmCached.ts mirrors the
  loop; extents are rotation-invariant, set in updateFrustums only).
- **ShadowMap RTs all share texture.name 'ShadowMap'** and RenderTarget
  has NO id field — distinguish cascades by RT object identity (WeakMap).
- **VelocityNode is blind to shader displacement**: it projects raw
  `positionLocal` through model matrices (VelocityNode.js setup), so the
  velocity MRT is GARBAGE for anything positioned by a custom positionNode
  (CDLOD morph, instanced veg) — reads |v|~0.5-1 NDC with a static camera
  and world. Any consumer (TRAA) silently rejects history there. Either
  supply per-material velocity or feed analytic camera reprojection.
- **TRAANode samples its velocityNode exactly once** —
  `velocityNode.load(closestPositionTexel)` in the resolve — so a
  duck-typed `{ load: (texel) => vec4 }` is a legitimate seam for custom
  velocity (constructor arg only stored; the internal `_velocityNode`
  jitter handshake uses the global `velocity` node independently).
- **getViewPosition/getScreenPosition flip v internally** (uv is top-left
  origin, NDC y-up — PostProcessingUtils.js): a hand-rolled forward
  projection paired with getViewPosition MUST flip y back
  (`uv.y.oneMinus()`) or reprojection comes out vertically MIRRORED
  (symptom: zero-error stripe on the mirror axis, ?skyveldbg).
- **PassTextureNode.size() on an MRT attachment returned 0** at least for
  the velocity attachment (NaN uvs downstream) — use `screenSize` when the
  pass renders at drawing-buffer resolution.
- **TRAA + RenderPipeline jitter handshake**: setup wires
  onBeforeRenderPipeline→setViewOffset / onAfterRenderPipeline→
  clearViewOffset, so the scene camera is UNJITTERED between frames —
  uniforms copied outside the pipeline render never carry jitter.
- **Camera matrixWorld freshness**: mutating camera pose outside render
  leaves matrixWorld stale until the renderer's updateMatrixWorld; copies
  made in update callbacks must force `camera.updateMatrixWorld()` (also
  refreshes matrixWorldInverse) or read one-frame-old matrices.
- **GTAONode horizon math degenerates at distance/grazing** (stock 0.184
  carries both; fixed in our port, src/render/Gtao.ts): (1) once the
  world-space radius projects below one depth texel, samples land on the
  center's OWN texel, pass the |Δz| thickness test with quantization-
  dominated directions (normalize(≈0)) and drive cosHorizons → 1 = "fully
  occluded" → AO crushes to 0 on far grazing surfaces (flat fields near
  the horizon, grazing water). Reject same-texel samples. (2) f32:
  dot(viewDir, normalize(δ)) can read 1+ε → sqrt(1−cos²) = NaN; clamp the
  horizon cosines.
- **Joint-bilateral upsamplers must handle weight collapse explicitly**:
  with w = exp2(−k·|Δz|) taps, grazing slopes make EVERY tap reject (a
  half-res texel near the horizon spans tens of meters of view depth) and
  acc/ε fabricates 0 — rendered as a black horizon band after the AO
  multiply. Gate on wsum: full bilateral above a small support threshold
  (bit-exact on healthy pixels), plain tap-average fallback below it. A
  global additive weight floor is NOT equivalent — it perturbs the blend
  on every partially-weighted pixel (printed a ~1% wash on a hero trunk).
- **Background `texture()` fetches are fine in `scene.backgroundNode`** — the star
  panorama is a 4096×2048 `DataTexture` sampled with a fract-wrapped UV and it works
  on WebGPURenderer 0.184. Keep `generateMipmaps = false` + `LinearFilter` for
  DataTexture exactly like CanvasTexture: mipmapped canvas textures are the
  `Uniform "null"` crash. `colorSpace = SRGBColorSpace` decodes correctly.
- **A constant `vec3(5,0,0)` in `backgroundNode` is the fastest way to prove a term is
  in the graph.** Three rounds of tuning a "too dim" star field were wasted because the
  probe camera was aimed at the ground: the sky term was never in frame, and every
  `starGain` value (0 / 1 / 40) produced the identical frame. Rule out "not on screen"
  before tuning units.
- **Disc-plane coordinates: `dot(dir, ex)` is sin(offset), not the offset.** A moon disc
  spans ±0.0105 rad, so `dot(dir, ex) / cos(radius)` stays ≈1e−2 and every test built on it
  saturates (`inCircle` = 1 everywhere, `px > phaseCos·halfWidth` always true). The phase
  rendered as a full circle at EVERY phase and nobody noticed for months because a full
  circle is a plausible moon. Divide by `sin(radius)`; sanity check: `px² + py²` must be 1
  at the rim.
- **A halo brighter than the unlit face destroys the phase and reads as a second sun.**
  `exp(−ang / 0.055)` (3.15° e-fold, 0.22·SUN_E) covered the disc and ~6° of sky with clipped
  white; the moon became a white dot inside a searchlight. Tie the glare to the disc radius
  (1.5 R), peak it on the limb with `|sRaw − 1|` and `pow 6`, and keep it at a few percent of
  the disc radiance — the same lesson terrafront recorded as P202.
- **A texture on a TSL node can be hot-swapped at runtime**: build the node once on a 1×1
  `DataTexture` placeholder and later assign `node.value = loadedTexture` (TextureNode extends
  UniformNode, so `.value` IS the texture) — no graph rebuild, no WGSL recompile. Same
  pattern works on 0.184 as on 0.187. Gate visibility with a separate `uniform(0/1)` so a
  stalled fetch leaves the old look instead of a white placeholder.
- **Disc radiance above the tone-map clip destroys EVERYTHING painted on the disc.** A moon
  at 17.6 render units under a night exposure cap ≈ 1.8 renders as a flat 255 circle: the
  albedo map, limb darkening and terminator all survive the math and die in the clamp. Anchor
  the disc just UNDER clip (lit face peak ≈ 0.7) and scale the halo to a few percent of that —
  texture and phase then read for free.
- **Scene `environment` is not live-swappable to `null` in this WebGPU build**: materials
  whose graphs sample the IBL lose their binding and the device is LOST (page reloads to the
  start menu). A probe that sets `scene.environment = null` therefore photographs the boot
  screen from that step on — luminance numbers go UP while "removing a light" and every
  later ablation measures daylight. Ablate IBL via a build-time flag instead.
- **Server time packets defeat probe clocks**: the room rebroadcasts `t:'time'` every 0.5 s
  and `applyServerTime` RESETS `dayNight.speed`; nulling `window.__laas.onTimePacket` does
  not help (net calls `hooks.onTimePacket`, installed by TerrainScene, unconditionally).
  Freeze the clock in probes by patching WebSocket in `addInitScript` to drop `t==='time'`
  (see `tools/probe-night-mtn.mjs`), otherwise a multi-minute probe drifts ~10 game-hours
  and "measures night" in the morning.
- **Auto-exposure cancels light-source ablations**: the meter drives the frame back toward
  mid-gray (capped by the night exposure cap), so post-meter band luminance barely moves
  when a light is cut — attribution must read the LIGHT STATE (`sun.intensity`) and compare
  screenshots, not rely on global luminance deltas alone.
- **Whole-frame percentiles are the wrong instrument for GI A/B**: the probe field is a
  65 k-cell IIR that republishes one slice per frame (~1.4 s/lap) and auto-exposure
  re-meters whatever the GI change did, so shadow-pixel percentiles barely move even at
  `giScale = 0`. Verify the FIELD instead: `?view=probes` renders GI irradiance as the
  terrain's emissive, and the field goes black after ~3 laps at zero gain (the publish
  kernel's `shR × lightScale → texR` path is then proven correct).
- **Two far-shell toggles read as no-ops at eye level**: canopy shell and terrain far shell
  overlap the vegetation-impostor band / fogged horizon they replace, so toggling them
  from the ground changes only subtle pixels. A/B them from high ground (pixel diff:
  canopy 17 %, far ring 10 %). Not a broken `visible` flag.
- **Panel knobs must be judged by visible delta, not by state writes**: a knob can update
  its internal value and autosave perfectly while gating only a tiny sub-term (the
  `nightAmbient` bug). For every new knob, verify the driven quantity moves enough to see.
