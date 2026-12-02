import * as THREE from 'three';
import { createCharacter, Character, CrewId, CrewPose } from '../characters/character';
import type { PlayerLook } from '../characters/custom';
import { clamp } from '../core/noise';
import type { Terrain } from '../world/terrain';
import type { Forest } from '../world/forest';
import type { Input } from './input';
import { HALF } from '../world/terrain';
import { audio, type Surface } from '../core/audio';

const angleTo = (a: number, b: number) => Math.atan2(Math.sin(b - a), Math.cos(b - a));

/**
 * Third-person survivor controller. Weight comes from the velocity ramps; the
 * camera follows a damped focus point, bobs with the stride, kicks its FOV when
 * sprinting and pulls in softly when a tree comes between it and the player.
 */
/** The lake's surface, where you start to swim, where you can stand again, and how low a swimmer floats. */
export const WATER_Y = 0;
const SWIM_IN = 1.25, SWIM_OUT = 1.05, FLOAT = 1.3;

export class Player {
  model: Character;
  pos = new THREE.Vector3();
  vel = new THREE.Vector3();
  yaw = 0; // camera yaw
  pitch = -0.18;
  facing = 0;
  camDist = 5.2;
  onGround = true;
  walkPhase = 0;
  speedNow = 0;
  sprinting = false;
  blockedDeep = false;
  inWater = false;
  /** Out of your depth: floating, head above water. */
  swimming = false;
  private swimLift = 0;
  /** The body's height in the water last frame (see the drop limit in update). */
  private waterY: number | null = null;
  sensitivity = 1;
  invertY = false;
  /** Body pose (the wake-up lies down, cutscenes can override). */
  pose: CrewPose = 'idle';
  private camPos = new THREE.Vector3();
  private camClip = 1; private camDt = 1 / 60;
  /** How far the follow camera is let down under the boughs it would stand in (eased). */
  private boughS = 0;
  /** Damped point the camera orbits, so it trails the body a little. */
  private focus = new THREE.Vector3();
  private yawS = 0;
  private pitchS = -0.18;
  /** Orbit distance after tree clearance. */
  private distS = 5.2;
  private baseFov: number;
  private fovKick = 0;
  private bobK = 0;
  private lean = 0;
  private dip = 0;
  private dipV = 0;

  /** What a footstep sounds like here (the planet is grass and moss). */
  surface: (x: number, z: number) => Surface = () => 'grass';
  private stepAcc = 0;
  /**
   * The fight's hold on the body (src/combat sets it every frame it needs it; null gives the body back). `scale` is how
   * much of walking speed is left, `force` a velocity that replaces the stick (a roll, a knock-back), `face` the way to
   * turn (radians, or null), `aim` 0 to 1 pulls the camera in over the right shoulder, `crouch` lowers the hips (metres),
   * `sprint` overrides the sprint button, `sneak` caps the speed to a creep.
   */
  combat: { scale: number; force: { x: number; z: number } | null; face: number | null; aim: number; crouch: number; sprint: boolean | null; sneak: boolean; jump: boolean; shoulder?: number; lift?: number;
    /** radians: the camera is placed no higher than this pitch would put it (the look itself may tip further down). */
    lowCam?: number;
    /** 0..1: the view looks along the look (yaw, pitch) from behind the shoulder without aiming, as aiming does (spear
     * fishing: the camera stays low behind the shoulder and the look itself tips down into the water). Eased. */
    over?: number;
    /** metres: the follow camera comes no further back than this (spear fishing: in close). Eased. */
    dist?: number;
    /** 0..1: the view swings round to look behind (a glance back in a chase); the walk keeps its own heading. */
    back?: number;
    /** radians: the view turns this far from the walk's heading (a look at a trap that springs nearby); view only. */
    turn?: number;
    /** 0..1: draw the view in a little (narrower field of view) on something the fight wants seen (a trap's catch). */
    zoom?: number } | null = null;
  private aimS = 0;
  private overS = 0;
  private capS = 5.2;
  /** How crowded it is round you (the stage's, 0 to 1): the camera comes in a little closer behind you, at its usual
   * height (the stage clears the bodies on the line from the camera to you). */
  crowdNear: (() => number) | null = null;
  /** ?crowdcam=rise: the old way, the camera rises over the heads and looks down at you in a thick crowd. */
  crowdRise = false;
  private crowdS = 0;
  /** How far the camera is held down under a roof (awning, shelter): in fast, out slowly. */
  private ceilS = 0;
  /** How far along the line from the head the lens may stand clear of solid rock (1 = all the way): in at once, out eased. */
  private solidS = 1;
  /** The swing round his head that keeps the lens out of rock he is walking along (its aim, and eased). */
  private solidYawW = 0; private solidYawS = 0;
  /** keepOff's push, eased (p29): a body showing beside the lens moved the camera 1.2 m and turned the view 37 deg in one frame. */
  private keepX = 0; private keepZ = 0;
  private backS = 0;
  private turnS = 0;
  private zoomS = 0;
  /** wallHard (the city): the follow camera's swing round towards the open side, and its rise over the shoulder, when a
   * wall squeezes it in (eased; back to nothing once the view behind you is open again). */
  private swingS = 0; private swingW = 0; private liftS = 0;
  /** Stages other than Verdaxis set their own gravity, and let you jump across open gaps. */
  physics = { gravity: 14, jump: 5.2, gaps: false };
  /** What the body's wounds allow (game/injury.ts): a share of the speed and the jump, and whether it can sprint. */
  hurt: { speed: number; jump: number; sprint: boolean } | null = null;
  /** Cheat menu's fast walk (src/cheat): every played body's speed times this. */
  static speedScale = 1;
  /** The body is posed by someone else this frame (an arrival): the player only moves the camera. */
  skipAnimate = false;

