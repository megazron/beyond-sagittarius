import * as THREE from 'three';
import { t } from '../i18n';
import { audio } from '../core/audio';
import { cover, type Beat, type Shot, type Who } from '../cinematic/cutscene';
import type { Character, CrewPose } from '../characters/character';
import type { SaveData } from '../core/save';
import type { Action } from './story';
import { LAKE } from '../world/heightfield';
import { buildGlint, buildProp, flicker } from '../world/finds';
import { voice } from '../core/voice';
import { MYSTERY, mysteryLoaded, type MyBeat, type MyFind } from './branch/mystery';
import { findsOpen, hookBeats, hookFor, hookOwe, hookPlayed, hooksOwed, pickFind } from './mystery';

/**
 * Plays the short beat at the end of each level (and the one after the wake), and keeps the small things off the path in
 * the world. Order at a level's end: banner and save, the Vault or a memory if the level has one, then this beat, then
 * the next person's story if one is due, then the next level's first scene. While a beat is due the game holds the
 * episodes' scenes and the roster (`holding`), and the next level's own start (`queue(n, then)`).
 * A beat is due for a level completed in this session. It waits for a safe moment (no fight, nothing hostile close, no
 * scene, no panel) and then plays; it is never dropped. Something hostile hanging about near him is sent off after a few
 * seconds; if the wait still runs long the next level goes on and the beat stays owed (`hookdue-N` in the save), offered
 * again at the next safe moment, also after a Continue.
 * The things a beat looks at that belong in the world (prints, marks, a cut bank) are put there when their level starts,
 * so the player can come across them first; the beat then takes him to them if he is far off. Things seen only in the
 * moment (a figure, lights, the dream) appear with the beat.
 */
export interface MysteryHost {
  world: { scene: THREE.Scene; layout: { camp: THREE.Vector3; ridge: THREE.Vector3 }; terrain: { height(x: number, z: number): number }; forest: { blocks(x: number, z: number, r: number, y?: number): boolean } };
  player: { pos: THREE.Vector3; model: Character; yaw?: number; facing?: number; spawn(x: number, z: number, yaw: number): void };
  ui: { toast(s: string): void; say(key: string, who: string | undefined, sec?: number): void; modalOpen(): boolean; deviceLines(lines: string[] | null, small?: boolean): void };
  save: SaveData;
  mode: string;
  playScene(beats: Beat[], then?: () => void): void;
  persist(): void;
  actorsNow(): Record<string, Character>;
  storyBusy(): boolean;
  fighting(): boolean;
  /** A fight is on (an encounter), not just something hostile about. */
  inFight(): boolean;
  /** Something hostile hangs about near him and the story is waiting: send it off. */
  calm(): void;
}

/**
 * Where a level's beat things lie from the start of that level: near the camp (angle and metres from the fire) or on the
 * lake's shore. Placed while the level is being played and the next, then gone.
 */
const FIXED: Record<number, { kind: string; near: 'camp' | 'lakeShore'; a: number; r: number }> = {
  2: { kind: 'smallstack', near: 'camp', a: 0.9, r: 6.5 },
  3: { kind: 'chip', near: 'camp', a: 3.8, r: 8 },
  6: { kind: 'trunkmarks', near: 'camp', a: 5.0, r: 10 },
  7: { kind: 'dotrings', near: 'camp', a: 0, r: 0 },
  10: { kind: 'panelA', near: 'camp', a: 2.6, r: 14 },
  11: { kind: 'stakecord', near: 'camp', a: 4.4, r: 9 },
  13: { kind: 'rockmark', near: 'camp', a: 1.7, r: 12 },
  15: { kind: 'bankcut', near: 'lakeShore', a: -0.6, r: 0 },
  20: { kind: 'groundline', near: 'camp', a: 3.3, r: 9 },
};

const VAULT_LEVELS = [3, 5, 7, 10, 14, 21];
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

export class MysteryPlay {
  private due: { n: number; wait: number; age: number; held: number; then?: () => void; force?: boolean; owed?: boolean } | null = null;
  /** Props put in the world at their level's start (FIXED), by kind. */
  private fixed: Record<string, THREE.Group> = {};
  private fixedKey = '';
  private props = new THREE.Group();
  private placed: Record<string, THREE.Group> = {};
  private finds: Record<string, { g: THREE.Group; glint: THREE.Sprite; f: MyFind }> = {};
  private wakeFrom: THREE.Vector3 | null = null;
  private findsKey = '';
  /** Set by main.ts: something outside the game holds the beat (the Vault or a memory still to come, a pause, the title). */
  blocked: (n: number) => boolean = () => false;
  playing = false;

