/**
 * Bullet holes (P142): small dark decals stamped where a round stopped on a
 * trunk or a rock. The SERVER decides the hit (shared `rayObstacles`), so this
 * renderer is purely presentational — it consumes the `impact` broadcast's
 * surface kind and normal and never simulates anything itself.
 *
 * A fixed ring buffer of instanced quads: hole 129 overwrites hole 1, so the
 * scene never accumulates more than `CAPACITY` decals and there is nothing to
 * clean up. Overlapping holes on the same trunk are fine — they just darken.
 */
import {
  CanvasTexture,
  DoubleSide,
  InstancedMesh,
  Matrix4,
  MeshStandardNodeMaterial,
  PlaneGeometry,
  Quaternion,
  Vector3,
} from 'three/webgpu';

const CAPACITY = 128;
const PLANE_NORMAL = new Vector3(0, 0, 1);
const ROLL_AXIS = new Vector3(0, 0, 1);

export class BulletHoles {
  mesh: InstancedMesh;
  private used = 0;
  private readonly m = new Matrix4();
  private readonly q = new Quaternion();
  private readonly qRoll = new Quaternion();
  private readonly pos = new Vector3();
  private readonly nrm = new Vector3();
  private readonly scl = new Vector3();

  constructor() {
    // Radial "chipped material" gradient, drawn once: a dark core, a ragged
    // mid ring, soft edge. Cheap and reads correctly on bark and stone alike.
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
    g.addColorStop(0, 'rgba(10,8,6,0.95)');
    g.addColorStop(0.4, 'rgba(24,19,14,0.8)');
    g.addColorStop(0.75, 'rgba(40,34,26,0.35)');
    g.addColorStop(1, 'rgba(40,34,26,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);

    // P150e: a LIT material (was MeshBasicNodeMaterial = unlit). An unlit
    // decal renders its texture colour regardless of the scene, so at night
    // the dark-brown hole sat BRIGHTER than the moon-lit bark — it read as
    // glowing dots. Through the standard PBR pipeline the same dark albedo
    // now tracks sun/moon/IBL/torch and receives shadows like the bark it
    // sits on: dark by day-shade, near-invisible at night, torch-lit up
    // close. Roughness 1 / metalness 0 = dry chipped material.
    const mat = new MeshStandardNodeMaterial({
      map: new CanvasTexture(c),
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
      roughness: 1,
      metalness: 0,
      // Lift the decal off the surface in the depth test so it never z-fights
      // the bark it sits on.
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });
    mat.toneMapped = true;

    this.mesh = new InstancedMesh(new PlaneGeometry(1, 1), mat, CAPACITY);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
    this.mesh.renderOrder = 5; // after opaque bark, before sky
  }

  /**
   * Stamp one hole. `(x,y,z)` is the impact point, `(nx,ny,nz)` the surface
   * normal from the authority (trunk: radial from the axis; rock: gradient of
   * the ellipsoid, i.e. perpendicular to the stone's own shell).
   */
  add(x: number, y: number, z: number, nx: number, ny: number, nz: number): void {
    const i = this.used % CAPACITY;
    this.used++;
    this.mesh.count = Math.min(this.used, CAPACITY);

    // Local +Z (the quad's face) onto the surface normal, plus a random roll so
    // two holes never look like clones.
    this.nrm.set(nx, ny, nz).normalize();
    this.q.setFromUnitVectors(PLANE_NORMAL, this.nrm);
    this.qRoll.setFromAxisAngle(ROLL_AXIS, Math.random() * Math.PI * 2);
    this.q.multiply(this.qRoll);

    // Sit a hair off the surface along the normal — combined with the polygon
    // offset this keeps the decal visible at grazing angles.
    this.pos.set(x, y, z).addScaledVector(this.nrm, 0.02);
    const s = 0.07 + Math.random() * 0.05;
    this.scl.set(s, s * (0.8 + Math.random() * 0.4), 1);
    this.m.compose(this.pos, this.q, this.scl);
    this.mesh.setMatrixAt(i, this.m);
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}