  constructor(private terrain: Pick<Terrain, 'height'>, private forest: Pick<Forest, 'collide' | 'blocks' | 'clearance'> & Partial<Pick<Forest, 'inFoliage' | 'foliageBase' | 'inSolid'>> & { ceiling?: (fx: number, fz: number, fy: number, cx: number, cz: number) => number; keepOff?: (p: THREE.Vector3) => void }, public camera: THREE.PerspectiveCamera, detail = 1, id: CrewId = 'scientist', skin?: string) {
    this.model = createCharacter(id, detail, undefined, skin);
    this.baseFov = camera.fov;
    this.model.setGround((x, z) => this.terrain.height(x, z));
  }

  /** Swap in the player's look (character creator). */
  setLook(look: PlayerLook, detail: number, reattach: () => void) {
    const parent = this.model.root.parent;
    const old = this.model.root;
    this.model = createCharacter('scientist', detail, look);
    this.model.setGround((x, z) => this.terrain.height(x, z));
    this.model.root.position.copy(old.position);
    this.model.root.rotation.copy(old.rotation);
    if (parent) { parent.remove(old); parent.add(this.model.root); }
    reattach();
  }

  spawn(x: number, z: number, yaw: number) {
    this.pos.set(x, this.terrain.height(x, z), z);
    this.yaw = yaw; this.facing = yaw;
    this.vel.set(0, 0, 0);
    this.model.root.position.copy(this.pos);
    this.snapCamera();
  }

  /** Seconds the body is busy with its hands (act): it stays where it is, turned to the work. */
  private busyT = 0;
  private busyFace: number | null = null;
  /** Do a task with the hands (see Character.doTask), standing still for it and turned towards `at`. */
  act(kind: import('../characters/character').TaskKind, at?: THREE.Vector3 | null, seconds?: number, prop?: import('../characters/character').PropKind | null, face?: THREE.Vector3 | null) {
    this.model.doTask(kind, { at, seconds, prop });
    const t = this.model.task;
    this.busyT = Math.max(this.busyT, (t?.dur ?? 1) * 0.85);
    const f = face ?? at;
    this.busyFace = f ? Math.atan2(-(f.x - this.pos.x), -(f.z - this.pos.z)) : null;
    if (f && Math.hypot(f.x - this.pos.x, f.z - this.pos.z) < 0.05) this.busyFace = null;
  }
  get busy() { return this.busyT > 0; }
  /** Keep him where he is, doing what his hands do, for at least `s` seconds (a job's moves one after another). */
  holdStill(s: number) { this.busyT = Math.max(this.busyT, s); }
  /** Turn him to face `f` while he is held still (a hand laid on a thing by the rig's hold, no task in the hands). */
  faceTo(f: THREE.Vector3 | null) { this.busyFace = f && Math.hypot(f.x - this.pos.x, f.z - this.pos.z) >= 0.05 ? Math.atan2(-(f.x - this.pos.x), -(f.z - this.pos.z)) : null; }
  /** A scene has placed him: the job in his hands no longer turns him towards it (the hands go on with it). */
  freeFacing() { this.busyFace = null; }
  /** Stop what the hands are doing (a panel closed, the job is over). */
  endAct() { this.model.stopTask(); this.busyT = 0; this.busyFace = null; }

  /**
   * A fixed camera on the work in his hands while a tension moment runs outside a cutscene (the hand drill, the
   * knapping, the spear in the coals): the follow camera would show his back. He does not walk while it is set.
   */
  workShot: { from: THREE.Vector3; to: THREE.Vector3 } | null = null;
  private workK = 0;

