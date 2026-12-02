import type { MeshPhysicalNodeMaterial } from 'three/webgpu';

/**
 * P252 — live terrain-specular scale (panel knob 地形反光). Multiplies every
 * registered landscape material's authored specularIntensity; 1 = authored.
 * Default 0.5 — the dielectric F0 sheen off snow/rock slopes still metered up
 * as glare even after the night-light fix. Registered: the CDLOD terrain tiles
 * (0.35), the far shell (0.35), and the canopy far-forest shell (0.2).
 */
export const terrainSpec = {
  scale: 0.5,
  mats: [] as { mat: MeshPhysicalNodeMaterial; base: number }[],
  apply(): void {
    for (const m of this.mats) m.mat.specularIntensity = m.base * this.scale;
  },
};