  constructor(private h: MysteryHost) { this.props.name = 'mystery'; }

  /** A beat is due for the level just completed: the next level's first scene and the roster wait for it (an owed beat
   *  that already let the next level go holds nothing). */
  get holding() { return (!!this.due && !this.due.owed) || this.playing; }
  /** What the beat is waiting on (tests, __bs.mystery.why). */
  waitingOn = '';

  /** Level n is complete (game.checkLevel): queue its beat; `then` (the next level's start) runs after it. */
  queue(n: number, then?: () => void): boolean {
    const s = this.h.save;
    if (!mysteryLoaded() || !hookFor(n, s)) return false;
    // a beat already owed (an earlier level's) is passed to this one's turn: the newer one first, the older straight after
    if (this.due && this.due.owed && !this.playing) this.due = null;
    this.due = { n, wait: 5.6, age: 0, held: 0, then };
    hookOwe(n, s); this.h.persist();
    return true;
  }
  /** Cheat checkpoints and tests: play level n's beat now, whether or not it has played. */
  force(n: number) { if (n === 19) { console.warn('level 19 closes on its own stage: play the wall to its end'); delete this.h.save.flags['hook-19']; return; } delete this.h.save.flags[`hook-${n}`]; this.due = { n, wait: 1.5, age: 0, held: 0, force: true }; }

  update(dt: number) {
    const s = this.h.save;
    if (!s || !mysteryLoaded()) return;
    this.syncFinds();
    this.syncFixed();
    this.tickGlints(dt);
    // after the wake: on his first steps once he has control and the first prompts are done
    if (!this.due && !this.playing && !s.flags['hook-0'] && !s.replay && s.level === 1 && !s.completed.length && this.h.mode === 'play' && s.flags.tutorialDone) {
      const p = this.h.player.pos;
      this.wakeFrom ??= p.clone();
      if (p.distanceTo(this.wakeFrom) > 2.5) { this.due = { n: 0, wait: 0.8, age: 0, held: 0 }; hookOwe(0, s); }
    }
    // a beat owed from before (it had to wait, or the game was left while it was due): offered again, oldest first
    if (!this.due && !this.playing) { const o = hooksOwed(s).find((n) => n !== 19 && hookFor(n, s)); if (o !== undefined) this.due = { n: o, wait: 3, age: 0, held: 0, owed: true }; }
    const d = this.due;
    if (!d || this.playing) return;
    d.age += dt;
    const modal = this.h.ui.modalOpen(), story = this.h.storyBusy(), fight = this.h.fighting(), outside = this.blocked(d.n);
    const free = this.h.mode === 'play' && !modal && !story && !fight && !outside;
    this.waitingOn = free ? '' : this.h.mode !== 'play' ? `mode ${this.h.mode}` : modal ? 'panel' : story ? 'story' : fight ? (this.h.inFight() ? 'fight' : 'threat') : 'outside';
    if (!free) {
      d.held += dt;
      // something hostile hanging about (not a fight): after a few seconds it loses interest and goes (GPU take: a threat
      // near a house held a beat until it was given up)
      if (fight && !this.h.inFight() && d.held > 6) { this.h.calm(); d.held = 0; }
      // a long wait on anything but the level's own Vault or memory: the next level goes on and the beat stays owed, to
      // play at the next safe moment
      if (d.then && d.age > 45 && !(VAULT_LEVELS.includes(d.n) && outside)) { const go = d.then; d.then = undefined; d.owed = true; go(); }
      // two calm seconds before it starts, every time it was held
      d.wait = Math.max(d.wait, 2);
      return;
    }
    d.held = 0;
    d.wait -= dt;
    if (d.wait <= 0) this.play(d.n);
  }

  private drop() {
    const d = this.due!; this.due = null;
    this.h.persist();
    d.then?.();
  }

