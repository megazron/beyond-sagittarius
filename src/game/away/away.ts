import type { CrewSkins } from '../../characters/custom';
import * as THREE from 'three';
import { Player } from '../player';
import type { CrewId, Limbs } from '../../characters/character';
import type { Input } from '../input';
import type { UI } from '../../ui/ui';
import { t } from '../../i18n';
import { audio } from '../../core/audio';
import type { AwayStage, AwayTask } from './stage';
import { buildStage, STAGES } from './kit';
import { disposeTree } from '../../core/disposeTree';
import { buildCity } from './city';
import type { TaskKind } from '../../characters/character';
import { Arrival } from '../arrival';
import { ARRIVALS } from '../arrivals';
import { Injuries, FIRST_AID } from '../injury';

/** The free left arm while the right hand lies on a counter in a job: down at his side, the forearm a little forward. */
const JOB_REST: Limbs = { armL: [0, -1, 0.12], foreL: [0, -0.9, 0.45] };

const make = (loc: string, label: (k: string) => string, job: number, detail: number) => (loc === 'city' ? buildCity(label, detail) : buildStage(loc, STAGES[loc], label, job, detail));

/** How long each kind of move of the hands lasts unless told (character.ts doTask). */
const STEP_SECS: Partial<Record<TaskKind, number>> = { pickup: 1.1, putdown: 1.1, throw: 1.4, plant: 1.6, drink: 2.2, eat: 2.6, type: 2.4, carry: 2.0, open: 1.2, give: 1.3, fix: 2.4, use: 1.8, gesture: 3, phone: 3 };

/** Playing someone else, somewhere else: their stage, their tasks, the same controls on every device. */
export class Away {
  active = false;
  who: CrewId | null = null;
  stage: ReturnType<typeof buildStage> | null = null;
  done = new Set<string>();
  private player: Player | null = null;
  private onDone: (() => void) | null = null;
  /** Runs a task's story beat (a quick-time, a line). Call `go` when it is over. */
  onTask: ((id: string, go: () => void) => void) | null = null;
  private busy = false;
  /** Movement scale the stage sets: Lyrra is slow in the dark. */
  private pace = 1;
  /** Seconds after coming back during which interact is ignored. */
  quiet = 0;
  private seen = new Set<number>();
  private vista: { yaw: number; pitch: number; t: number } | null = null;
  private settle = 0;

  constructor(private camera: THREE.PerspectiveCamera, private input: Input, private ui: UI, private detail: number, private show: (s: THREE.Scene | null) => void) {}

  /** `job`: 0 for their story, a level number for that level's work. */
  /** A stage built ahead (under a title card), so arriving is not a long freeze. */
  private prepared: { loc: string; stage: ReturnType<typeof make> } | null = null;
  prepare(location: string) {
    if (this.prepared?.loc !== location) { if (this.prepared) dropStage(this.prepared.stage); this.prepared = { loc: location, stage: make(location, t, 0, this.detail) }; }
    return this.prepared.stage;
  }

  /** The first time someone is played on their own world, their arrival plays first (game/arrival.ts). */
  arrival: Arrival | null = null;
  /** Their wounds on this stage (game/injury.ts); saved into `wounds` when they leave. */
  injuries: Injuries | null = null;
  /** The save's wounds (game.ts hands its own record in). */
  wounds: Record<string, number> = {};
  /** Main letterboxes the arrival and shows its Skip. */
  onIntro: ((on: boolean) => void) | null = null;
  private stamina = 100;
  private breathAt = 0;
  private lope = 0;

