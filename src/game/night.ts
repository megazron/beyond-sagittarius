import { VINE, strokeAt, strokePlan, vinePull } from '../characters/work';
import * as THREE from 'three';
import { createHound } from '../world/predator';
import { audio } from '../core/audio';
import { t } from '../i18n';
import type { SaveData } from '../core/save';
import type { World } from '../world/world';
import type { UI } from '../ui/ui';
import type { Player } from './player';
import { cover, type Beat, type Shot } from '../cinematic/cutscene';
import type { TensionResult, TensionSpec } from '../combat/sim/tension';
import type { Combat } from '../combat/combat';

/**
 * Episode One 1.9, the first night. THE SPEAR (INVENTION_TREE.md row 9): a straight sapling, the point scraped with the
 * flake, then turned in the coals (Draxum remembered); held in the flame it chars and snaps when he tests it
 * (`e1.sp.burn`), and he scrapes a new point. THE NIGHT: noises beyond the light, he goes still, and decision e1.night
 * (6 s): hide (a breath moment), brace the spear (the `night.defence` set piece) or run for the fire
 * (`chase.escape`). He cannot die tonight; a loss leaves him `scarred`. Played for a player's own press and on a
 * player's own night and in the tests (levels_smoke and the combat play test answer the choice with the brace).
 */
export class FirstNight {
  private burnt = false;

  constructor(
    private world: World,
    private player: Player,
    private ui: UI,
    private getSave: () => SaveData,
    private playScene: (beats: Beat[], then?: () => void) => void,
    private after: (sec: number, fn: () => void) => void,
    private tension: (spec: TensionSpec) => Promise<TensionResult> | null,
    private combat: () => Combat | null,
  ) {}

  private get s() { return this.getSave(); }
  private get z() { return this.player.model; }
  private fwd() { const r = this.z.root.rotation.y; return new THREE.Vector3(Math.sin(r), 0, Math.cos(r)); }

  private kneel = new THREE.Vector3();
  private sitAtFire() {
    const camp = this.world.layout!.camp as THREE.Vector3, p = this.player;
    const d = new THREE.Vector3(p.pos.x - camp.x, 0, p.pos.z - camp.z); if (d.lengthSq() < 0.01) d.set(0, 0, 1);
    const at = camp.clone().add(d.setLength(1.4)); at.y = this.world.terrain.height(at.x, at.z);
    const facing = Math.atan2(d.x, d.z);
    p.pos.copy(at); p.vel.set(0, 0, 0); p.facing = facing;
    p.model.root.position.copy(at); p.model.root.rotation.y = facing + Math.PI; p.model.root.updateMatrixWorld(true);
    this.z.setKneel(true, true);
    this.kneel.copy(at);
    return camp;
  }

  /** Towards the fire from where he kneels, and his right (from the site, not the model's heading). */
  private axes(camp: THREE.Vector3) {
    const f = camp.clone().sub(this.kneel).setY(0).normalize();
    return { f, r: new THREE.Vector3(-f.z, 0, f.x) };
  }