  private play(n: number) {
    const s = this.h.save, hook = MYSTERY?.hooks.find((x) => x.level === n);
    const d = this.due!;
    if (!hook) { this.drop(); return; }
    this.playing = true; this.lastProp = undefined; this.fires = -1;
    this.stand(n);
    // empty hands for the beat: a carried spear crossed every close-up of his face (GPU take r1)
    const held = this.h.player.model.handR.children.filter((c) => c.visible); held.forEach((c) => { c.visible = false; });
    const beats = hookBeats(hook, s).map((b) => this.beat(b));
    // marked as it starts: a skip, a quit or a reload never brings it back
    hookPlayed(n, s); this.h.persist();
    this.h.playScene(beats, () => {
      this.playing = false; this.due = null;
      held.forEach((c) => { c.visible = true; });
      this.cleanup();
      document.body.classList.remove('my-dream');
      this.fixedKey = ''; // the level's own things stay through the next level, then go (syncFixed)
      const clue = MYSTERY?.clues.find((c) => 'hook' in c.from && c.from.hook === n);
      if (clue) window.setTimeout(() => this.h.ui.toast(n === 0 ? t('my.ui.ledger') : t('my.ui.found', { t: t(clue.title) })), 600);
      d.then?.();
    });
  }

  // ------------------------------------------------------------------ shots and props
  private fwd() { const m = this.h.player.model.root; return V(Math.sin(m.rotation.y), 0, Math.cos(m.rotation.y)); }
  private head() { return this.h.player.model.root.position.clone().add(V(0, 1.6, 0)); }
  private ground(x: number, z: number) { return V(x, this.h.world.terrain.height(x, z), z); }
  /** A spot on open ground near p (not inside a trunk). */
  private open(p: THREE.Vector3) {
    const F = this.h.world.forest;
    for (let r = 0; r < 6; r += 0.5) for (let a = 0; a < 6.28; a += 0.8) { const x = p.x + Math.cos(a) * r, z = p.z + Math.sin(a) * r; if (!F.blocks(x, z, 0.6)) return this.ground(x, z); if (r === 0) break; }
    return this.ground(p.x, p.z);
  }