  enter(id: CrewId, location: string, done: () => void, job = 0, arrive = false) {
    const pre = this.prepared;
    this.prepared = null;
    const stage = pre && pre.loc === location && !job ? pre.stage : make(location, t, job, this.detail);
    if (pre && pre.stage !== stage) dropStage(pre.stage); // built ahead for another place (or for their story, not a job): freed, not left behind
    this.pace = 1;
    this.stage = stage; this.who = id; this.onDone = done; this.location = location; this.done.clear(); this.busy = false; this.seen.clear(); this.vista = null;
    // the body you play is drawn with its full build, phones too (see PLAYER_DETAIL in main.ts)
    const p = new Player({ height: (x, z) => stage.height(x, z) }, { collide: (v, r) => stage.collide(v, r), blocks: () => false, clearance: (fx, fz, cx, cz) => stage.clearance?.(fx, fz, cx, cz) ?? 1, ceiling: stage.ceiling ? (fx, fz, fy, cx, cz) => stage.ceiling!(fx, fz, fy, cx, cz) : undefined, keepOff: stage.keepOff ? (v) => stage.keepOff!(v) : undefined }, this.camera, Math.max(this.detail, 0.8), id, id === 'strong' && this.skins.strong === 'suit' ? 'suit' : undefined); // the crew's chosen skin, on their own stage too
    p.physics = { gravity: stage.gravity, jump: stage.jump, gaps: true };
    p.wallHard = location === 'city';
    p.model.mergeParts(); // skin, clothes and eyes in one draw (bodymerge.ts)
    // the camera comes in a little closer in a thick crowd (?crowdcam=0 turns it off, ?crowdcam=rise: it rises and looks
    // down on the heads, the old way). It was off for a while because CI's perf_gate saw
    // the phone bazaar at 836k triangles with it; the same 836430 hit a branch without it, so that was the city's state
    if (stage.crowdNear && new URLSearchParams(window.location.search).get('crowdcam') !== '0') p.crowdNear = () => stage.crowdNear!();
    p.crowdRise = new URLSearchParams(window.location.search).get('crowdcam') === 'rise';
    // what the feet hear: Zenvora's paving and the flat's floorboards, ice on the ring, rock and metal elsewhere
    p.surface = location === 'city' ? (x, z) => (x > 9.4 && z > 61 && z < 77 ? 'wood' : 'stone') : location === 'ring' ? () => 'snow' : location === 'clouds' ? () => 'wood' : location === 'wreck' ? () => 'metal' : () => 'stone';
    p.model.castAll(); // casts where a body does: not in the phones' city (CHAR_BUDGET.shadowFar 0 there)
    // the lineage, in play: the stage lights their marks and sets their pace
    stage.bind({
      root: p.model.root,
      glow: (k) => p.model.root.traverse((o) => { const u = ((o as THREE.Mesh).material as THREE.Material | undefined)?.userData?.u; if (u?.uGlowK) u.uGlowK.value = k; }),
      slow: (k) => { this.pace = k; },
    });
    stage.scene.add(p.model.root);
    p.spawn(stage.spawn.x, stage.spawn.z, 0);
    this.player = p; this.active = true;
    this.show(stage.scene);
    this.ui.setPrompt(null);
    this.stamina = 100;
    this.injuries = location === 'city' ? null : new Injuries(id, this.wounds);
    // why they are alive at all, in their own words, the moment you arrive (after the arrival, when there is one)
    // (not after Skyvra's arrival: her line is about two days on the rock, and you have just seen her land)
    const intro = () => { if (!job && !(arrive && location === 'ring')) window.setTimeout(() => { if (this.who === id) this.ui.say(`away.${location}.intro`, `crew.${id}.name`, 6); }, 900); };
    const def = arrive && location !== 'city' ? ARRIVALS[id] : undefined;
    if (def) {
      this.input.enabled = false;
      this.onIntro?.(true);
      this.arrival = new Arrival(id, { scene: stage.scene, camera: this.camera, body: p.model, ground: (x, z) => stage.height(x, z), say: (k, sp, sec) => this.ui.say(k, sp, sec) }, () => {
        // control from where the body got up, facing the way it faced
        const last = def.body[def.body.length - 1], Y = def.yaw, [sx, sz] = def.spot, f = last.at;
        const x = sx + Math.cos(Y) * f[0] - Math.sin(Y) * f[2], z = sz - Math.sin(Y) * f[0] - Math.cos(Y) * f[2];
        p.spawn(x, z, Y);
        this.arrival = null; this.input.enabled = true; this.onIntro?.(false);
        intro();
      });
    } else intro();
    this.entered?.();
  }
  get arrivalOn() { return !!this.arrival?.active; }

  /** Breath on their world: what sprinting costs and what gives it back (LANDINGS.md, "Gravity, air and pace"). */
  private air(dt: number, p: Player) {
    const R: Record<string, [number, number, boolean]> = { ring: [10, 10, false], moon: [22, 9, true], wreck: [16, 5, true], scree: [20, 8, true], clouds: [18, 6, true] };
    const r = R[this.location]; if (!r) { this.stamina = 100; return; }
    this.stamina = p.sprinting ? Math.max(0, this.stamina - dt * r[0]) : Math.min(100, this.stamina + dt * r[1]);
    // a body out of breath is heard: but Skyvra holds hers, and there is no air to hear it in
    if (r[2] && this.stamina < 35 && (this.breathAt -= dt) <= 0) { this.breathAt = 1.8 + Math.random(); audio.humanInner('breath', 0.35 + (35 - this.stamina) / 100); }
  }
  /** Called at the end of enter() (tools/perf_gate.py holds the clock from this moment: main.ts holdAtArrival). */
  entered: (() => void) | null = null;
  /** What the stage is still loading (an empty list once everything it builds is in). */
  get pending() { return this.stage?.pending?.() ?? []; }

  private open(k: AwayTask) { return (k.repeat || !this.done.has(k.id)) && (k.need ?? []).every((n) => this.done.has(n)); }

  /** The next thing to do: what the quest line and marker point at. */
  get next() { return this.stage?.tasks.find((k) => !k.optional && this.open(k)) ?? null; }
  get position() { return this.player?.pos ?? null; }
  /** The body played on this stage (tests: core/glitch.ts). */
  get body() { return this.player; }
  get grounded() { return !!this.player?.onGround; }
  /** Test hook: the camera's aim and any hero view in progress. */
  get camState() { const p = this.player, c = this.camera.position; return p ? { yaw: p.yaw, pitch: p.pitch, x: p.pos.x, y: p.pos.y, z: p.pos.z, cam: [c.x, c.y, c.z], vista: this.vista, seen: [...this.seen] } : null; }

