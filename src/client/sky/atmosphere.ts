/**
 * LAAS port shim.
 *
 * The original Terrafront SkySystem owned a full-screen RenderPipeline and
 * clashed with the LAAS PostStack. It is deliberately not ported here. The only
 * symbol player.ts still needs from that module is the aerial-fog strength that
 * couples the torch beam to the scene haze, so keep a standalone uniform and
 * let the LAAS sky set it if needed.
 */
import { uniform } from 'three/tsl';

export const torchAirDust = uniform(1);