  update(dt: number, input: Input, canMove: boolean, stamina: number, slow: number) {
    if (this.workShot) canMove = false;
    if (this.busyT > 0) {
      this.busyT -= dt; canMove = false;
      if (this.busyFace !== null) { const d = angleTo(this.facing, this.busyFace); this.facing += d * (1 - Math.exp(-dt * 8)); }
    }
    // look
    const sens = 0.0024 * this.sensitivity;
    this.yaw -= input.lookDX * sens;
    this.pitch -= input.lookDY * sens * (this.invertY ? -1 : 1);
    this.pitch = clamp(this.pitch, -1.2, 0.55);
    this.camDist = clamp(this.camDist + input.wheel * 0.6, 2.4, 10);
    if (input.down('ArrowLeft')) this.yaw += dt * 2;
    if (input.down('ArrowRight')) this.yaw -= dt * 2;

    // move
    let mx = 0, mz = 0;
    if (canMove) {
      if (input.held('forward')) mz += 1;
      if (input.held('back')) mz -= 1;
      if (input.held('left')) mx -= 1;
      if (input.held('right')) mx += 1;
      mx += input.touchMove.x + input.padMove.x; mz -= input.touchMove.y + input.padMove.y;
    }
    const len = Math.hypot(mx, mz);
    if (len > 1) { mx /= len; mz /= len; }
    const moving = len > 0.05;
    const cb = this.combat;
    this.sprinting = moving && canMove && (cb?.sprint ?? input.held('sprint')) && stamina > 2 && mz > 0 && !(cb && (cb.scale < 0.9 || cb.sneak)) && (this.hurt?.sprint ?? true);
    let speed = (this.sprinting ? 7.2 : 4.0) * slow * (cb ? cb.scale : 1) * (cb ? 1 : this.hurt?.speed ?? 1) * Player.speedScale;
    if (cb?.sneak) speed = Math.min(speed, 1.9);
    if (this.swimming) speed = (this.sprinting ? 2.6 : 1.7) * slow;
    else if (this.inWater) speed *= 0.55;
    const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw);
    const rx = -fz, rz = fx;
    const wx = (fx * mz + rx * mx) * speed, wz = (fz * mz + rz * mx) * speed;
    // ramp up slower than you stop, slowest of all in the air
    const hsNow = Math.hypot(this.vel.x, this.vel.z), hsWant = Math.hypot(wx, wz);
    const rate = !this.onGround ? 1.6 : hsWant > hsNow ? (this.sprinting ? 4.2 : 7.5) : 9.5;
    const k = 1 - Math.exp(-dt * rate);
    this.vel.x += (wx - this.vel.x) * k;
    this.vel.z += (wz - this.vel.z) * k;
    if (cb?.force) { this.vel.x = cb.force.x; this.vel.z = cb.force.z; }

    if (canMove && this.onGround && !this.swimming && input.act('jump') && (!cb || cb.jump)) { this.vel.y = this.physics.jump * (cb ? 1 : Math.sqrt(this.hurt?.jump ?? 1)); this.onGround = false; }
    this.vel.y -= this.physics.gravity * dt;

    const next = this.pos.clone();
    next.x += this.vel.x * dt;
    next.z += this.vel.z * dt;
    const px = next.x, pz = next.z;
    this.forest.collide(next, 0.35);
    // brushing a trunk slides along it: drop only the velocity going into the tree
    const ox = next.x - px, oz = next.z - pz, ol = Math.hypot(ox, oz);
    if (ol > 1e-4) {
      const vn = (this.vel.x * ox + this.vel.z * oz) / ol;
      if (vn < 0) { this.vel.x -= (ox / ol) * vn; this.vel.z -= (oz / ol) * vn; }
    }
    next.x = clamp(next.x, -HALF + 80, HALF - 80);
    next.z = clamp(next.z, -HALF + 80, HALF - 80);
    // prevent wading into deep water and climbing cliffs
    const gNext = this.terrain.height(next.x, next.z);
    const gNow = this.terrain.height(this.pos.x, this.pos.z);
    this.blockedDeep = false;
    if (!this.physics.gaps) {
      const climb = (gNext - gNow) / Math.max(1e-3, Math.hypot(next.x - this.pos.x, next.z - this.pos.z));
      if (climb > 1.6 && gNext > gNow) { next.x = this.pos.x; next.z = this.pos.z; }
      // a swimmer climbs out where the bank is within a step of the surface he floats on, not up a bank half a metre
      // higher in one frame (the body rose 0.67 m in a frame there)
      else if (this.swimming && gNext > this.pos.y + 0.4) { next.x = this.pos.x; next.z = this.pos.z; }
    } else if (gNext > this.pos.y + .35) { next.x = this.pos.x; next.z = this.pos.z; } // a ledge above you is a wall
    this.pos.x = next.x; this.pos.z = next.z;
    this.pos.y += this.vel.y * dt;
    const ground = this.terrain.height(this.pos.x, this.pos.z);
    // chest deep and you swim; shallow enough to stand and you walk out
    const depth = WATER_Y - ground;
    if (!this.physics.gaps) this.swimming = this.swimming ? depth > SWIM_OUT : depth > SWIM_IN;
    if (this.swimming) { this.pos.y = WATER_Y - FLOAT; this.vel.y = 0; this.onGround = true; }
    else {
    if (this.pos.y <= ground) {
      if (!this.onGround && this.vel.y < -4) audio.human('land', 0.5);
      if (!this.onGround && this.vel.y < -3) this.dipV -= Math.min(1.6, -this.vel.y * 0.2); // landing weight
      this.pos.y = ground; this.vel.y = 0; this.onGround = true;
    }
    // walking downhill keeps your feet on the ground instead of stepping off into the air
    else if (this.onGround && this.vel.y <= 0 && this.pos.y - ground < 0.45) { this.pos.y = ground; this.vel.y = 0; }
    else if (this.pos.y - ground > 0.15) this.onGround = false;
    }
    this.inWater = !this.physics.gaps && ground < -0.25;