  /** The skins chosen in the skins menu (set by main whenever they change). */
  skins: CrewSkins = {};

  /** Test hook (recording clips): the camera circles a point instead of following the player. */
  orbit: { x: number; y: number; z: number; r: number; a: number; h: number } | null = null;
  /** A held shot over the play camera for a few seconds (a story's moment on someone's stage: Episode Three's copier). */
  cut: { from: THREE.Vector3; to: THREE.Vector3; t: number; fov?: number; fov0?: number } | null = null;
  /** The story poses the body for a moment (set it to null to give it back): called after each frame's own update. */
  pose: ((model: Player['model'], dt: number) => void) | null = null;
  /** Where the body stands (the story's scripted moments start from it). */
  get bodyAt() { return this.player?.pos.clone() ?? null; }

  /** Test hook (the camera probe): stand him at (x, z) facing `yaw`, look at `pitch`, let the follow camera settle for
   *  `frames` frames (no drawing), and say where it is. */
  camProbe(x: number, z: number, yaw: number, pitch: number, frames = 24) {
    const p = this.player; if (!p || this.arrival?.active) return null;
    p.spawn(x, z, yaw); p.yaw = yaw; p.pitch = pitch; p.snapCamera();
    const up = (p as unknown as { updateCamera(dt: number): void }).updateCamera.bind(p);
    for (let i = 0; i < frames; i++) up(1 / 30);
    return this.camera.position.clone();
  }
  /** Test hook (tools/city_layout.py): do a job now from its own spot, its story beat left out (the hands only). */
  testJob(id: string) {
    const k = this.stage?.tasks.find((x) => x.id === id), p = this.player; if (!k || !p) return false;
    for (const n of k.need ?? []) this.done.add(n);
    const at = k.stand ?? k.pos; p.spawn(at.x, at.z, p.yaw);
    const saved = this.onTask; this.onTask = null; this.busy = true; this.approach = null; this.finishNow(k); this.onTask = saved;
    return true;
  }
  /** Test hook: stand beside a task. */
  teleport(x: number, z: number, yaw = 0) { if (!this.arrival?.active) this.player?.spawn(x, z, yaw); }

  /** The level the HUD returns to. */
  level = 1;
  private location = '';
  /** Which stage is playing (the soundscape picks its music and beds by it). */
  get where() { return this.active ? this.location : null; }
  /** In the friends' flat in Zenvora: behind the street wall on the east side, between its two party walls. */
  get indoors() { const p = this.player?.pos; return this.location === 'city' && !!p && p.x > 9.4 && p.z > 61 && p.z < 77; }