  private place(kind: string): THREE.Group {
    if (this.placed[kind]) return this.placed[kind];
    if (this.fixed[kind]) return this.fixed[kind];
    const g = buildProp(kind), p = this.h.player.model.root.position, f = this.fwd(), r = V(f.z, 0, -f.x);
    const at = (v: THREE.Vector3) => { g.position.copy(v); };
    switch (kind) {
      case 'tallform': {
        const c = V(LAKE.x, 0, LAKE.z), d = c.clone().sub(p).setY(0), far = d.length() < 160;
        at(far ? this.open(c.clone().addScaledVector(d.normalize(), LAKE.r + 4)) : this.open(p.clone().addScaledVector(f, 45)));
        g.lookAt(p.x, g.position.y, p.z);
        break;
      }
      case 'glowpoint': { const R = this.h.world.layout.ridge; at(R.clone().add(V(0, 4, 0))); break; }
      case 'glowfield': {
        // the row on the far side of the lake (he stands on the near shore, see stand()), spread along that shore so each is
        // its own light; the last one up on the ridge. The group sits at the row's middle, so a shot aimed at the prop frames
        // them (it aimed at the world's origin before: the lights were specks off-frame)
        const c = V(LAKE.x, 0, LAKE.z), u = p.clone().sub(c).setY(0).normalize();
        const mid = c.clone().addScaledVector(u, -(LAKE.r + 3));
        at(V(mid.x, this.h.world.terrain.height(mid.x, mid.z), mid.z));
        g.children.forEach((o, i) => {
          if (i === 11) {
            // up on the high ground beyond the far shore, in sight over the water (the story's ridge was behind trees from the
            // shore: the long lens saw a dark wood, GPU take MYST2 a): the highest open point 30 to 140 m out past the row
            let best = mid.clone(), bh = -Infinity;
            for (let r = 30; r <= 140; r += 10) for (const a of [-0.25, -0.12, 0, 0.12, 0.25]) {
              const q = mid.clone().addScaledVector(u.clone().applyAxisAngle(V(0, 1, 0), a), -r), h = this.h.world.terrain.height(q.x, q.z);
              if (h > bh && !this.h.world.forest.blocks(q.x, q.z, 1.5)) { bh = h; best = q.setY(h); }
            }
            o.position.set(best.x - g.position.x, best.y + 0.1 - g.position.y, best.z - g.position.z); return;
          }
          const a = (i - 5) * 0.085 + Math.sin(i * 2.3) * 0.02, q = c.clone().addScaledVector(u.clone().applyAxisAngle(V(0, 1, 0), a), -(LAKE.r + 2.5 + (i % 3) * 1.5));
          const y = Math.max(this.h.world.terrain.height(q.x, q.z), this.waterY());
          o.position.set(q.x - g.position.x, y + 0.05 - g.position.y, q.z - g.position.z);
        });
        break;
      }
      case 'dotrings': { const c = this.h.world.layout.camp; at(c.distanceTo(p) < 20 ? this.ground(c.x, c.z) : this.ground(p.x, p.z)); this.settle(g); break; }
      case 'trunkmarks': at(this.open(p.clone().addScaledVector(f, 2.4).addScaledVector(r, 0.8))); g.lookAt(p.x, g.position.y, p.z); break;
      case 'skyform': {
        // over the lake when it is near (open sky: aimed past trees, the lens was pulled up the line towards it and saw it
        // end-on from under it, GPU take MYST2 a); broadside to him
        const c = V(LAKE.x, p.y, LAKE.z), d = c.distanceTo(p) < 500 ? c.sub(p).setY(0).normalize() : f.clone();
        at(p.clone().addScaledVector(d, 170).add(V(0, 70, 0))); g.lookAt(p.x, g.position.y, p.z); g.rotateY(Math.PI / 2);
        this.skyDir = d;
        break;
      }
      case 'groundline': at(this.ground(p.x + r.x * 3, p.z + r.z * 3)); g.lookAt(g.position.clone().add(f)); g.position.y -= 0.02; break;
      case 'rockmark': case 'bankcut': at(this.ground(p.x + f.x * 1.3, p.z + f.z * 1.3)); g.lookAt(p.x, g.position.y, p.z); break;
      case 'cardB': at(p.clone().addScaledVector(f, 0.32).add(V(0, 1.05, 0))); g.lookAt(this.head()); g.rotateX(-Math.PI / 2); break;
      default: at(this.ground(p.x + f.x * 1.0, p.z + f.z * 1.0)); g.rotation.y = Math.atan2(f.x, f.z);
    }
    if (!this.props.parent) this.h.world.scene.add(this.props);
    this.props.add(g); g.updateMatrixWorld(true);
    return (this.placed[kind] = g);
  }
  private cleanup() { for (const k in this.placed) { this.props.remove(this.placed[k]); } this.placed = {}; }
  private propAt(kind?: string) { const g = kind ? this.placed[kind] ?? this.fixed[kind] : Object.values(this.placed)[0]; return g ? g.getWorldPosition(V()) : null; }
  /** The lake's surface height (world/water.ts: sea level, y 0): fires at its edge sit on the water, not under it. */
  private waterY() { return 0; }
  /** Each child of a ground-hugging prop (the prints) set on the ground where it lies. */
  private settle(g: THREE.Group) {
    const T = this.h.world.terrain, w = V();
    g.updateMatrixWorld(true);
    for (const o of g.children) { o.getWorldPosition(w); o.position.y = T.height(w.x, w.z) - g.position.y + 0.012; }
    g.updateMatrixWorld(true);
  }