    // animate model
    const hs = Math.hypot(this.vel.x, this.vel.z);
    this.speedNow = hs;
    if (cb && cb.face !== null) {
      const d = angleTo(this.facing, cb.face);
      this.facing += d * (1 - Math.exp(-dt * 16));
    } else if (hs > 0.3) {
      const target = Math.atan2(-this.vel.x, -this.vel.z);
      let d = target - this.facing;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      this.facing += d * (1 - Math.exp(-dt * 10));
    }
    this.walkPhase += dt * hs * 2.1;
    // a footstep every stride's length: longer strides the faster you go
    if (this.onGround && !this.swimming && hs > 0.6) {
      this.stepAcc += hs * dt;
      const stride = 0.6 + 0.22 * hs;
      if (this.stepAcc >= stride) {
        this.stepAcc -= stride;
        if (this.inWater) audio.sample('splash', 0.12, { rate: 1.3 });
        else audio.step(this.surface(this.pos.x, this.pos.z), this.sprinting ? 0.55 : 0.38);
      }
    } else this.stepAcc = Math.min(this.stepAcc, 0.3);
    this.model.root.position.copy(this.pos);
    if (cb?.crouch) this.model.root.position.y -= cb.crouch;
    // wading: the body stands on the lakebed (it was held at -0.55, so feet hung over the bed in deeper water and the body
    // jumped 0.7 m to the swimmer's -1.3 the frame swimming began or ended: glitch_check, Episode Two's lake, 2026-11-26)
    // treading water keeps the head up; swimming lies the body flat along the surface
    if (this.swimming) { this.swimLift += (clamp(hs / 1.4, 0, 1) - this.swimLift) * (1 - Math.exp(-dt * 3)); this.model.root.position.y = WATER_Y - FLOAT + this.swimLift * 0.85; }
    // in the water the body never drops more than 4 m/s (a swimmer lifted on the surface stands up on the bed as he
    // reaches the shallows: 0.6 m in one frame before); up, it follows at once (the bed rising under his feet)
    if (this.inWater || this.swimming) {
      const y = this.model.root.position.y;
      if (this.waterY !== null && y < this.waterY - 4 * dt) this.model.root.position.y = this.waterY - 4 * dt;
      this.waterY = this.model.root.position.y;
    } else this.waterY = null;
    this.model.root.rotation.y = this.facing + Math.PI;
    this.model.root.updateMatrixWorld();
    if (!this.skipAnimate) this.model.animate(this.swimming && this.pose === 'idle' ? 'swim' : this.onGround || this.pose !== 'idle' ? this.pose : 'jump', this.walkPhase, clamp(hs / 4, 0, 1.3), performance.now() / 1000, dt);