  update(dt: number, time: number, canMove: boolean) {
    const s = this.stage, p = this.player;
    if (!s || !p) return;
    if (s.outro?.active) {
      this.ui.setPrompt(null); s.update(dt, time, this.camera);
      if (s.outro.active && s.outro.remaining < 0.9 && !this.outroFade) { this.outroFade = true; this.ui.fade('black', 1, 0.8); } // it ends in black
      return;
    }
    if (this.arrival?.active) {
      // the arrival poses the body and holds the camera; the stage lives on round it
      this.ui.setPrompt(null);
      p.skipAnimate = true; p.update(dt, this.input, false, 100, 1); p.skipAnimate = false;
      this.arrival.update(dt);
      s.update(dt, time, this.camera);
      return;
    }
    this.ui.setStageObjective(t(`away.${this.location}.place`), this.next?.label ?? null);
    const inj = this.injuries, eff = inj?.effects();
    p.hurt = eff ? { speed: eff.speed, jump: eff.jump, sprint: eff.sprint } : null;
    if (eff) { p.model.setLimp(eff.limp); p.model.setLimbs(this.busy ? (this.restL ? JOB_REST : null) : eff.limbs); p.model.setSelfHold(eff.self && eff.self.w > 0.5 && !this.busy ? eff.self.part : null, 1); }
    this.air(dt, p);
    if (this.approach) this.walkUp(dt, p);
    if (this.script) this.runScript(dt, p);
    p.update(dt, this.input, canMove && (!this.busy || !!this.approach), this.stamina, this.pace);
    // a scripted moment holds the body itself (a climb, a fall): after the player's own update, every frame
    if (this.pose) { p.skipAnimate = true; this.pose(p.model, dt); p.model.root.updateMatrixWorld(true); } else p.skipAnimate = false;
    inj?.update(dt, dt / 50, { resting: p.speedNow < 0.2 });
    // low gravity: every step leaves the ground for a moment and comes down slowly (a lope, the way Apollo crews moved);
    // on Verdaxis' 14 there is none
    if (p.onGround && p.speedNow > 0.4 && s.gravity < 6) {
      this.lope += p.speedNow * dt / (1.1 + 2.4 * (1 - s.gravity / 14));
      p.model.root.position.y += Math.abs(Math.sin(this.lope * Math.PI)) * 0.09 * (1 - s.gravity / 14) * Math.min(1, p.speedNow / 2.5);
    }
    // a hero view: the camera turns to it once, eases back, and the player can always look away; one with `after` waits
    // until that task is done (the square's fired on the walk past the tram, before you had held its door)
    const v = s.vistas?.find((b, i) => !this.seen.has(i) && (!b.after || this.done.has(b.after)) && p.pos.x > b.x0 && p.pos.x < b.x1 && p.pos.z > b.z0 && p.pos.z < b.z1);
    if (v) { this.seen.add(s.vistas!.indexOf(v)); this.vista = { ...v, t: v.secs }; }
    if (this.vista) {
      const k = 1 - Math.exp(-Math.min(dt, 0.25) * 4), V = this.vista;
      p.yaw += Math.atan2(Math.sin(V.yaw - p.yaw), Math.cos(V.yaw - p.yaw)) * k; p.pitch += (V.pitch - p.pitch) * k;
      if ((V.t -= dt) <= 0 || this.input.lookDX || this.input.lookDY) { this.vista = null; this.settle = this.input.lookDX || this.input.lookDY ? 0 : 1.5; }
    } else if (this.settle > 0) { // then back to the usual eye line
      this.settle -= dt; p.pitch += (-0.18 - p.pitch) * (1 - Math.exp(-Math.min(dt, 0.25) * 3));
      if (this.input.lookDX || this.input.lookDY) this.settle = 0;
      else if (this.settle <= 0) p.pitch = -0.18; // whatever the frame rate, it ends at the usual eye line
    }
    if (this.orbit) { const o = this.orbit; this.camera.position.set(o.x + Math.sin(o.a) * o.r, o.y + o.h, o.z + Math.cos(o.a) * o.r); this.camera.lookAt(o.x, o.y + o.h * 0.55, o.z); }
    if (this.cut) {
      const c = this.cut, cam = this.camera as THREE.PerspectiveCamera;
      if (c.fov && c.fov0 === undefined) { c.fov0 = cam.fov; cam.fov = c.fov; cam.updateProjectionMatrix(); }
      cam.position.copy(c.from); cam.lookAt(c.to);
      if ((c.t -= dt) <= 0) { if (c.fov0 !== undefined) { cam.fov = c.fov0; cam.updateProjectionMatrix(); } this.cut = null; }
    }
    if (this.cut || this.orbit) p.lensShow(); // (the held shot is not at his head)
    s.update(dt, time, this.camera);
    this.crowdSteps(dt);
    // falling off the ice costs nothing but the walk back
    if (p.pos.y < -30) { p.spawn(s.spawn.x, s.spawn.z, 0); this.ui.toast(t('away.fell')); }
    // the nearest one, not the first in the list: beside Mir, E talks to Mir even with a friend a step further off
    const dist = (k: { pos: THREE.Vector3 }) => Math.hypot(k.pos.x - p.pos.x, k.pos.z - p.pos.z);
    // a job on the list in reach comes before a passer-by's small talk (by the chai stall, E answered the chaiwala's
    // joke instead of Skyvra: "random people are talking")
    const inReach = s.tasks.filter((k) => this.open(k) && dist(k) < k.radius && Math.abs(k.pos.y - p.pos.y) < 3).sort((x, y) => dist(x) - dist(y));
    const near = inReach.find((k) => !k.optional) ?? inReach[0];
    this.ui.setPrompt(near && !this.busy ? near.label : null);
    if (near && !this.busy && canMove && this.input.act('interact')) this.finish(near);
  }

  private stepAcc = new Map<object, number>();
  /** Passers-by near the camera are heard walking: their own steps, placed where they are. */
  private crowdSteps(dt: number) {
    const people = (this.stage as { people?: { pos: THREE.Vector3; walk?: { speed: number }; fig: { root: THREE.Object3D } }[] } | null)?.people;
    if (!people || this.location !== 'city') return;
    const c = this.camera.position;
    for (const q of people) {
      if (!q.walk || !q.fig.root.visible) continue;
      const d = Math.hypot(q.pos.x - c.x, q.pos.z - c.z);
      if (d > 10) { this.stepAcc.delete(q); continue; }
      const acc = (this.stepAcc.get(q) ?? Math.random()) + q.walk.speed * dt, stride = 0.6 + 0.22 * q.walk.speed;
      if (acc >= stride) { audio.step('stone', 0.22, { x: q.pos.x, y: q.pos.y + 0.05, z: q.pos.z }); this.stepAcc.set(q, acc - stride); } else this.stepAcc.set(q, acc);
    }
  }