  // ------------------------------------------------------------------ the level's own things, from its start
  private fixedSpot(f: { near: 'camp' | 'lakeShore'; a: number; r: number }): THREE.Vector3 {
    const L = this.h.world.layout;
    if (f.near === 'lakeShore') {
      const c = V(LAKE.x, 0, LAKE.z), d = L.camp.clone().sub(c).setY(0).normalize().applyAxisAngle(V(0, 1, 0), f.a);
      return this.open(c.clone().addScaledVector(d, LAKE.r + 2.5));
    }
    if (!f.r) return this.ground(L.camp.x, L.camp.z);
    return this.open(L.camp.clone().add(V(Math.cos(f.a) * f.r, 0, Math.sin(f.a) * f.r)));
  }
  private syncFixed() {
    const s = this.h.save, lv = s.level, due = this.due?.n ?? -1, key = `${lv}|${due}|${this.playing ? 1 : 0}`;
    if (key === this.fixedKey) return;
    this.fixedKey = key;
    const want = new Set<string>();
    if (!s.replay) for (const k in FIXED) { const n = Number(k); if (lv === n || lv === n + 1 || due === n) want.add(FIXED[n].kind); }
    for (const k in this.fixed) if (!want.has(k)) { this.props.remove(this.fixed[k]); delete this.fixed[k]; }
    const camp = this.h.world.layout.camp;
    for (const k in FIXED) {
      const f = FIXED[Number(k)];
      if (!want.has(f.kind) || this.fixed[f.kind]) continue;
      const g = buildProp(f.kind);
      g.position.copy(this.fixedSpot(f));
      if (f.kind === 'groundline') { g.lookAt(g.position.clone().add(V(-Math.sin(f.a), 0, Math.cos(f.a)))); g.position.y -= 0.02; }
      else if (f.kind === 'bankcut') { const c = V(LAKE.x, g.position.y, LAKE.z); g.lookAt(g.position.clone().multiplyScalar(2).sub(c)); }
      else if (f.kind !== 'dotrings') g.lookAt(camp.x, g.position.y, camp.z);
      if (!this.props.parent) this.h.world.scene.add(this.props);
      this.props.add(g); g.updateMatrixWorld(true);
      if (f.kind === 'dotrings') this.settle(g);
      this.fixed[f.kind] = g;
    }
  }
  /**
   * Before a beat: if what it looks at lies in the world and he is far from it, he is there when it starts (the first shot
   * is a cut). The far lights are watched from the lake's near shore. He faces the thing.
   */
  private stand(n: number) {
    const P = this.h.player, p = P.pos;
    let at: THREE.Vector3 | null = null, look: THREE.Vector3 | null = null, far = 18;
    const fx = FIXED[n];
    if (fx) {
      const g = this.fixed[fx.kind] ?? this.place(fx.kind), o = g.getWorldPosition(V());
      if (fx.kind === 'dotrings') { at = o.clone().add(V(1.6, 0, 1.2)); look = o; far = 9; }
      else { const d = p.clone().sub(o).setY(0); if (d.lengthSq() < 0.01) d.set(0, 0, 1); at = o.clone().addScaledVector(d.normalize(), fx.kind === 'trunkmarks' || fx.kind === 'rockmark' || fx.kind === 'bankcut' ? 2.3 : 1.6); look = o; }
    } else if (n === 16) {
      const c = V(LAKE.x, 0, LAKE.z), u = p.clone().sub(c).setY(0).normalize();
      at = c.clone().addScaledVector(u, LAKE.r + 5); look = c; far = 10;
    }
    if (!at || !look) return;
    // the body's front is root.rotation.y = facing + PI (game/player.ts)
    const face = (from: THREE.Vector3) => { const d = look!.clone().sub(from); return Math.atan2(d.x, d.z) - Math.PI; };
    if (p.distanceTo(at) > far) { const q = this.open(at); P.spawn(q.x, q.z, face(q)); }
    const f = face(P.pos);
    if (P.facing !== undefined) P.facing = f;
    P.model.root.rotation.y = f + Math.PI;
  }

