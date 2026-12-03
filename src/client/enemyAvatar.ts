/**
 * P223: placeholder body for a zombie. Deliberately NOT an `Avatar` — no
 * skeleton, no 3 MB soldier model, no weapon rig. A capsule + head is enough
 * to read "enemy" and to host a hit flash; when the ragdoll pass lands, this
 * whole group is the thing that gets swapped for rigid bodies, so no AI or
 * snapshot code has to change.
 */
import {
  CapsuleGeometry,
  Color,
  Group,
  Mesh,
  MeshStandardMaterial,
  SphereGeometry,
} from 'three/webgpu';

const BODY_R = 0.34;
const BODY_H = 0.86;
const HEAD_R = 0.21;
const HEAD_Y = 1.62;
const DEAD_TILT = 1.35;

/** P293: one geometry for every enemy. Each mob used to build its own capsule
 *  and sphere, so a spawn wave uploaded a fresh pair of vertex buffers mid-play
 *  and nothing could be reused. Materials stay per-instance (per-id hue + hit
 *  flash), but geometry is immutable and safe to share. */
const BODY_GEO = new CapsuleGeometry(BODY_R, BODY_H, 6, 12);
const HEAD_GEO = new SphereGeometry(HEAD_R, 12, 9);

/** Sickly green, distinct from the player's blue-grey soldier tint. */
const ALIVE_COLOR = new Color(0x6f8f52);
const DEAD_COLOR = new Color(0x3b4138);
const HIT_COLOR = new Color(0xff8a70);

export class EnemyAvatar {
  readonly group = new Group();
  private body: Mesh;
  private head: Mesh;
  private bodyMat: MeshStandardMaterial;
  private headMat: MeshStandardMaterial;
  private yaw = 0;
  private flash = 0;
  private bob = 0;
  private deadMix = 0;

  constructor(id: number) {
    this.bodyMat = new MeshStandardMaterial({ color: ALIVE_COLOR.clone(), roughness: 0.9, metalness: 0 });
    this.headMat = new MeshStandardMaterial({ color: ALIVE_COLOR.clone(), roughness: 0.9, metalness: 0 });
    this.body = new Mesh(BODY_GEO, this.bodyMat);
    this.body.position.y = 0.85;
    this.body.castShadow = true;
    this.body.receiveShadow = true;
    this.head = new Mesh(HEAD_GEO, this.headMat);
    this.head.position.y = HEAD_Y;
    this.head.castShadow = true;
    this.head.receiveShadow = true;
    this.group.add(this.body, this.head);
    // A tiny per-id hue shift keeps a crowd from reading as one cloned object.
    const shift = ((id * 37) % 13) / 13 * 0.08 - 0.04;
    this.bodyMat.color.offsetHSL(shift, 0, 0);
    this.headMat.color.copy(this.bodyMat.color);
  }

  /** Brief white-hot tint on authority-confirmed hits. */
  hit() { this.flash = 0.18; }

  /**
   * @param x/y/z authority-interpolated world position
   * @param speed planar travel speed, m/s (drives the walking bob)
   */
  setPose(x: number, y: number, z: number, yaw: number, speed: number, dt: number, alive: boolean) {
    this.yaw = yaw;
    this.group.position.set(x, y, z);
    this.group.rotation.y = yaw;

    this.deadMix += ((alive ? 0 : 1) - this.deadMix) * (1 - Math.exp(-dt * 9));
    // Falling over is a placeholder for the future ragdoll: the body keeps its
    // authored height so the snapshot's y (ground) stays honest.
    this.body.rotation.z = this.deadMix * DEAD_TILT;
    this.head.position.y = HEAD_Y - this.deadMix * 0.75;
    this.group.position.y = y + this.deadMix * 0.25;

    // Cheap gait: a forward bob+lean that reads as walking at range. No foot
    // sliding claim — the placeholder has no feet.
    this.bob += speed * dt * 6;
    const gait = alive ? Math.min(1, speed / 1.2) : 0;
    this.body.position.y = 0.85 + Math.sin(this.bob * 2) * 0.035 * gait;
    this.body.rotation.x = Math.sin(this.bob) * 0.05 * gait;

    this.flash = Math.max(0, this.flash - dt);
    const flashMix = this.flash > 0 ? Math.min(1, this.flash / 0.18) : 0;
    const base = alive ? ALIVE_COLOR : DEAD_COLOR;
    this.bodyMat.color.copy(base).lerp(HIT_COLOR, flashMix);
    this.headMat.color.copy(this.bodyMat.color);
  }
}