  /** In the city a job is walked up to first: to arm's length, facing it (it was done from where E was pressed, up to
   *  1.8 m off, the hands reaching into the air). */
  private approach: { k: AwayTask; t: number } | null = null;
  private walkUp(dt: number, p: Player) {
    const a = this.approach!, k = a.k, to = k.stand ?? k.pos, d = Math.hypot(to.x - p.pos.x, to.z - p.pos.z);
    const want = Math.atan2(-(to.x - p.pos.x), -(to.z - p.pos.z));
    a.t += dt;
    // a job with its own spot: walked to within a step, then the last few centimetres eased in (no key held), so he
    // stands where its hands reach the thing and not wherever E was pressed
    const reach = k.id.startsWith('talk.') ? 1.1 : k.stand ? 0.3 : 0.62;
    const go = d > reach && a.t < 3.5;
    if (go) p.yaw += Math.atan2(Math.sin(want - p.yaw), Math.cos(want - p.yaw)) * Math.min(1, dt * 8);
    this.input.hold('KeyW', go);
    if (go) return;
    this.input.hold('KeyW', false);
    if (k.stand && d > 0.02 && a.t < 4.2) { const s = Math.min(1, dt * 9); p.pos.x += (to.x - p.pos.x) * s; p.pos.z += (to.z - p.pos.z) * s; return; }
    this.approach = null; this.finishNow(k);
  }

  private finish(k: AwayTask) {
    this.busy = true;
    const p = this.player;
    if (this.location === 'city' && p && Math.hypot((k.stand ?? k.pos).x - p.pos.x, (k.stand ?? k.pos).z - p.pos.z) > (k.id.startsWith('talk.') ? 1.2 : k.stand ? 0.02 : 0.75)) { this.approach = { k, t: 0 }; return; }
    this.finishNow(k);
  }