    this.updateCamera(dt);
  }

  /** Orbit position around `focus` at `dist`, kept above the ground. */
  private orbit(out: THREE.Vector3, focus: THREE.Vector3, yaw: number, pitch: number, dist: number, probe = false) {
    const cp = Math.cos(pitch);
    out.set(Math.sin(yaw) * cp, -Math.sin(pitch), Math.cos(yaw) * cp).multiplyScalar(dist);
    out.add(focus);
    out.y += 1.65 + (this.crowdRise ? 0.3 * this.crowdS : 0);
    // walk the line from the head to the camera: stop short of hills and trunks
    const hx = focus.x, hy = focus.y + 1.65, hz = focus.z;
    let free = 1;
    for (let k = 1; k <= 10; k++) {
      const f = k / 10, x = hx + (out.x - hx) * f, y = hy + (out.y - hy) * f, z = hz + (out.z - hz) * f;
      const gy = this.terrain.height(x, z);
      if (y < gy + 0.3 || this.forest.blocks(x, z, 0.28, y - gy) || (k > 2 && this.forest.inFoliage?.(x, y, z))) { free = Math.max(0.16, (k - 1) / 10); break; }
    }
    // pull in at once, ease back out, so the view never pops
    // in fast, but over a few frames (in one frame it read as a cut: the night watch by the fire, 2:06 in v14, the
    // view jumped from over the fire to close behind him when a bush crossed the line); the lens's own trunk margin
    // below and the ground keep it out of anything solid meanwhile
    this.camClip = free < this.camClip ? this.camClip + (free - this.camClip) * (1 - Math.exp(-this.camDt * 18)) : this.camClip + (free - this.camClip) * 0.05;
    out.x = hx + (out.x - hx) * this.camClip; out.y = hy + (out.y - hy) * this.camClip; out.z = hz + (out.z - hz) * this.camClip;
    // the lens itself keeps half a metre off any trunk: the line test passes a trunk the camera ends up grazing from
    // the side (a dark wall over a third of the picture, or the inside of the bark for a frame as the view swings)
    // (a search along the line, not fixed steps, so the pull is smooth as the view swings)
    // (not when the player stands against the trunk: then every spot near the head is 'too close')
    const outA = out.y - this.terrain.height(out.x, out.z);
    if (this.forest.blocks(out.x, out.z, 0.5, outA) && !this.forest.blocks(hx, hz, 0.5)) {
      let lo = 0, hi = 1;
      for (let s = 0; s < 7; s++) { const m = (lo + hi) / 2; if (this.forest.blocks(hx + (out.x - hx) * m, hz + (out.z - hz) * m, 0.5, hy + (out.y - hy) * m - this.terrain.height(hx + (out.x - hx) * m, hz + (out.z - hz) * m))) hi = m; else lo = m; }
      const f = Math.max(0.16, lo);
      out.x = hx + (out.x - hx) * f; out.y = hy + (out.y - hy) * f; out.z = hz + (out.z - hz) * f;
    }
    // the lens itself out of the boughs: the line test leaves the head's first fifth alone, and the pulled-in point
    // could still stand in a crown (level 18's fever walk: 157 frames in a tree's boughs, GPU take pods14 d1). Let down
    // under the lowest bough there (eased, both ways), or where that is too low, pulled in along the line to the last
    // point clear of them
    let drop = 0;
    if (this.forest.inFoliage?.(out.x, out.y, out.z)) {
      const base = this.forest.foliageBase?.(out.x, out.y, out.z) ?? null, floor = Math.max(this.terrain.height(out.x, out.z) + 0.45, hy - 0.75);
      if (base !== null && base - 0.25 > floor) drop = out.y - (base - 0.25);
      else if (!this.forest.inFoliage(hx, hy, hz)) {
        let lo = 0, hi = 1;
        for (let s = 0; s < 7; s++) { const m = (lo + hi) / 2; if (this.forest.inFoliage(hx + (out.x - hx) * m, hy + (out.y - hy) * m, hz + (out.z - hz) * m)) hi = m; else lo = m; }
        const f = Math.max(0.16, lo);
        out.x = hx + (out.x - hx) * f; out.y = hy + (out.y - hy) * f; out.z = hz + (out.z - hz) * f;
      }
    }
    // (eased on the frame's real placing only: the trial placing for the collision distance has its own drop)
    if (!probe) this.boughS += (drop - this.boughS) * (this.camDt >= 1 ? 1 : 1 - Math.exp(-this.camDt * (drop > this.boughS ? 12 : 3)));
    out.y -= probe ? drop : this.boughS;
    // pulled in hard (a slope, a log or the camp's stones behind the player) the camera would sit inside the head:
    // keep it a metre off by rising over the head instead, looking down past it
    const near = Math.min(dist, 1.05), ox = out.x - hx, oz = out.z - hz, oh = Math.hypot(ox, oz);
    if (Math.hypot(oh, out.y - hy) < near) out.y = hy + Math.sqrt(Math.max(0, near * near - oh * oh));
    const g =Math.max(this.terrain.height(out.x, out.z) + 0.3, 0.45);
    if (out.y < g) out.y = g;
    return out;
  }

  /** The stage's walls are exact boxes (the city): the follow camera may come in closer than 1.3 m rather than into one. */
  wallHard = false;
  /** The body is hidden: the camera is at the back of his head (wallHard). */
  lensHidden = false;
  /** Draw the body again now (a held shot of the stage's own has the camera elsewhere this frame). */
  lensShow() { if (!this.lensHidden) return; this.lensHidden = false; this.model.root.traverse((o) => { if ((o as THREE.Mesh).isMesh && o.userData.lensMask !== undefined) { o.layers.mask = o.userData.lensMask; delete o.userData.lensMask; } }); }

  snapCamera() {
    this.focus.copy(this.pos);
    this.yawS = this.yaw; this.pitchS = this.pitch; this.distS = this.camDist; this.ceilS = 0; this.solidS = 1; this.solidYawW = 0; this.solidYawS = 0; this.keepX = 0; this.keepZ = 0;
    this.fovKick = 0; this.bobK = 0; this.lean = 0; this.dip = 0; this.dipV = 0; this.backS = 0; this.turnS = 0; this.zoomS = 0; this.swingS = 0; this.swingW = 0; this.liftS = 0;
    if (this.camera.fov !== this.baseFov) { this.camera.fov = this.baseFov; this.camera.updateProjectionMatrix(); }
    this.overS = this.combat?.over ?? 0; this.capS = Math.min(this.camDist, this.combat?.dist ?? this.camDist);
    this.camClip = 1; this.camDt = 1; // (a cut: pulled in at once)
    this.orbit(this.camPos, this.focus, this.yaw, this.pitch, this.camDist); this.camDt = 1 / 60;
    this.camera.position.copy(this.camPos);
    this.camera.lookAt(this.pos.x, this.pos.y + 1.5, this.pos.z);
  }

  private updateCamera(dt: number) {
    this.camDt = Math.min(0.1, Math.max(0, dt));
    const e = (r: number) => 1 - Math.exp(-dt * r);
    // the body leads, the camera catches up: more slack vertically, so steps and jumps feel soft
    this.focus.x += (this.pos.x - this.focus.x) * e(12);
    this.focus.z += (this.pos.z - this.focus.z) * e(12);
    this.focus.y += (this.pos.y - this.focus.y) * e(8);
    // look keeps a very short filter: smooths mouse steps and touch jitter, adds no felt delay
    const dyaw = angleTo(this.yawS, this.yaw);
    this.yawS += dyaw * e(32);
    this.pitchS += (this.pitch - this.pitchS) * e(32);

    // a glance back: the view only, eased so it reads as a turn of the head, not a cut
    const backWant = this.combat?.back ?? 0;
    this.backS += (backWant - this.backS) * e(backWant > this.backS ? 7 : 5);
    const back = this.backS * this.backS * (3 - 2 * this.backS);
    // in a thick crowd the camera stays at its over-the-shoulder height and comes a little closer (eased in and out);
    // whoever walks between it and you is cleared by the stage. It used to rise and look down on the heads for seconds
    const cw = this.crowdNear ? this.crowdNear() : 0;
    this.crowdS += (cw - this.crowdS) * e(cw > this.crowdS ? 2.5 : 1.2);
    // a look aside (a trap springing nearby): eased in like a turn of the head, a little slower back
    const turnWant = this.combat?.turn ?? 0;
    this.turnS += (turnWant - this.turnS) * e(Math.abs(turnWant) > Math.abs(this.turnS) ? 4.5 : 2.2);
    const turnK = Math.min(1, Math.abs(this.turnS) / 0.6);
    let pitchV0 = this.pitchS + (this.crowdRise ? (Math.min(this.pitchS, -0.38) - this.pitchS) * this.crowdS : 0) - back * 0.12 - turnK * 0.07;
    // a view that looks down steeply from low (spear fishing): the camera stays low behind the shoulder, only the look tips down
    if (this.combat?.lowCam !== undefined) pitchV0 = Math.max(pitchV0, this.combat.lowCam);
    const yawB = this.yawS + back * 2.75 + this.turnS;
    // (wallHard, the city: in a corner, or walking along a wall with it behind you, the camera pulled in to the wall and
    // the frame was nearly all blank wall (the owner, 2026-11-29). It swings round, up to 140 deg, to where the line from
    // your head is open, and rises a little over your shoulder while it is still in close)
    if (this.wallHard && back < 0.01 && !this.combat) {
      const cl = (yw: number) => this.forest.clearance(this.focus.x, this.focus.z, this.focus.x + Math.sin(yw) * this.camDist, this.focus.z + Math.cos(yw) * this.camDist, 0.4, 2);
      const c0 = cl(yawB), cs = this.swingW ? cl(yawB + this.swingW) : c0;
      if (c0 > 0.8) this.swingW = 0;
      else if (cs < 0.55) {
        let bo = 0, bc = c0;
        // (up to 140 deg: backed flat to a wall, 60 deg still looked into it, GPU take after9 w1)
        for (const o of [0.35, -0.35, 0.7, -0.7, 1.05, -1.05, 1.4, -1.4, 1.75, -1.75, 2.1, -2.1, 2.45, -2.45]) { const c = cl(yawB + o) - Math.abs(o) * 0.08; if (c > bc + 0.2) { bc = c; bo = o; } }
        this.swingW = bo;
      }
      this.swingS += (this.swingW - this.swingS) * e(2.2);
      const cn = cl(yawB + this.swingS);
      this.liftS += (Math.min(1, Math.max(0, (0.5 - cn) / 0.5)) * 0.28 - this.liftS) * e(2.5);
    } else { this.swingW = 0; this.swingS += (0 - this.swingS) * e(3); this.liftS += (0 - this.liftS) * e(3); }
    const yawV = yawB + this.swingS, pitchV = pitchV0 - this.liftS;
    // soft collision: pull in fast when a trunk blocks the view, ease back out slowly
    const want = this.orbit(tmpA, this.focus, yawV, pitchV, this.camDist, true);
    // (the line from the head to the camera is no lower than the lower of its two ends above the ground under them)
    const lowA = Math.min(this.focus.y + 1.65 - this.terrain.height(this.focus.x, this.focus.z), want.y - this.terrain.height(want.x, want.z));
    const clear = this.forest.clearance(this.focus.x, this.focus.z, want.x, want.z, 0.4, lowA);
    // a scene's own follow distance (spear fishing: in close) eases in and out, it never cuts
    this.capS += (Math.min(this.camDist, this.combat?.dist ?? this.camDist) - this.capS) * e(2.2);
    // (wallHard, the city: its clearance is exact, so the camera stops at the wall even nearer than 1.3 m; with the floor
    // of 1.3 m a player backed up to a wall had the camera inside it, the street seen through the building)
    const near = Math.min(this.camDist, this.capS) * clear, floor = this.wallHard && clear < 1 ? Math.min(1.3, near) : 1.3;
    const target = Math.max(floor, near * (this.crowdRise ? 1 : 1 - 0.14 * this.crowdS));
    this.distS += (target - this.distS) * e(target < this.distS ? 16 : 2.5);
    // aiming: in close, over the right shoulder, looking where the shot will go instead of at the body
    const aimWant = this.combat?.aim ?? 0;
    this.aimS += (aimWant - this.aimS) * e(aimWant > this.aimS ? 12 : 8);
    const aim = this.aimS;
    const overWant = this.combat?.over ?? 0;
    this.overS += (overWant - this.overS) * e(2.5);
    // how far the view looks along the look itself (aiming, or a scene that asks for it) instead of at the body
    const along = Math.max(aim, this.overS);
    this.orbit(this.camPos, this.focus, yawV, pitchV, this.distS * (1 - aim) + Math.min(this.distS, 3.1) * aim);
    // beside a big vehicle (the city's tram) the lens keeps a metre and a half off its side and nose: grazing them, its
    // white side or nose filled half the frame
    if (this.forest.keepOff) {
      const x0 = this.camPos.x, z0 = this.camPos.z;
      this.forest.keepOff(this.camPos);
      // (never pushed into a wall: off the tram's side into the pylon beside it, city_layout's camera probe at (-4.2, -26))
      if ((this.camPos.x !== x0 || this.camPos.z !== z0) && this.forest.clearance(this.focus.x, this.focus.z, this.camPos.x, this.camPos.z, 0.4, 2) < 0.99) { this.camPos.x = x0; this.camPos.z = z0; }
      // the push eases in and out over a tenth of a second (the bodies hide at the lens meanwhile), never a jump
      const k = e(14); this.keepX += (this.camPos.x - x0 - this.keepX) * k; this.keepZ += (this.camPos.z - z0 - this.keepZ) * k;
      this.camPos.x = x0 + this.keepX; this.camPos.z = z0 + this.keepZ;
    }
    // under an awning or a shelter the camera stays below its roof (it rose into them in a thick crowd)
    if (this.forest.ceiling) {
      const top = this.forest.ceiling(this.focus.x, this.focus.z, this.focus.y, this.camPos.x, this.camPos.z);
      const want = Math.max(0, this.camPos.y - Math.max(top, this.focus.y + 1.2));
      this.ceilS += (want - this.ceilS) * e(want > this.ceilS ? 18 : 3);
      this.ceilS = Math.max(this.ceilS, want - 0.2); // never into the roof itself (the top keeps 0.3 m under it)
      this.camPos.y -= this.ceilS;
    }
    // never inside a solid mass (a rock shelter's overhang, its cliff): the orbit's line test leaves the first fifth from
    // the head alone and the rise over the head can lift the lens into an overhang above him (level 20 after its scene:
    // a third of a second of brown rock, GPU take phone9 web9; the lens report: play, in rock). Pulled in along the line
    // from his head to the last point clear of it at once, let out again slowly
    if (this.forest.inSolid) {
      const hx = this.focus.x, hy = this.focus.y + 1.65, hz = this.focus.z, F = this.forest;
      // a swing round the head (yaw) first: hugging the rock his head is inside its margin, the line from it is solid all
      // the way and the pull-in below finds nothing clear (level 20, the cliff beside the path: 1.6 s in rock, glitch3
      // probe4 camprobe L20 12.0 to 13.6 s). Chosen when the lens would be in the rock, eased both ways, never a cut
      const ox = this.camPos.x - hx, oz = this.camPos.z - hz;
      const rot = (o: number, m = 1) => { const c = Math.cos(o), s = Math.sin(o); return [hx + (ox * c + oz * s) * m, hy + (this.camPos.y - hy) * m, hz + (-ox * s + oz * c) * m] as const; };
      const solidAt = (o: number, m = 1) => { const q = rot(o, m); return F.inSolid!(q[0], q[1], q[2]); };
      // (with the head itself in the rock's margin the line's first half is never clear: from 0.55 out then, glitch3 probe5
      // L20 12.0 to 13.6 s, the head in the margin of the cliff's blocks and the swing finding nothing)
      const m0 = F.inSolid!(hx, hy, hz) ? 0.55 : 0.35;
      const lineOk = (o: number) => { for (let m = m0; m <= 1.001; m += 0.09) if (solidAt(o, m)) return false; return true; };
      if (!solidAt(0)) this.solidYawW = 0;
      else if (F.inSolid!(hx, hy, hz) && (this.solidYawW === 0 || solidAt(this.solidYawW))) {
        this.solidYawW = 0;
        for (const o of [0.4, -0.4, 0.8, -0.8, 1.2, -1.2, 1.6, -1.6, 2.0, -2.0, 2.5, -2.5, 3.0]) if (lineOk(o)) { this.solidYawW = o; break; }
      }
      this.solidYawS += (this.solidYawW - this.solidYawS) * e(this.solidYawW ? 5 : 2);
      if (Math.abs(this.solidYawS) > 1e-3) { const q = rot(this.solidYawS); this.camPos.set(q[0], q[1], q[2]); }
      const at = (m: number) => F.inSolid!(hx + (this.camPos.x - hx) * m, hy + (this.camPos.y - hy) * m, hz + (this.camPos.z - hz) * m);
      let f = 1;
      if (!at(0) && at(1)) { let lo = 0, hi = 1; for (let s = 0; s < 8; s++) { const m = (lo + hi) / 2; if (at(m)) hi = m; else lo = m; } f = Math.max(0.12, lo * 0.92); }
      // (the head in the margin and the swing found nothing: the last clear point walking in from the lens)
      else if (at(0) && at(1)) { for (let m = 0.95; m >= 0.2; m -= 0.05) if (!at(m)) { f = m * 0.95; break; } }
      this.solidS = f < this.solidS ? f : this.solidS + (f - this.solidS) * e(2.5);
      if (this.solidS < 0.999 && at(this.solidS)) this.solidS = f; // (easing out must not carry it back into the rock)
      if (this.solidS < 0.999) { this.camPos.x = hx + (this.camPos.x - hx) * this.solidS; this.camPos.y = hy + (this.camPos.y - hy) * this.solidS; this.camPos.z = hz + (this.camPos.z - hz) * this.solidS; }
    }

    // stride: vertical twice per cycle, sideways once, growing with speed
    const run = clamp(this.speedNow / 7.2, 0, 1);
    this.bobK += ((this.onGround ? run : 0) - this.bobK) * e(8);
    const bobY = Math.sin(this.walkPhase * 2) * (0.018 + 0.05 * this.bobK) * Math.min(1, this.bobK * 4);
    const bobX = Math.cos(this.walkPhase) * 0.03 * this.bobK;
    // landing spring
    this.dipV += (-this.dip * 90 - this.dipV * 14) * dt;
    this.dip += this.dipV * dt;
    tmpB.set(Math.cos(this.yawS), 0, -Math.sin(this.yawS)).multiplyScalar(bobX);
    this.camera.position.copy(this.camPos).add(tmpB);
    this.camera.position.y += bobY + this.dip * 0.12;
    this.camera.up.set(0, 1, 0);
    // (wallHard: in so close the lens is at his head, it looked down at his own feet: a frame of bare floor, the body hidden,
    // GPU takes after5 and after9 w1. In close the look goes on past his head, level, along the way the camera faces)
    const fk = this.wallHard ? clamp((1.2 - this.distS) / 0.9, 0, 1) : 0, hy = this.focus.y + 1.45 + bobY * 0.4 + this.dip * 0.05;
    this.camera.lookAt(this.focus.x - Math.sin(yawV) * 3 * fk, hy + (this.camera.position.y - 0.2 - hy) * fk, this.focus.z - Math.cos(yawV) * 3 * fk);
    // backed up to a wall the camera comes in close behind the head (wallHard): the body is not drawn while the lens is
    // at it, as a passer-by's is not (the city's camera probe, 2026-11-29: the view filled with the inside of his hair)
    if (this.wallHard) {
      const hd = Math.hypot(this.camera.position.x - this.pos.x, this.camera.position.y - (this.pos.y + 1.55), this.camera.position.z - this.pos.z);
      const hide = this.lensHidden ? hd < 0.85 : hd < 0.7;
      // (off the camera's layer, not made invisible: what the body itself shows and hides, its props and builds, is left as it is)
      if (hide !== this.lensHidden) { this.lensHidden = hide; this.model.root.traverse((o) => { if (!(o as THREE.Mesh).isMesh) return; if (hide) { o.userData.lensMask = o.layers.mask; o.layers.set(31); } else if (o.userData.lensMask !== undefined) { o.layers.mask = o.userData.lensMask; delete o.userData.lensMask; } }); }
    }
    if (along > 0.002) {
      const cp = Math.cos(this.pitchS), fx = -Math.sin(this.yawS) * cp, fy = Math.sin(this.pitchS), fz = -Math.cos(this.yawS) * cp;
      const rx = Math.cos(this.yawS), rz = -Math.sin(this.yawS);
      tmpA.copy(this.camera.position);
      const sh = this.combat?.shoulder ?? 0.85, lift = this.combat?.lift ?? 0.12;
      tmpA.x += rx * sh * along; tmpA.z += rz * sh * along; tmpA.y += lift * along;
      tmpC.copy(this.camera.quaternion);
      this.camera.position.copy(tmpA);
      this.camera.lookAt(tmpA.x + fx * 30, tmpA.y + fy * 30, tmpA.z + fz * 30);
      // (slerpQuaternions(a, b) copies a into itself before it turns towards b: with b the camera's own quaternion, the
      // look along the look was lost and the view always looked at the body; in spear fishing the view stayed at 17 deg
      // down while the look went to 55, so a fish nearer than about 2.3 m could not be aimed at)
      tmpD.copy(this.camera.quaternion);
      this.camera.quaternion.slerpQuaternions(tmpC, tmpD, along);
    }
    // a touch of bank into fast turns
    this.lean += (clamp(dyaw * 1.4, -0.03, 0.03) - this.lean) * e(6);
    if (Math.abs(this.lean) > 1e-4) this.camera.rotateZ(this.lean);

    // FOV kick while sprinting
    this.fovKick += ((this.sprinting ? 6.5 : 0) - this.fovKick) * e(this.sprinting ? 3.5 : 6);
    const zw = this.combat?.zoom ?? 0;
    this.zoomS += (zw - this.zoomS) * e(zw > this.zoomS ? 2.2 : 1.6);
    const fov = this.baseFov + this.fovKick - 9 * aim - 15 * this.zoomS;
    if (Math.abs(fov - this.camera.fov) > 0.01) { this.camera.fov = fov; this.camera.updateProjectionMatrix(); }
    // the work shot: cut to it at once, ease back to the follow camera when it is let go
    this.workK = this.workShot ? 1 : Math.max(0, this.workK - dt * 2.5);
    if (this.workShot) { this.lastWork.from.copy(this.workShot.from); this.lastWork.to.copy(this.workShot.to); }
    if (this.workK > 0) {
      tmpC.copy(this.camera.quaternion); tmpA.copy(this.camera.position);
      this.camera.position.copy(this.lastWork.from); this.camera.lookAt(this.lastWork.to);
      if (this.workK < 1) { this.camera.position.lerp(tmpA, 1 - this.workK); this.camera.quaternion.slerpQuaternions(this.camera.quaternion, tmpC, 1 - this.workK); }
    }
  }
  private lastWork = { from: new THREE.Vector3(), to: new THREE.Vector3() };

  /** Unit vector the player is facing (horizontal). */
  forward(out = new THREE.Vector3()) {
    return out.set(-Math.sin(this.facing), 0, -Math.cos(this.facing));
  }
}
const tmpA = new THREE.Vector3();
const tmpB = new THREE.Vector3();
const tmpC = new THREE.Quaternion();
const tmpD = new THREE.Quaternion();