  private shot(b: MyBeat, lastProp: string | undefined): Shot {
    const m = this.h.player.model, H = this.head(), f = this.fwd(), r = V(f.z, 0, -f.x), P = this.propAt(b.prop ?? lastProp);
    const fires = (b.prop ?? lastProp) === 'glowfield' ? this.placed.glowfield : undefined;
    switch (b.shot) {
      case 'face2': return cover.close(m, -0.55, 1.05);
      // where he is: from behind and to one side, a few metres up, him small against what is in front of him
      case 'wide': { const at = P && P.distanceTo(H) < 40 ? P.clone().add(H).multiplyScalar(0.5) : H.clone().addScaledVector(f, 4).add(V(0, -0.8, 0));
        return { from: H.clone().addScaledVector(f, -6.5).addScaledVector(r, 3.2).add(V(0, 1.6, 0)), to: at, push: 0.05, fov: 48 }; }
      case 'mid': return cover.mid(m);
      case 'hands': { const to = m.root.position.clone().addScaledVector(f, 0.32).add(V(0, 1.02, 0)); return { from: H.clone().addScaledVector(f, 0.85).addScaledVector(r, 0.35).add(V(0, -0.25, 0)), to, push: 0.05, fov: 40 }; }
      case 'sky': return { from: H.clone().addScaledVector(f, 1.3).add(V(0, -0.55, 0)), to: H.clone().addScaledVector(f, -3).add(V(0, 3.2, 0)), push: 0.04 };
      case 'over': case 'ridge': {
        if (fires) {
          // the lights across the water: over his shoulder from a little behind him, the row filling the frame's width;
          // the ridge: the long lens on the one apart
          const ridge = b.shot === 'ridge', to = ridge ? fires.children[11].getWorldPosition(V()) : fires.getWorldPosition(V()).add(V(0, 1.2, 0));
          const d = to.clone().sub(H).setY(0).normalize(), s = V(d.z, 0, -d.x);
          return { from: H.clone().addScaledVector(d, ridge ? -0.9 : -2.4).addScaledVector(s, ridge ? 0.35 : 0.7).add(V(0, ridge ? 0.1 : 0.35, 0)), to, push: 0.02, fov: ridge ? 14 : 21, aperture: 0.002 };
        }
        const to = P ?? H.clone().addScaledVector(f, 30);
        const d = to.clone().sub(H).setY(0).normalize(), s = V(d.z, 0, -d.x);
        return { from: H.clone().addScaledVector(d, -1.15).addScaledVector(s, 0.42).add(V(0, 0.12, 0)), to, push: 0.03, fov: b.shot === 'ridge' ? 30 : 38 };
      }
      case 'insert': {
        if (!P) return cover.close(m);
        if ((b.prop ?? lastProp) === 'dotrings') {
          // one print, close and low: the pressed-in bed, the toes, the soil pushed out; the next ones going on beyond it
          const g = this.placed.dotrings ?? this.fixed.dotrings, w = V();
          let best: THREE.Object3D | null = null, bd = Infinity;
          for (const o of g?.children ?? []) { o.getWorldPosition(w); const dd = w.distanceTo(m.root.position); if (dd > 1.2 && dd < bd) { bd = dd; best = o; } }
          if (best) {
            const q = best.getWorldPosition(V()), ahead = V(Math.sin(best.rotation.y), 0, Math.cos(best.rotation.y));
            return { from: q.clone().addScaledVector(ahead, -0.9).add(V(0.25, 0.55, 0)), to: q.clone().addScaledVector(ahead, 0.6).add(V(0, 0.02, 0)), push: 0.05, fov: 40, lightAt: q, lightScale: 0.6 };
          }
        }
        const d = H.clone().sub(P).setY(0).normalize(), big = b.prop === 'trunkmarks' || b.prop === 'rockmark' || b.prop === 'bankcut' || (lastProp === 'trunkmarks' && !b.prop);
        const to = P.clone().add(V(0, big ? (lastProp === 'trunkmarks' || b.prop === 'trunkmarks' ? 2.2 : 0.55) : 0.06, 0));
        return { from: to.clone().addScaledVector(d, big ? 1.5 : 0.62).add(V(0, big ? 0.15 : 0.42, 0)), to, push: 0.06, fov: big ? 42 : 34, lightAt: to, lightScale: 0.5 };
      }
      case 'top': {
        if ((b.prop ?? lastProp) === 'dotrings' && P) {
          // high over the camp: the rings round it, him at the fire inside them
          return { from: P.clone().add(V(-4.5, 15, 7.5)), to: P.clone().add(V(0, 0.2, 0)), push: 0.06, fov: 44, aperture: 0.002 };
        }
        const c = m.root.position; return { from: c.clone().addScaledVector(f, -6).addScaledVector(r, 3).add(V(0, 8.5, 0)), to: c.clone().add(V(0, 0.4, 0)), push: 0.03, fov: 46 };
      }
      // from a little above him (a dream's eye, clear of the trees round him), the shape whole across the sky
      case 'dream': { const to = P ?? H.clone().add(V(0, 60, 0)), d = this.skyDir; return { from: H.clone().addScaledVector(d, -1.5).add(V(0, 3.5, 0)), to: to.clone().add(V(0, -12, 0)), push: 0.02, fov: 44 }; }
      // the same, nearer: the long lens on its middle
      case 'dream2': { const to = P ?? H.clone().add(V(0, 60, 0)), d = this.skyDir; return { from: H.clone().addScaledVector(d, -0.5).add(V(0, 5, 0)), to, push: 0.04, fov: 22, aperture: 0.001 }; }
      case 'actor': {
        const a = b.on ? this.h.actorsNow()[b.on] : undefined;
        if (a && a.root.visible && a.root.position.distanceTo(m.root.position) < 25) return cover.close(a, 0.45, 1.2);
        return cover.close(m);
      }
      default: return cover.close(m);
    }
  }