  /** A job's moves of the hands, one after another (AwayTask.steps), and the hand probe of the last one (tests). */
  private script: { k: AwayTask; i: number; t: number; dur: number; contact: boolean } | null = null;
  /** Per frame of the last job done by steps: the palm's distance from each step's touch point, and how deep any part of
   *  the hand went into the job's prop (tools/city_layout.py reads it: the owner, 2026-11-29, "the hand placement is
   *  improper while doing the task at the shop"). */
  handLog: { id: string; frames: number; steps: { kind: string; touch: number | null; near: number; pen: number; from?: number[]; goal?: number[] | null; wrist?: number[]; palm?: number[] }[] } | null = null;
  /** A job's moves are still playing (tests). */
  get scripting() { return !!this.script; }
  private startStep(p: Player, k: AwayTask, i: number) {
    const s = k.steps![i];
    s.start?.();
    // a reach is made with the right hand: he turns so the thing is in front of his right shoulder, not his middle (a
    // standing arm reaches about 0.45 m from the shoulder; turned square to it the hand stopped short, city_layout)
    let face: THREE.Vector3 | null = s.at ? null : s.face ?? k.face ?? null;
    if (s.at && (s.kind === 'use' || s.kind === 'open')) { const d = new THREE.Vector3(s.at.x - p.pos.x, 0, s.at.z - p.pos.z); const L = d.length(); if (L > 0.05) { d.divideScalar(L); face = s.at.clone().add(new THREE.Vector3(-d.z, 0, d.x).multiplyScalar(-0.17)); } }
    const m = p.model, tp = s.touch ?? s.at;
    // (held still from a run as the job starts: the stride ends here, not over half a second with a foot up)
    if (i === 0) m.stopGait();
    if (s.palm && tp) {
      // the hand laid on the thing by the rig's hold, not a task's reach: the hand turned so its palm faces the thing and
      // its fingers lie along it, the wrist where that puts the palm's skin on the touch point. A reach moved only the
      // wrist (it came within 2 cm of its goal) and left the hand turned as the arm had it: the palm 5 to 11 cm off the
      // thing (city_layout, GPU take after3; the owner: "the hand placement is improper while doing the task at the shop")
      const n = s.palm.clone().normalize(), f = (s.fingers?.clone() ?? new THREE.Vector3(tp.x - p.pos.x, 0, tp.z - p.pos.z)).normalize();
      f.addScaledVector(n, -f.dot(n)); if (f.lengthSq() < 1e-6) f.set(0, 1, 0); f.normalize();
      // (graspWrist puts the palm's skin `radius` short of `at` along the palm's way: 2 cm for a flat hand)
      m.setHold({ R: { at: tp.clone().addScaledVector(n, s.radius ?? 0.02), fingers: f, palm: n, grasp: true, radius: s.radius } });
      // a flat hand lies flat (a hold with no radius closes the authored grip, the fingertips into the counter)
      m.setGrip('R', s.radius === undefined ? { shape: 'open', amount: 0.6 } : null);
      m.setLookTarget(tp);
      // the free left arm hangs at his side, the forearm a little forward, while the right hand lies on the thing (the
      // standing pose's lean held it out at his hip; a second hold on the counter pulled the right palm 4 to 5 cm off it,
      // city_layout, taskanim6)
      m.setLimbs(JOB_REST); this.restL = true;
      if (m.task) m.stopTask();
      p.faceTo(face);
    } else {
      m.setHold(null); m.setGrip('R', null); m.setLookTarget(null); this.restOff(p);
      p.act(s.kind, s.at ?? null, s.secs, s.prop, face);
    }
    // (its length as character.ts's doTask gives it: asked as the move before ends, it is queued behind it)
    const dur = s.secs ?? STEP_SECS[s.kind] ?? 1.5;
    // the next move starts as this one ends: the hands go on from where they are, and he does not walk off between them
    let rest = 0; for (let j = i; j < k.steps!.length; j++) rest += j === i ? dur : k.steps![j].secs ?? STEP_SECS[k.steps![j].kind] ?? 1.5;
    p.holdStill(rest);
    this.script = { k, i, t: 0, dur, contact: false };
    const r3 = (v: THREE.Vector3) => [+v.x.toFixed(3), +v.y.toFixed(3), +v.z.toFixed(3)];
    this.handLog?.steps.push({ kind: s.kind, touch: s.touch || s.at ? 9 : null, near: 9, pen: 0, from: [...r3(p.pos), +p.facing.toFixed(3)], goal: s.at ? r3(s.at) : null });
  }
  private runScript(dt: number, p: Player) {
    const sc = this.script!, k = sc.k, s = k.steps![sc.i];
    sc.t += dt;
    const f = Math.max(0, sc.t) / sc.dur;
    if (!sc.contact && s.contactAt !== undefined && f >= s.contactAt) { sc.contact = true; s.contact?.(p.model.root.getObjectByName('handR')); }
    this.probeHands(p, k, s);
    if (f < 0.97) return;
    // the next one is queued behind this one's last moment, so its own clock starts when this one ends
    if (sc.i + 1 < k.steps!.length) { const lag = Math.max(0, sc.dur - sc.t); this.startStep(p, k, sc.i + 1); this.script!.t = -lag; }
    else { this.script = null; this.letGo(p); }
  }
  /** The hand off the thing it was laid on (a job's hold), the fingers and the eyes given back. */
  private letGo(p: Player) { p.model.setHold(null); p.model.setGrip('R', null); p.model.setLookTarget(null); this.restOff(p); }
  /** The left arm's rest during a laid hand (JOB_REST) given back to the clip. */
  private restL = false;
  private restOff(p: Player) { if (this.restL) { p.model.setLimbs(null); this.restL = false; } }
  private probeHands(p: Player, k: AwayTask, s: NonNullable<AwayTask['steps']>[number]) {
    const L = this.handLog, row = L?.steps[L.steps.length - 1]; if (!L || !row) return;
    L.frames++;
    const r = p.model.root; r.updateWorldMatrix(true, true);
    const pt = (n: string) => r.getObjectByName(n)?.getWorldPosition(new THREE.Vector3()) ?? null;
    const h = pt('handR'), f1 = pt('finger3_1R'), f3 = pt('finger3_3R') ?? pt('finger3_2R');
    if (!h || !f1) return;
    // the palm's skin: its middle on the bones' line (0.6 of the way from the wrist to the middle finger's root), then
    // out to the skin along the way the palm faces (the hand's own -y, square to the fingers: what the hold turns),
    // 0.16 of that length (graspWrist's own thickness)
    const hb = r.getObjectByName('handR')!, fd = f1.clone().sub(h), pl = fd.length(); fd.normalize();
    const pn = new THREE.Vector3(0, -1, 0).applyQuaternion(hb.getWorldQuaternion(new THREE.Quaternion())); pn.addScaledVector(fd, -pn.dot(fd)).normalize();
    const palm = h.clone().lerp(f1, 0.6).addScaledVector(pn, pl * 0.16), touch = s.touch ?? s.at;
    if (touch && row.touch !== null) { const d = palm.distanceTo(touch); row.touch = Math.min(row.touch, d); if ((s.contactAt === undefined || Math.abs(this.script!.t / this.script!.dur - (s.contactAt ?? 0.5)) < 0.12) && d < row.near) { row.near = d; row.wrist = [+h.x.toFixed(3), +h.y.toFixed(3), +h.z.toFixed(3)]; row.palm = [+palm.x.toFixed(3), +palm.y.toFixed(3), +palm.z.toFixed(3)]; } }
    const b = k.prop?.solid ?? k.prop?.box; if (!b) return;
    // how far inside the prop's box a point is (0 outside); the left hand too, whatever it is doing
    const inside = (q: THREE.Vector3 | null) => !q || !b.containsPoint(q) ? 0 : Math.min(q.x - b.min.x, b.max.x - q.x, q.y - b.min.y, b.max.y - q.y, q.z - b.min.z, b.max.z - q.z);
    row.pen = Math.max(row.pen, inside(palm), inside(f3), inside(h), inside(pt('handL')), inside(pt('finger3_1L')));
  }