  /** The sapling: a straight shaft with a point, a world object his hands are put on (the old spear rides his hand). */
  private stick: THREE.Group | null = null;
  private tipMat: THREE.MeshStandardMaterial | null = null;
  private makeStick() {
    if (this.stick) return this.stick;
    const g = new THREE.Group(), wood = new THREE.MeshStandardMaterial({ color: 0x8a6a48, roughness: 0.85 });
    this.tipMat = new THREE.MeshStandardMaterial({ color: 0xc9a77a, roughness: 0.8 });
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.02, 1.5, 8), wood); shaft.position.y = 0.75;
    const tip = new THREE.Mesh(new THREE.ConeGeometry(0.016, 0.16, 8), this.tipMat); tip.position.y = 1.58;
    g.add(shaft, tip); g.traverse((o) => { if ((o as THREE.Mesh).isMesh) o.castShadow = true; });
    this.stick = g; return g;
  }
  /** Lay the stick from `butt` along `dir` (its point at the far end). */
  private layStick(butt: THREE.Vector3, dir: THREE.Vector3) {
    const g = this.makeStick();
    g.position.copy(butt); g.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
    if (!g.parent) this.world.scene.add(g);
  }
  private along(butt: THREE.Vector3, dir: THREE.Vector3, m: number) { return butt.clone().addScaledVector(dir.clone().normalize(), m); }
  private dropStick() { this.stick?.removeFromParent(); }

  /** Across his lap, the point out to his right: the flake scrapes towards the point, both hands seen. */
  private lap(camp: THREE.Vector3) {
    const { f, r } = this.axes(camp);
    const butt = this.kneel.clone().addScaledVector(f, 0.32).addScaledVector(r, -0.9).add(new THREE.Vector3(0, 0.42, 0));
    return { butt, dir: r.clone().add(new THREE.Vector3(0, 0.12, 0)).addScaledVector(f, 0.15).normalize() };
  }
  /** The shaft while he scrapes its point: its foot on the ground out past his knees, leant back up past his right
   *  shoulder, the left hand holding it at his chest and the right working the point at his shoulder's height. (It lay
   *  across his lap with the flake stroked along it in front of his hips at 1.6 Hz: owner, it read as something else
   *  entirely.) */
  private upright(camp: THREE.Vector3) {
    const { f, r } = this.axes(camp);
    const butt = this.kneel.clone().addScaledVector(f, 0.55).addScaledVector(r, 0.12); butt.y = this.world.terrain.height(butt.x, butt.z) + 0.01;
    return { butt, dir: new THREE.Vector3(0, 0.95, 0).addScaledVector(f, -0.1).addScaledVector(r, 0.28).normalize() };
  }
  /** From in front of him and to his right, at his eyes' height: the point, both hands and his face over them. */
  private pointShot(camp: THREE.Vector3) {
    const { f, r } = this.axes(camp), U = this.upright(camp), mid = this.along(U.butt, U.dir, 1.1);
    return { from: mid.clone().addScaledVector(f, -0.35).addScaledVector(r, 0.75).add(new THREE.Vector3(0, 0.12, 0)).addScaledVector(f, 0.9), to: mid.clone().add(new THREE.Vector3(0, -0.05, 0)), push: 0.02 };
  }
  /** From the fire's side, low: his hands, the stick and his face bent over it. */
  private scrapeShot(camp: THREE.Vector3, dist = 1.15) {
    // in front of him and off to his left, away from the flames (from the fire's side the flames filled the lens)
    const { f, r } = this.axes(camp), L = this.lap(camp), mid = this.along(L.butt, L.dir, 0.85);
    return { from: this.kneel.clone().addScaledVector(f, 0.85 * dist).addScaledVector(r, -0.95 * dist).add(new THREE.Vector3(0, 0.75, 0)), to: mid.clone().add(new THREE.Vector3(0, 0.28, 0)), push: 0.02 };
  }
  /** From the side, the stick running from his hands into the coals. */
  private cookShot(camp: THREE.Vector3, dist = 2.0) {
    const { f, r } = this.axes(camp), m = this.kneel.clone().lerp(camp, 0.55);
    return { from: m.clone().addScaledVector(r, dist).addScaledVector(f, -0.25).add(new THREE.Vector3(0, 0.55, 0)), to: m.clone().add(new THREE.Vector3(0, 0.3, 0)), push: 0.02 };
  }

  /** The spear, at the fire (level 6). `made` runs the game's own spear (flags, the prop at the camp). */
  spear(made: () => void) {
    const z = this.z;
    let camp = new THREE.Vector3();
    // the right draws the flake up the point, comes back off the wood, a stroke at a time (uneven, a pause to look)
    const plan = strokePlan(0.29, { t0: 0.3, push: [0.5, 0.7], back: [0.35, 0.45], gap: [0.1, 0.3] });
    const scrape = (sec: number, from = 0) => {
      const t0 = performance.now(), L = this.upright(camp), { f } = this.axes(camp);
      this.layStick(L.butt, L.dir);
      const step = () => {
        const k = (performance.now() - t0) / 1000; if (k > sec) return;
        const st = strokeAt(k + from, plan), at = 1.02 + 0.26 * st.out;
        z.setHold({
          L: { at: this.along(L.butt, L.dir, 0.82).addScaledVector(f, -0.02), fingers: this.axes(camp).r.clone(), palm: f.clone(), radius: 0.018, grasp: true },
          R: { at: this.along(L.butt, L.dir, at).addScaledVector(f, -0.022 - 0.03 * st.lift), fingers: L.dir.clone(), palm: f.clone(), grasp: true },
        });
        if (st.lift === 0 && st.out > 0.05 && st.out < 0.95 && Math.random() < 0.12) audio.sample('wood', 0.15, { rate: 2.2 });
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    };
    this.playScene([
      { hold: 2.4, shot: () => cover.mid(z, 0.8, 2.3), run: () => { camp = this.sitAtFire(); z.setProp('flake'); z.setLimbs({ bend: 0.35 }); this.ui.memory('e1.sp.drax', 9); scrape(2.4); z.setLookTarget(this.along(this.upright(camp).butt, this.upright(camp).dir, 1.15)); } },
      { hold: 2.4, shot: () => this.pointShot(camp), run: () => scrape(2.4, 2.4) },
      { hold: 1.6, shot: () => this.cookShot(camp), run: () => { z.setProp(null); this.cook(camp, 1.6); z.setLookTarget(camp.clone().add(new THREE.Vector3(0, 0.2, 0))); audio.sample('amb_fire', 0.2); } },
    ], () => this.turn(made, camp));
  }

  /** The point in the coals, both hands on the shaft turning it. `deep`: in the flame itself. */
  private cook(camp: THREE.Vector3, sec: number, deep = false) {
    const z = this.z, { f, r } = this.axes(camp), t0 = performance.now();
    const tip = camp.clone().add(new THREE.Vector3(0, deep ? 0.28 : 0.1, 0)).addScaledVector(f, deep ? 0.05 : -0.18);
    // the shaft held at his right side, over his hip (aimed at his own middle, 45 cm up, it ran from behind him through
    // his lap to the fire)
    const side = this.kneel.clone().addScaledVector(r, 0.32).addScaledVector(f, 0.12).add(new THREE.Vector3(0, 0.66, 0));
    const butt = tip.clone().addScaledVector(tip.clone().sub(side).normalize(), -1.66);
    const dir = tip.clone().sub(butt).normalize();
    this.layStick(butt, dir);
    const step = () => {
      const k = (performance.now() - t0) / 1000; if (k > sec) return;
      this.stick!.rotateY(0.06);
      if (this.tipMat) this.tipMat.color.lerp(new THREE.Color(deep ? 0x1a120c : 0x5a4030), 0.004);
      z.setHold({
        L: { at: this.along(butt, dir, 0.3), fingers: dir.clone(), palm: new THREE.Vector3(0, -1, 0), radius: 0.018, grasp: true },
        R: { at: this.along(butt, dir, 0.5), fingers: dir.clone(), palm: new THREE.Vector3(0, -1, 0), radius: 0.018, grasp: true },
      });
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  private async turn(made: () => void, camp: THREE.Vector3) {
    const z = this.z, q = (window as unknown as { __e1spear?: boolean[] }).__e1spear;
    this.ui.toast(t('e1.sp.hint'));
    const sh = this.cookShot(camp, 1.3); this.player.workShot = { from: sh.from, to: sh.to };
    this.cook(camp, 4.2);
    let ok: boolean;
    if (q && q.length) { ok = q.shift()!; await new Promise((r) => setTimeout(r, 2000)); }
    else { const r = await this.tension({ kind: 'steady', seconds: 4 }); ok = !r || r.passed || this.burnt; }
    this.player.workShot = null;
    if (!ok) {
      // held in the flame: the point chars; he tests it on the ground and it snaps
      this.burnt = true;
      const { f } = this.axes(camp);
      this.playScene([
        { hold: 1.4, shot: () => this.cookShot(camp, 1.2), run: () => { this.cook(camp, 1.4, true); audio.sample('amb_fire', 0.35); } },
        { hold: 1.5, shot: () => this.scrapeShot(camp, 1.0), run: () => {
          // the point pressed into the ground at his knee: it snaps off
          const tip = this.kneel.clone().addScaledVector(f, 0.55); tip.y = this.world.terrain.height(tip.x, tip.z) + 0.02;
          // its top out past his right shoulder (straight up from in front of his knee it ran past his face)
          const butt = tip.clone().add(new THREE.Vector3(0, 1.4, 0)).addScaledVector(f, -0.45).addScaledVector(this.axes(camp).r, 0.32), dir = tip.clone().sub(butt).normalize();
          this.layStick(butt, dir);
          z.setHold({ R: { at: this.along(butt, dir, 0.9), fingers: f.clone(), palm: new THREE.Vector3(0, -1, 0), radius: 0.018, grasp: true }, L: { at: this.along(butt, dir, 0.7), fingers: f.clone(), palm: new THREE.Vector3(0, -1, 0), radius: 0.018, grasp: true } });
          this.after(0.6, () => { audio.sample('wood', 0.5, { rate: 1.4 }); const tp = this.stick!.children[1] as THREE.Mesh; tp.scale.set(1, 0.35, 1); tp.position.y = 1.53; });
        } },
        { key: 'e1.sp.burn', who: 'scientist', shot: () => cover.close(z, 0.4, 0.95), run: () => { z.setHold(null); this.dropStick(); z.setFace({ frown: 0.4 }); }, after: 0.3 },
      ], () => {
        // a new point scraped (the cut covers it)
        z.setFace(null); const tp = this.stick!.children[1] as THREE.Mesh; tp.scale.set(1, 1, 1); tp.position.y = 1.58; this.tipMat?.color.set(0xc9a77a);
        this.turn(made, camp);
      });
      return;
    }
    this.playScene([
      { hold: 1.8, shot: () => this.scrapeShot(camp, 1.3), run: () => {
        // out of the coals: the point dark and hard, held up to look at
        const L = this.lap(camp); this.layStick(L.butt, L.dir.clone().add(new THREE.Vector3(0, 0.5, 0)).normalize());
        z.setHold({ L: { at: this.along(L.butt, L.dir, 0.4), fingers: this.axes(camp).f, palm: new THREE.Vector3(0, -1, 0), radius: 0.018, grasp: true } });
        z.setLookTarget(this.along(L.butt, L.dir.clone().add(new THREE.Vector3(0, 0.5, 0)).normalize(), 1.6)); audio.chime();
      } },
    ], () => {
      z.setHold(null); this.dropStick();
      this.s.flags['inv.fireSpear'] = true; // before made(): the spear it shows is the fire-hardened one
      made(); z.setLookTarget(null);
      this.ui.toast(t('e1.learn.spear'));
      this.vines(camp);
    });
  }

  /**
   * The vine he brought in (docs/COMBAT_API.md `vineTraps`): green, it bends and does not snap, so it is its own cord.
   * A running loop on a bent sapling and a line of stones across the path: what the night's set piece lets him set.
   */
  private vines(camp: THREE.Vector3) {
    const z = this.z, { f, r } = this.axes(camp);
    const spear = z.root.getObjectByName('heldSpear'), spearOn = !!spear?.visible;
    // held up in front of his chest, the elbows out (in front of his lap, as v4 had it, the fists coming together and
    // apart over and over read as something else entirely: owner; f -0.1 put his fists behind his back in e169v4)
    const work = this.kneel.clone().addScaledVector(f, VINE.out).add(new THREE.Vector3(0, VINE.y, 0));
    // the vine: a green line from fist to fist that sags as they come together and pulls straight as they spread, its
    // loose ends hanging out of each fist
    // v4: thicker and a lighter, living green with a little sheen (the 7 mm dark green line was lost at dusk at 540p)
    const green = new THREE.MeshStandardMaterial({ color: 0x5f8a34, roughness: 0.6, emissive: 0x111a08 });
    const segs = [0, 1, 2, 3].map(() => { const m = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.011, 1, 8), green); m.castShadow = true; return m; });
    const lay = (m: THREE.Mesh, a: THREE.Vector3, b: THREE.Vector3) => { m.position.copy(a).lerp(b, 0.5); m.scale.set(1, a.distanceTo(b), 1); m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize()); };
    const pull = (sec: number) => {
      const t0 = performance.now();
      for (const m of segs) this.world.scene.add(m);
      const step = () => {
        const k = (performance.now() - t0) / 1000;
        if (k > sec) { for (const m of segs) m.removeFromParent(); return; }
        // the vine between his fists, tested: three hard pulls of their own lengths (the hands spread, the vine goes
        // straight, held a beat, eased), the grip moved along it between them
        const w = 0.14 + 0.13 * vinePull(k);
        const a = work.clone().addScaledVector(r, -w), b = work.clone().addScaledVector(r, w);
        const sag = a.clone().lerp(b, 0.5).add(new THREE.Vector3(0, -Math.max(0, 0.3 - w) * 0.9 - 0.01, 0));
        lay(segs[0], a, sag); lay(segs[1], sag, b);
        lay(segs[2], a, a.clone().addScaledVector(r, -0.05).add(new THREE.Vector3(0, -0.3, 0)));
        lay(segs[3], b, b.clone().addScaledVector(r, 0.05).add(new THREE.Vector3(0, -0.3, 0)));
        z.setHold({ L: { at: a, fingers: f.clone(), palm: r.clone(), radius: 0.012, grasp: true }, R: { at: b, fingers: f.clone(), palm: r.clone().negate(), radius: 0.012, grasp: true } });
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    };
    this.playScene([
      // framed on the vine itself: from in front of him (the fire behind the lens, lighting him), low, his fists and face
      // the spear just made rides his right hand (story.ts): laid down while both fists work the vine, on the cut (it
      // went through the fist that held the vine: GPU take e169v6)
      { key: 'e1.vn.1', who: 'scientist', shot: () => ({ from: work.clone().addScaledVector(f, 1.05).addScaledVector(r, -0.35).add(new THREE.Vector3(0, 0.22, 0)), to: work.clone().add(new THREE.Vector3(0, 0.08, 0)), push: 0.02 }), run: () => { if (spear) spear.visible = false; pull(5); z.setLookTarget(work); audio.sample('leather', 0.3, { rate: 0.6 }); } },
      { key: 'e1.vn.2', who: 'scientist', shot: () => cover.mid(z, -0.7, 2.2), run: () => { if (spear) spear.visible = spearOn; z.setHold(null); z.setLookTarget(this.kneel.clone().addScaledVector(f, -4).add(new THREE.Vector3(0, 0.3, 0))); this.after(0.8, () => audio.sample('cb_rattle', 0.3)); }, after: 0.4 },
      // (a decision, branch/moments.ts) where the stones go: far out on the path or close round the fire; the night remembers
      { choice: 'e1d.vines', shot: () => cover.mid(z, 0.6, 2.4) },
      { key: 'e1d.vn.path', who: 'scientist', if: { chose: ['e1d.vines', 'path'] }, shot: () => cover.mid(z, -0.7, 2.2), run: () => z.setLookTarget(this.kneel.clone().addScaledVector(f, -6).add(new THREE.Vector3(0, 0.3, 0))) },
      { key: 'e1d.vn.fire', who: 'scientist', if: { chose: ['e1d.vines', 'fire'] }, shot: () => cover.mid(z, 0.5, 2.2), run: () => z.setLookTarget(this.kneel.clone().addScaledVector(f, 1.5)) },
    ], () => {
      if (spear) spear.visible = spearOn;
      this.s.flags['inv.vineTraps'] = true;
      this.ui.toast(t('e1.learn.vines'));
      z.setHold(null); z.setLookTarget(null); z.setLimbs(null); z.setKneel(false);
    });
  }

  /** The night: noises, stillness, the choice, then the fight (or the hiding) through the combat code. */
  night(done: (held: boolean) => void) {
    // how hard fights should be is asked first, once, before the night's own scene (combat.ensureAsked; the world waits)
    const cb0 = this.combat();
    if (cb0) { cb0.ensureAsked(() => this.nightScene(done)); return; }
    this.nightScene(done);
  }
  private nightScene(done: (held: boolean) => void) {
    // a save from the middle of the night (the moment before the fight began, game.ts persist) already holds the
    // choice: the night goes straight back to what he chose, not through the noises and the question again
    if (this.s.branch?.log?.some((e) => e.id === 'e1.night')) { void this.fight(done); return; }
    const z = this.z, s = this.s;
    this.playScene([
      { hold: 2.4, shot: () => cover.close(z, 0.45, 1.0), run: () => {
        this.sitAtFire(); z.setProp('flake');
        // beyond the light: a branch, then breathing; the knife hand stays still, only his eyes move
        this.after(0.4, () => audio.sample('wood', 0.35, { rate: 0.6 }));
        this.after(1.4, () => audio.sample('cb_growl', 0.25));
        z.setGazeRate(6); this.after(0.8, () => z.setLookTarget(this.player.pos.clone().addScaledVector(this.fwd(), -4).add(new THREE.Vector3(3, 1, 0))));
      } },
      { choice: 'e1.night', shot: () => cover.mid(z, 0.8, 2.4) },
    ], () => {
      z.setGazeRate(null); z.setProp(null); z.setKneel(false); z.setLookTarget(null);
      void this.fight(done);
    });
  }
  /** What he chose (hide, brace, run) through the combat code, then his line and the dawn. */
  private async fight(done: (held: boolean) => void) {
    const z = this.z, s = this.s;
    {
      const pick = s.branch?.log?.find((e) => e.id === 'e1.night')?.pick ?? 'hide';
      const story = { poisoned: !!s.flags.poisoned, cubKilled: !!s.flags['cub.killed'], fireHigh: !!s.flags['fire.high'], hurt: !!s.flags['hurt.zenvik'] };
      const cb = this.combat();
      let scarred = false;
      // the outcome's facts go on the save as the story reads them (`cb.night.held`, ...), as fights.ts keep() does
      const keep = (o: { flags: Record<string, unknown> }) => { for (const [k, v] of Object.entries(o.flags)) if (v) s.flags[`cb.${k}`] = true; return !!o.flags.scarred; };
      if (cb && pick === 'brace') { const o = await cb.startEncounter('night.defence', { story }); scarred = keep(o); s.bites = (s.bites ?? 0) + (o.stats.taken > 0 ? 1 : 0); }
      else if (cb && pick === 'run') { scarred = keep(await cb.startEncounter('chase.escape', { story: { poisoned: story.poisoned, hurt: story.hurt }, hour: s.timeOfDay })); }
      else scarred = await this.hide(story.poisoned);
      if (scarred) s.flags.scarred = true;
      this.after(1.2, () => this.playScene([
        { key: scarred ? 'e1.ni.scar' : pick === 'brace' ? 'e1.ni.held' : pick === 'run' ? 'e1.ni.ran' : 'e1.ni.hid', who: 'scientist', shot: () => cover.close(z, 0.35, 0.95), run: () => z.setFace(scarred ? { frown: 0.5, squint: 0.4 } : { smile: 0.2 }), after: 0.6 },
        { key: 'e1d.ni.path', who: 'scientist', if: { chose: ['e1d.vines', 'path'] }, shot: () => cover.close(z, -0.35, 1.0) },
        { key: 'e1d.ni.fire', who: 'scientist', if: { chose: ['e1d.vines', 'fire'] }, shot: () => cover.close(z, -0.35, 1.0) },
      ], () => { z.setFace(null); done(!scarred); this.dawn(); }));
    }
  }

  /**
   * HIDE, acted (owner: "he stands upright in the open grass"): a cut to him down in the ferns behind the lean-to, low
   * on his heels, folded small, one hand over his mouth; the breathing moment plays while a hound walks across the
   * dark in front of him, three or four metres out, stopping to sniff. Held, it walks on. Failed, it stops, turns and
   * comes at him: a hit in the dark, and he is down holding his arm (13+: the hurt is in how he holds himself).
   * Returns whether he was hurt.
   */
  private async hide(poisoned: boolean): Promise<boolean> {
    const z = this.z, L = this.world.layout!, camp = L.camp as THREE.Vector3, sh = L.shelter as THREE.Vector3;
    const away = sh.clone().sub(camp).setY(0).normalize();
    const at = sh.clone().addScaledVector(away, 1.0); at.y = this.world.terrain.height(at.x, at.z);
    // he faces out into the dark, his back to the lean-to and the fire beyond it
    const f = away.clone(), l = new THREE.Vector3(f.z, 0, -f.x);
    const place = () => {
      const p = this.player; p.pos.copy(at); p.vel.set(0, 0, 0); p.facing = Math.atan2(-f.x, -f.z);
      z.root.position.copy(at); z.root.rotation.y = Math.atan2(f.x, f.z); z.root.updateMatrixWorld(true);
      z.setKneel(true, true); z.setLimbs({ bend: 0.75 }); z.setProp(null);
      z.setFace({ fear: 0.7, squint: 0.2 });
    };
    const path = at.clone().addScaledVector(f, 2.8);
    const p0 = path.clone().addScaledVector(l, 5), p1 = path.clone().addScaledVector(l, -5);
    const mouth = () => z.lipsAt(new THREE.Vector3()).addScaledVector(f, 0.05).add(new THREE.Vector3(0, -0.02, 0));
    // over his shoulder, low in the ferns: his back and head dark in the foreground, the path beyond
    const overShoulder = (): Shot => { const h = new THREE.Vector3().setFromMatrixPosition(z.head.matrixWorld); return { from: h.clone().addScaledVector(f, -0.85).addScaledVector(l, -0.45).add(new THREE.Vector3(0, 0.05, 0)), to: path.clone().add(new THREE.Vector3(0, 0.55, 0)), push: 0.02 }; };
    await new Promise<void>((done) => this.playScene([
      // the cut: he is already down in the ferns, folding smaller, the hand coming up over his mouth
      { hold: 1.8, shot: () => { const h = new THREE.Vector3().setFromMatrixPosition(z.head.matrixWorld); return { from: h.clone().addScaledVector(f, 0.9).addScaledVector(l, 0.35).add(new THREE.Vector3(0, -0.3, 0)), to: h.clone().add(new THREE.Vector3(0, -0.12, 0)), push: 0.03 }; }, run: () => {
        place(); audio.human('breath', 0.45);
        this.after(0.6, () => z.setHold({ L: { at: mouth(), fingers: l.clone().negate().add(new THREE.Vector3(0, 0.3, 0)).normalize(), palm: f.clone().negate() } }));
        z.setGazeRate(5); z.setLookTarget(p0.clone().add(new THREE.Vector3(0, 0.5, 0)));
      } },
    ], () => done()));
    const hound = createHound({ big: true }); hound.root.position.copy(p0); this.world.scene.add(hound.root);
    // seen as it passes (it was hidden until it turned, and the owner saw only its eyes): a shape on the path, nose down
    hound.root.visible = true;
    let mode: 'walk' | 'turn' | 'lunge' | 'gone' = 'walk', u = 0.22, last = performance.now(), run = true;
    const head = () => new THREE.Vector3().setFromMatrixPosition(z.head.matrixWorld);
    const tick = () => {
      if (!run) return;
      const now = performance.now(), dt = Math.min(0.05, (now - last) / 1000); last = now;
      let speed = 0, snarl = 0;
      if (mode === 'walk') {
        // walks, stops to sniff twice (0.3 and 0.62 of the way), walks on
        const sniff = (u > 0.3 && u < 0.36) || (u > 0.62 && u < 0.67);
        speed = sniff ? 0.02 : 0.85; u = Math.min(1, u + dt * (sniff ? 0.006 : 0.085));
        hound.sniff(sniff ? 1 : 0.25); hound.look(null);
        const p = p0.clone().lerp(p1, u); p.y = this.world.terrain.height(p.x, p.z);
        hound.root.position.copy(p); hound.root.rotation.y = Math.atan2(p1.x - p0.x, p1.z - p0.z) + (sniff ? Math.sin(now / 300) * 0.25 : 0);
        z.setLookTarget(p.clone().add(new THREE.Vector3(0, 0.5, 0)));
        if (u >= 1) { mode = 'gone'; hound.root.visible = false; }
      } else if (mode === 'turn') {
        const d = at.clone().sub(hound.root.position); snarl = 1; hound.sniff(0); hound.look(head());
        hound.root.rotation.y += (Math.atan2(d.x, d.z) - hound.root.rotation.y) * Math.min(1, dt * 6);
      } else if (mode === 'lunge') {
        const d = at.clone().sub(hound.root.position).setY(0); snarl = 1; speed = 6;
        if (d.length() > 0.9) hound.root.position.addScaledVector(d.normalize(), dt * 7);
      }
      hound.animate(speed, snarl, now / 1000, dt);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    const os = overShoulder(); this.player.workShot = { from: os.from.clone(), to: os.to.clone() };
    const r = await this.tension({ kind: 'breath', count: 6, strain: poisoned ? 1.4 : 1 });
    this.player.workShot = null;
    const hurt = !!r && !r.passed;
    const finish = () => { run = false; hound.root.removeFromParent(); z.setHold(null); z.setGazeRate(null); };
    if (!hurt) {
      // it has gone on into the dark; he lets the breath out
      await new Promise<void>((done) => this.playScene([
        { hold: 2.2, shot: () => overShoulder(), run: () => { if (mode === 'walk') u = Math.max(u, 0.8); this.after(1.2, () => { z.setHold(null); z.setFace({ fear: 0.3 }); audio.human('breath', 0.6); }); } },
      ], () => done()));
      finish(); z.setFace(null); z.setLimbs(null);
      return false;
    }
    await new Promise<void>((done) => this.playScene([
      // it stops, its head comes round to him
      { hold: 1.3, shot: () => overShoulder(), run: () => { mode = 'turn'; hound.root.visible = true; audio.sample('cb_growl', 0.5); z.setFace({ fear: 1, open: 0.3 }); } },
      // it comes; black on the hit
      { hold: 0.9, shot: () => overShoulder(), run: () => { mode = 'lunge'; audio.human('grunt', 0.6); this.after(0.45, () => { this.ui.fade('black', 1, 0.06); audio.sample('cb_crack', 0.4); }); } },
      // the dark, then he is down on his side of the ferns, holding his forearm, the thing gone
      { hold: 2.4, shot: () => { const h = head(); return { from: h.clone().addScaledVector(f, 0.85).addScaledVector(l, -0.4).add(new THREE.Vector3(0, -0.15, 0)), to: h.clone().add(new THREE.Vector3(0, -0.2, 0)), push: 0.02 }; }, run: () => {
        mode = 'gone'; hound.root.visible = false;
        z.setLimbs({ bend: 0.45 });
        const arm = new THREE.Vector3().setFromMatrixPosition(z.handR.matrixWorld).lerp(head(), 0.25);
        z.setHold({ R: { at: head().addScaledVector(f, 0.3).addScaledVector(l, -0.08).add(new THREE.Vector3(0, -0.4, 0)), fingers: l.clone(), palm: new THREE.Vector3(0, 1, 0) }, L: { at: arm, fingers: l.clone().negate(), palm: new THREE.Vector3(0, -1, 0), grasp: true, radius: 0.04 } });
        z.setFace({ frown: 0.8, squint: 0.8, open: 0.25 });
        this.ui.fade('black', 0, 0.9); audio.human('breath', 0.7);
      } },
    ], () => done()));
    finish();
    return true;
  }

  /**
   * 1.9 step 4, dawn: he has not slept. A long shot of the fire, out, a thread of smoke, and him sitting at it with
   * the spear across his knees; closer, his eyes open on the ashes; the blackened point; a breath out, and he looks up
   * at the light. No line: the night has said enough. Sets `slept` (the level's end; he did not) and `e1.dawn`; the
   * fire stays out (`e1.fireOut`) through level 8 (the ridge); by level 9 he has it going again, off screen.
   */
  dawn() {
    const z = this.z, s = this.s, camp = this.world.camp;
    this.ui.fade('black', 1, 1.2);
    this.after(1.4, () => {
      // first light with the sun just over the hills (at 06:09 the wide shot across the dead fire was black on the GPU)
      s.timeOfDay = 6.6; s.flags['e1.fireOut'] = true; camp.setFire(1);
      // the spear lies across his knees (layStick), not also upright in his hand: one spear (owner, dawn clip)
      const held = z.root.getObjectByName('heldSpear'); if (held) { held.visible = false; this.after(17, () => { held.visible = true; }); }
      const c = this.sitAtFire(), { f, r } = this.axes(c);
      z.setProp(null); z.setLimbs({ bend: 0.35 });
      // the spear across his knees, the point out to his right, blackened
      const L = this.lap(c); this.layStick(L.butt.clone().add(new THREE.Vector3(0, -0.04, 0)), L.dir.clone().setY(0.03).normalize());
      this.tipMat?.color.setHex(0x2a1d14);
      const smoke = this.smokeAt(c.clone().add(new THREE.Vector3(0, 0.12, 0)));
      const east = this.kneel.clone().add(new THREE.Vector3(8, 2.5, 0));
      this.ui.fade('black', 0, 2.2);
      this.playScene([
        // wide and low across the dead fire: the ring, the smoke, him beyond it
        { hold: 5.2, shot: () => ({ from: c.clone().addScaledVector(f, 5.5).addScaledVector(r, 1.4).add(new THREE.Vector3(0, 1.05, 0)), to: c.clone().addScaledVector(f, -0.6).add(new THREE.Vector3(0, 0.45, 0)), push: 0.03 }),
          run: () => { z.setLookTarget(c.clone().add(new THREE.Vector3(0, 0.1, 0))); z.setFace({ squint: 0.35 }); } },
        // his face from the fire's side, a little to his left (cover.close framed the back of his head here)
        { hold: 3.6, shot: () => { const h = new THREE.Vector3().setFromMatrixPosition(z.head.matrixWorld); return { from: h.clone().addScaledVector(f, 0.95).addScaledVector(r, -0.4).add(new THREE.Vector3(0, -0.08, 0)), to: h.clone().add(new THREE.Vector3(0, -0.04, 0)), push: 0.01 }; }, run: () => { z.setFace({ squint: 0.45, frown: 0.15 }); this.after(1.6, () => z.setFace({ blink: 1 })); this.after(1.85, () => z.setFace({ squint: 0.45 })); } },
        { hold: 2.6, shot: () => { const m = this.along(L.butt, L.dir, 1.25); return { from: m.clone().addScaledVector(f, -0.55).addScaledVector(r, 0.35).add(new THREE.Vector3(0, 0.35, 0)), to: m.clone(), push: 0.01 }; } },
        { hold: 3.4, shot: () => cover.mid(z, -0.6, 2.3), run: () => { audio.human('breath', 0.6); this.after(0.9, () => z.setLookTarget(east)); z.setFace({ squint: 0.25 }); } },
      ], () => {
        smoke(); this.dropStick(); z.setFace(null); z.setLookTarget(null); z.setLimbs(null); z.setKneel(false);
        s.flags['e1.dawn'] = true; s.flags.slept = true;
      });
    });
  }

  /** A thin grey thread off the ashes; returns how to put it away. */
  private smokeAt(at: THREE.Vector3) {
    const N = 40, g = new THREE.BufferGeometry(), pos = new Float32Array(N * 3);
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    // soft round puffs, not square points (the plain points read as a dotted white line, e169v4)
    const S = 32, px = new Uint8Array(S * S * 4);
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) { const d = Math.hypot(x - S / 2 + 0.5, y - S / 2 + 0.5) / (S / 2), k = (y * S + x) * 4; px[k] = px[k + 1] = px[k + 2] = 255; px[k + 3] = Math.round(255 * Math.max(0, 1 - d) ** 2); }
    const tex = new THREE.DataTexture(px, S, S, THREE.RGBAFormat); tex.magFilter = tex.minFilter = THREE.LinearFilter; tex.needsUpdate = true;
    const m = new THREE.PointsMaterial({ color: 0xa8a49c, map: tex, size: 0.35, transparent: true, opacity: 0.16, depthWrite: false });
    const pts = new THREE.Points(g, m); pts.frustumCulled = false;
    const t0 = performance.now();
    pts.onBeforeRender = () => {
      const k = (performance.now() - t0) / 1000;
      for (let i = 0; i < N; i++) {
        const a = (k * 0.18 + i / N) % 1, sw = Math.sin(i * 5.3 + k * 0.7) * 0.12 * a + a * a * 0.5;
        pos[i * 3] = at.x + sw; pos[i * 3 + 1] = at.y + a * 2.2; pos[i * 3 + 2] = at.z + Math.cos(i * 2.1 + k * 0.5) * 0.08 * a;
      }
      g.attributes.position.needsUpdate = true;
    };
    this.world.scene.add(pts);
    return () => { pts.removeFromParent(); g.dispose(); m.dispose(); tex.dispose(); };
  }
}