  private lastProp: string | undefined;
  private skyDir = V(0, 0, 1);
  private beat(b: MyBeat): Beat {
    const out: Beat = {};
    if (b.key) { out.key = b.key; out.who = (b.who ?? 'scientist') as Who; }
    if (b.hold) out.hold = b.hold;
    if (b.after) out.after = b.after;
    if (b.pose) out.poses = { scientist: (b.pose === 'sleep' ? 'sit' : b.pose) as CrewPose };
    const prop = b.prop;
    out.run = () => {
      document.body.classList.toggle('my-dream', b.shot === 'dream' || b.shot === 'dream2');
      if (prop) this.place(prop);
      if (b.run === 'hideProp') { for (const k in this.placed) if (k === 'tallform') this.placed[k].visible = false; }
      if (b.run === 'cough') { audio.human('grunt', 0.5); window.setTimeout(() => audio.human('breath', 0.4), 500); }
      if (b.run === 'echo') window.setTimeout(() => audio.human('grunt', 0.16), 900);
      if (b.run === 'pulse') { let k = 0; const beat = () => { if (!this.playing || k++ > 5) { this.h.ui.deviceLines(null); return; } this.h.ui.deviceLines(['▁▁▂▅▂▁▁▁▁▁▂▅▂▁▁'.slice(k % 3), '. . .'], true); audio.beep(); window.setTimeout(beat, 1100); }; beat(); }
      if (prop === 'glowpoint') this.blinkIn(prop);
    };
    const last = prop ?? this.lastProp;
    this.lastProp = last;
    out.shot = () => this.shot(b, last);
    if (last === 'glowfield') out.tick = (t) => this.fireTick(b, t);
    if (last === 'skyform') out.tick = (t) => this.dreamTick(t);
    return out;
  }
  /** The row of lights comes up one by one in the first shot of it (to be counted), the one apart a moment into the
   *  ridge shot; once lit they stay lit for the rest of the beat. They flicker. */
  private fires = -1;
  private fireT = 0;
  private fireTick(b: MyBeat, t: number) {
    const g = this.placed.glowfield; if (!g) return;
    if (this.fires < 0) { g.children.forEach((o) => { o.visible = false; }); this.fires = 0; }
    if (b.shot === 'ridge') { if (t > 1.1) g.children[11].visible = true; }
    else if (this.fires < 11) { const k = Math.min(11, Math.floor((t - 0.9) / 0.55) + 1); for (let i = this.fires; i < k; i++) g.children[i].visible = true; this.fires = Math.max(this.fires, k); }
    this.fireT += 1 / 60; flicker(g, this.fireT);
  }
  /** The shape in the sky drifts slowly along its length, its ring turning. */
  private dreamTick(t: number) {
    const g = this.placed.skyform; if (!g) return;
    const ship = g.children[0];
    ship.position.z = -6 + t * 1.6;
    const ring = ship.getObjectByName('ring'); if (ring) ring.rotation.z = t * 0.12;
  }
  /** A glow that comes up a moment after the cut (glowpoint: and goes out again). */
  private blinkIn(kind: string) {
    const g = this.placed[kind]; if (!g) return;
    const o = kind === 'glowpoint' ? g.children[0] : g.children[11];
    o.visible = false;
    window.setTimeout(() => { o.visible = true; }, 900);
    if (kind === 'glowpoint') window.setTimeout(() => { o.visible = false; }, 2900);
  }

  // ------------------------------------------------------------------ level 19 (on Draxum's stage)
  /** A level whose closing beat is on an away stage (19): played there before the stage is left (episode3.ts calls this in place of `go`). */
  away(n: number, stage: { scene: THREE.Scene; height(x: number, z: number): number } | null, body: THREE.Vector3 | null, cut: (from: THREE.Vector3, to: THREE.Vector3, secs: number, fov?: number) => void, go: () => void) {
    const s = this.h.save, hook = hookFor(n, s);
    if (!hook || !stage || !body) { go(); return; }
    hookPlayed(n, s); this.h.persist();
    const beats = hookBeats(hook, s);
    this.playing = true;
    const plate = buildProp('panelB');
    const at = body.clone().add(V(1.1, 0, -0.6)); at.y = stage.height(at.x, at.z) - 0.05;
    plate.position.copy(at); plate.rotation.y = 0.6; stage.scene.add(plate);
    let k = 0;
    const next = () => {
      if (k >= beats.length) { stage.scene.remove(plate); this.playing = false; go(); return; }
      const b = beats[k++], to = at.clone().add(V(0, 0.15, 0));
      cut(b.shot === 'top' ? to.clone().add(V(-2.5, 3.2, 2.5)) : b.shot === 'wide' ? to.clone().add(V(-4.2, 2.2, 3.4)) : to.clone().add(V(-0.5, 0.55, 0.55)), to, 0.1, b.shot === 'top' ? 40 : b.shot === 'wide' ? 46 : 30);
      // a line holds for its take and a breath after it (the stage has no cutscene to time it)
      const spoken = b.key ? voice.duration(b.key) ?? 2.6 : 0;
      if (b.key) this.h.ui.say(b.key, 'crew.strong.name', spoken + 0.6);
      window.setTimeout(next, Math.max(b.hold ?? 0, b.key ? spoken + 0.7 + (b.after ?? 0.8) : 3.8) * 1000);
    };
    next();
  }