  private finishNow(k: AwayTask) {
    if (k.steps?.length && this.player) {
      // a job done at its own thing: the moves of the hands one after another, the camera on the hands for the first
      const p = this.player; this.handLog = { id: k.id, frames: 0, steps: [] };
      this.startStep(p, k, 0);
      const first = k.steps.find((s) => s.at)?.at;
      if (first) {
        const pp = p.pos, f = new THREE.Vector3(first.x - pp.x, 0, first.z - pp.z).normalize(), side = new THREE.Vector3(f.z, 0, -f.x);
        // (the owner, 2026-11-29: "most of the tasks look more like he is masturbating". The held shot was from his LEFT
        // first (side is his left), so the working right hand was behind his body and the idle left one hung in front
        // of his hips; it looked at the middle of him at belt height (max(hips, the thing)), the frame all hips, and it
        // let go after 2.4 s, mid-move, to a follow camera still squeezed into his head. Now: from his right, the hand
        // side, a little ahead of his shoulder so the hand on the thing is seen clear of his body; aimed between his
        // chest and the thing, so his head, arm and the thing are all in it; held for the whole job.)
        const mid = new THREE.Vector3(pp.x + (first.x - pp.x) * 0.6, Math.max(pp.y + 1.25, (pp.y + 1.45 + first.y) / 2), pp.z + (first.z - pp.z) * 0.6);
        const secs = Math.min(6, k.steps.reduce((a, s) => a + (s.secs ?? STEP_SECS[s.kind] ?? 1.5), 0) + 0.3);
        // from whichever place has room, his right first: beside him, then behind his right shoulder (the pack: the fridge
        // stands at his right, and the shot fell back to his left, the hands hidden again: GPU take after9), then the left
        for (const [sk, bk] of [[-1.7, -0.35], [-1.2, -1.2], [-0.6, -1.7], [1.7, -0.35], [1.2, -1.2]]) {
          const from = mid.clone().addScaledVector(side, sk).addScaledVector(f, bk).setY(pp.y + 1.85);
          if ((this.stage?.clearance?.(pp.x, pp.z, from.x, from.z) ?? 1) > 0.95) { this.cut = { from, to: mid, t: secs, fov: 46 }; break; }
        }
      }
      const base0 = k.id.replace(/[_\-.]?\d+$/, ''), fx0: Record<string, [string, number, number]> = { paratha: ['eat', 0.55, 1.4], pack: ['zip', 0.5, 3.1], phone: ['type', 0.35, 1.6], parcel: ['door_open', 0.45, 1.6], chai: ['drink', 0.5, 1.6], tram: ['hatch_close', 0.4, 0.5], ring: ['splash', 0.3, 0.3] };
      const f0 = fx0[base0]; if (f0) audio.sample(f0[0], f0[1], { delay: f0[2] });
      if (base0 === 'paratha') audio.tone(1175, 0.12, 'sine', 0.05, 0.1); // the tablet rings
      k.run?.();
      const go0 = () => {
        if (this.location === 'city' && !k.optional) { this.ui.toast(t('city.tick', { task: k.label })); audio.tone(988, 0.09, 'sine', 0.07); audio.tone(1319, 0.16, 'sine', 0.06, 0.09); }
        this.done.add(k.id); this.busy = false;
        if (this.stage!.tasks.every((x) => x.optional || this.done.has(x.id))) this.closing();
      };
      if (this.onTask) this.onTask(k.id, go0); else go0();
      return;
    }
    // the hands do the job: eat, pack, take the phone, open the locker, drink the chai, hold the tram door...
    const base = k.id.startsWith('talk.') ? 'talk' : k.id.replace(/[_\-.]?\d+$/, '');
    const job: Record<string, TaskKind> = { paratha: 'eat', pack: 'carry', phone: 'phone', parcel: 'open', chai: 'drink', tram: 'open', ring: 'pickup',
      splint: 'fix', shoulder: 'use', bind: 'fix', strap: 'fix', ribs: 'use', ice: 'fix', cracker: 'use', dish: 'use', plate: 'pickup', weld: 'fix', lichen: 'plant', suture: 'fix', burst: 'use', break: 'fix', ember: 'use', patch: 'fix', relay: 'use' };
    const kind = job[base];
    if (kind && this.player) {
      const at = kind === 'eat' || kind === 'carry' ? null : k.pos.clone().setY(Math.max(k.pos.y, this.player.pos.y) + (kind === 'open' ? 1.15 : kind === 'use' ? 0.95 : 0));
      this.player.act(kind, at);
      // the city: a short framing on the hands and the thing, from his side, while the job is done
      if (this.location === 'city' && at && !k.id.startsWith('talk.')) {
        const pp = this.player.pos, f = new THREE.Vector3(at.x - pp.x, 0, at.z - pp.z).normalize(), side = new THREE.Vector3(f.z, 0, -f.x);
        const mid = new THREE.Vector3((pp.x + at.x) / 2, Math.max(pp.y + 1.15, at.y), (pp.z + at.z) / 2);
        const from = mid.clone().addScaledVector(side, 1.7).addScaledVector(f, -0.6).setY(pp.y + 1.75);
        if ((this.stage?.clearance?.(pp.x, pp.z, from.x, from.z) ?? 1) > 0.8) this.cut = { from, to: mid, t: 2.2, fov: 42 };
      }
      // and they are heard: a chew, a zip, a door, a locker
      const fx: Record<string, [string, number, number]> = { paratha: ['eat', 0.55, 0.6], pack: ['zip', 0.5, 0.4], phone: ['type', 0.35, 0.3], parcel: ['door_open', 0.45, 0.3], chai: ['drink', 0.5, 0.6], tram: ['hatch_close', 0.4, 0.5], ring: ['splash', 0.3, 0.3], weld: ['field', 0.4, 0.2], ice: ['stone', 0.5, 0.3], break: ['stone', 0.6, 0.3], plate: ['metal', 0.45, 0.4], patch: ['cloth', 0.45, 0.3] };
      const f = fx[base]; if (f) audio.sample(f[0], f[1], { delay: f[2] });
    }
    k.run?.();
    // first aid on their own body: it hurts, and then it is better
    const aid = FIRST_AID[k.id];
    if (aid && aid.who === this.who && this.injuries) { this.injuries.treat(aid.part); audio.humanInner('grunt', 0.55, aid.who === 'strong' || aid.who === 'builder' ? 0.85 : 1.15); }
    const go = () => {
      if (this.location === 'city' && !k.optional) { this.ui.toast(t('city.tick', { task: k.label })); audio.tone(988, 0.09, 'sine', 0.07); audio.tone(1319, 0.16, 'sine', 0.06, 0.09); }
      this.done.add(k.id); this.busy = false;
      if (this.stage!.tasks.every((x) => x.optional || this.done.has(x.id))) this.closing();
    };
    if (this.onTask) this.onTask(k.id, go); else go();
  }

  /** A person on the stage answers the player: they face the player and talk for as long as the line lasts. */
  talk(id: string, seconds: number) {
    if (this.stage && this.player) this.stage.talk?.(id, seconds, this.player.model.root.position);
  }

  /** Every task done: the stage's closing scene if it has one (letterboxed, skippable), then away. */
  private closing() {
    const s = this.stage;
    if (!s?.outro || !this.player) { this.leave(); return; }
    this.busy = true; this.outroFade = false;
    this.input.enabled = false;
    // the closing scene opens on a new place: a short dip through black, never a jump cut out of play
    this.ui.fade('black', 1, 0.35);
    setTimeout(() => {
      if (this.stage !== s || !this.player) return;
      this.onOutro?.(true);
      // whoever takes over after it fades in on their own (the prologue keeps the black for the orbit card)
      s.outro!.start(this.player.model, () => { this.onOutro?.(false); this.input.enabled = true; this.busy = false; if (!this.keepBlack) this.ui.fade('black', 0, 0.6); this.leave(); });
      this.ui.fade('black', 0, 0.7);
    }, 400);
  }
  /** Main shows the letterbox and the Skip button while a closing scene plays. */
  onOutro: ((on: boolean) => void) | null = null;
  private outroFade = false;
  get outroOn() { return !!this.stage?.outro?.active || !!this.arrival?.active; }
  /** The prologue keeps the black after the closing scene: the orbit card comes next, not this world. */
  keepBlack = false;
  /** Skip: a quick fade to black first, so the cut never shows the world behind the stage. */
  skipOutro() {
    if (this.arrival?.active) {
      if (this.skipping) return;
      this.skipping = true; this.ui.fade('black', 1, 0.25);
      setTimeout(() => { this.skipping = false; this.arrival?.skip(); this.ui.fade('black', 0, 0.5); }, 280);
      return;
    }
    const o = this.stage?.outro;
    if (!o?.active || this.skipping) return;
    this.skipping = true; this.outroFade = true;
    this.ui.fade('black', 1, 0.3);
    setTimeout(() => { this.skipping = false; o.skip(); }, 340);
  }
  private skipping = false;
  /** Test hook (cutscene_qa, recordings): every task done at once, so the closing scene plays now. */
  debugOutro() { if (this.stage) { for (const k of this.stage.tasks) if (!k.optional) this.done.add(k.id); this.closing(); } }

  leave() {
    this.pose = null; if (this.script && this.player) this.letGo(this.player); this.script = null;
    if (this.arrival?.active) this.arrival.skip();
    if (this.injuries) { this.injuries.write(this.wounds); this.injuries.quiet(); this.injuries = null; }
    const s = this.stage;
    if (s && this.player) { s.scene.remove(this.player.model.root); disposeTree(this.player.model.root); }
    if (s) dropStage(s);
    this.stage = null; this.player = null; this.active = false; this.who = null;
    this.ui.setPrompt(null);
    this.show(null);
    // the press that finished the last task belongs to this stage, not to whoever stands near Zenvik
    this.input.endFrame();
    this.input.capture = null;
    this.quiet = 0.6;
    const d = this.onDone; this.onDone = null; d?.();
  }
}

/** A stage's own teardown, then everything its scene still holds on the GPU (only the city had a teardown, and it
 *  freed only its geometries: every visit to a place left the last one behind). */
function dropStage(s: { scene: THREE.Scene; dispose?: () => void }) {
  s.dispose?.();
  disposeTree(s.scene);
}