  // ------------------------------------------------------------------ the small things off the path
  private anchor(f: MyFind): THREE.Vector3 {
    const L = this.h.world.layout, a = f.at.a ?? 0, r = f.at.r ?? 14;
    if (f.at.near === 'lakeFar' || f.at.near === 'lakeShore') {
      const c = V(LAKE.x, 0, LAKE.z), d = (f.at.near === 'lakeFar' ? c.clone().sub(L.camp) : L.camp.clone().sub(c)).setY(0).normalize();
      d.applyAxisAngle(V(0, 1, 0), a);
      return this.open(c.clone().addScaledVector(d, LAKE.r + 3));
    }
    const base = f.at.near === 'ridge' ? L.ridge : L.camp;
    return this.open(base.clone().add(V(Math.cos(a) * r, 0, Math.sin(a) * r)));
  }
  private syncFinds() {
    const s = this.h.save, open = findsOpen(s), key = open.map((f) => f.id).join(',');
    if (key === this.findsKey) return;
    this.findsKey = key;
    for (const id in this.finds) if (!open.some((f) => f.id === id)) { this.props.remove(this.finds[id].g); delete this.finds[id]; }
    for (const f of open) {
      if (this.finds[f.id]) continue;
      const g = buildProp(f.prop), glint = buildGlint();
      g.position.copy(this.anchor(f)); g.rotation.y = (f.id.charCodeAt(1) * 1.7) % 6.28;
      glint.position.set(0, 0.25, 0); g.add(glint);
      if (!this.props.parent) this.h.world.scene.add(this.props);
      this.props.add(g);
      this.finds[f.id] = { g, glint, f };
    }
  }
  private glintT = 0;
  private tickGlints(dt: number) {
    this.glintT += dt;
    const p = this.h.player.pos;
    for (const id in this.finds) {
      const x = this.finds[id], d = x.g.position.distanceTo(p);
      (x.glint.material as THREE.SpriteMaterial).opacity = d < 6 ? (0.35 + 0.35 * Math.sin(this.glintT * 2.4)) * Math.min(1, (6 - d) / 2) : 0;
    }
  }
  /** Use-key actions for a find in reach (game.findInteraction offers them with the story's). */
  actions(): Action[] {
    if (this.playing || this.h.mode !== 'play') return [];
    return Object.values(this.finds).map((x) => ({ id: `find-${x.f.id}`, pos: x.g.position, radius: 1.6, label: t('my.ui.pick'), run: () => this.pick(x.f) }));
  }
  private pick(f: MyFind) {
    const x = this.finds[f.id]; if (!x) return;
    const s = this.h.save, at = x.g.position.clone();
    const m = this.h.player.model, d = this.head().sub(at).setY(0).normalize();
    this.playing = true; x.glint.visible = false;
    this.h.playScene([{ hold: 1.6, shot: () => ({ from: at.clone().addScaledVector(d, 0.7).add(V(0, 0.55, 0)), to: at.clone().add(V(0, 0.08, 0)), push: 0.08, fov: 32, lightAt: at, lightScale: 0.5 }) },
      { key: f.line, who: 'scientist', shot: () => cover.mid(m) }], () => {
      this.playing = false;
      pickFind(f.id, s); this.h.persist();
      this.findsKey = ''; this.props.remove(x.g); delete this.finds[f.id];
      const c = MYSTERY?.clues.find((k) => k.id === f.clue);
      if (c) this.h.ui.toast(t('my.ui.found', { t: t(c.title) }));
    });
  }
}
