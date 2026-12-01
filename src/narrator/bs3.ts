// Beyond Sagittarius: "The Entry", v4 (cool and nonchalant: no walk-in, he is at his desk when the light finds him; v3 notes follow): he talks to the player. Built on the
// acting reel's method (captured walk and sit, authored acting on the words, hands on the page, eyes on the lens):
// he walks in past us ("Sit. You're early."), sits at the Ledger's desk with the black hole in the window behind him,
// writes the sixth name, looks up and talks to us. The pull goes through the room behind him; it stops dead; he leans
// in; he shuts the Ledger and turns to the window, and the camera goes over him into the shadow and the title.
// The game's opening: Vault.entry plays it (the older entrance film is kept in vault.ts for reference only).
import * as THREE from 'three';
import type { Vault } from './vault';
import { Film, Shot, V, shoot, smooth as sm } from './entrance';
import { audio } from '../core/audio';
import { sceneSound } from '../core/soundscape';
import type { Page } from './entrance';
import type { Dir } from '../characters/character';

interface Inner {
  pullK: number; drift: number; lampK: number; glowK: number; leaf: THREE.Group; book: THREE.Group; page: Page;
  candle: THREE.Group; candleGlow: THREE.Sprite; candleBase: THREE.Object3D[]; lamp: THREE.SpotLight; lampG: THREE.Group;
  pagePoint(px: number, py: number, lift?: number): THREE.Vector3;
  palmOn(px: number, py: number): { at: THREE.Vector3; fingers: THREE.Vector3; palm: THREE.Vector3 };
}
const ROW6 = 470 + 5 * 96, BW2 = 0.95 / 2; // (BW2: half the Ledger's width, vault.ts BW)
/** Where in mz_sit_down (s) he stands at the stool, his steps there done: he waits there for the light, and sits from
 *  there (v5); SIT_DOWN: that clip's length (public/models/crew/anim_mz.json). */
const STAND = 2.85, SIT_DOWN = 4.7; // (2.85: both feet down and still there; at 2.55 his left heel was still up from the turn and that foot slid 2 to 5 cm as he sat, probe v5b)
/** The Ledger brought this much nearer him on the desk (m), so the page he turns standing is in his reach (v5). */
const NEAR = 0.05;
/** Seated, his left knee joint no higher than this over the seat (m; his knee and coat reach about 10 cm over the joint,
 *  the desk's underside is 26.5 cm over the seat). */
const KNEE_CAP = 0.12;
/** Which way his left elbow goes with the hand flat on the page (body space, x out on its side): a little out, down and
 *  back, by his side off the desk's near edge (the rig's own out-and-down laid the forearm along the desk top, q7). */
const PAGE_ELBOW: Dir = [0.35, -0.55, -0.75];
/** (v6) Standing in the sit's pose his knees were bent about 40 degrees (owner list): his hips this much higher (m) while
 *  he stands, his planted feet where they are, so his left leg is nearly straight and the right soft (165 / 154 deg). */
const STAND_LIFT = 0.048;
/** (v6) Seated, the captured seat tucks his left foot up behind him as on a rung, and it hung in the air: a footring on
 *  the stool's column under it (world height of its top, radius, m) and the ball of his foot kept on it. */
const RING_TOP = 0.43, RING_R = 0.25, TOE_SOLE = 0.07;

/** How long each line's take runs (s, measured from public/audio/vo/<lang>/mz.v3.N.ogg): the film's clock is laid out
 *  from them, so every language gets the same held beats (owner: "slow and dramatic, no need to rush"). */
const DUR: Record<string, number[]> = { en: [2.58,  1.86,  4.36,  3.69,  3.3,  3.36,  3.37], hi: [2.72,  2.35,  5.74,  5.77,  4.97,  4.43,  5.57], ur: [2.72,  2.33,  5.13,  5.86,  4.06,  4.21,  4.81] };
/** The film's clock for a language: the lines' seconds and the beats of the action round them. */
export function bs3Plan(lang = 'en') {
  const D = DUR[lang] ?? DUR.en, T: Record<string, number> = {}, L: number[] = [0];
  // (v4, owner 2026-11-28: "MegaZroN is very cool and nonchalant": he does not walk in. The Vault breathes first; the
  // lamp comes up on him already there at the side of his desk, reading the open Ledger; a glance at us as if we are
  // late, and he sits without ceremony on "Sit."; seated, he turns a page and writes)
  T.light = 9.0;                           // ~9 s of the Vault and the black hole first, then the light finds him
  // (v5: he stands AT the desk, in front of his stool, reading the open Ledger, and turns its page there: v4 stood him
  // where the captured sit starts, a step past the desk's end, the book out of his reach, and he walked the step along
  // the desk's edge into the sit, one foot pivoting 5.5 cm and his coat through the stool's top, probe q7)
  T.turn0 = T.light + 1.4; T.turn1 = T.turn0 + 1.9; // standing, he turns a page as the light comes up on him
  T.glance = T.turn1 + 1.0;                // reads the new page a moment; then a glance up at us
  L[1] = T.glance + 0.9;                   // "You're early. Sit."
  T.sit0 = L[1] + D[0] + 0.35;             // and he sits, no pause on the way
  T.seated = T.sit0 + SIT_DOWN - STAND;
  T.write0 = T.seated + 1.8;               // settled, a look at us, then the quill
  T.name0 = T.write0 + 0.4; T.name1 = T.name0 + 3.2;     // he takes his time over the sixth name
  L[2] = T.name1 + 0.6;                    // the quill pauses over the page on "They haven't left yet."
  T.found = L[2] + D[1] * 0.7;             // "yet": he looks up and finds us
  T.home0 = L[2] + D[1] + 1.6; T.home1 = T.home0 + 2.6; T.look = T.home1 + 0.9;
  L[3] = T.look + 2.4; L[4] = L[3] + D[2] + 2.2;
  T.pull0 = L[4] + D[3] + 2.4; L[5] = T.pull0 + 2.8; T.stop = L[5] + D[4] + 1.5;
  L[6] = T.stop + 3.0; T.lean0 = L[6] + D[5] + 1.0; L[7] = T.lean0 + 2.2;
  T.lean1 = L[7] + D[6] + 2.4;             // a held beat after the last line before he shuts the book
  T.hook = T.lean1 + 0.9; T.up = T.hook + 1.1; T.over = T.up + 0.9; T.shut = T.over + 1.5; T.free = T.shut + 1.8; // (slower round the edge and over: at 0.5 + 0.8 s the cover swung 1.5 m/s and his hand lagged it in the air, w2)
  T.hand = T.shut + 8.0; T.len = T.hand + 1.6;
  return { T, L, D };
}
/** The lines at their seconds (English; bs3Lines for the others). */
export const bs3Lines = (lang = 'en'): [string, number][] => bs3Plan(lang).L.slice(1).map((t, i) => [`mz.v3.${i + 1}`, +t.toFixed(2)]);
export const BS3_LINES = bs3Lines('en');

export function bs3Film(v: Vault, lang = 'en'): Film {
  const cam = v.camera, host = v.host, snd = v.snd, P = v as unknown as Inner, page = P.page;
  const win = V(0, 24, -96);
  const { T, L: LL } = bs3Plan(lang);
  const L = Object.fromEntries(LL.map((t, i) => [String(i), t])) as Record<string, number>;
  // where the stool stands (he faces +z, towards the lens; the window and the black hole are behind him)
  const S = V(0.2, 0, 2.6);
  let W = V(0, 0, 2.6), th = 0, laid = false, seatY = 0.87;
  const set = new THREE.Group();
  const wood = new THREE.MeshStandardMaterial({ color: 0x3a2016, roughness: 0.5 }), brass = new THREE.MeshStandardMaterial({ color: 0xb08a4a, roughness: 0.35, metalness: 0.9 });
  const stool = new THREE.Group(); set.add(stool);
  const tp = new THREE.Group();
  // (v5: a narrower top on one brass column and a foot: sitting, his coat passed 2 cm through the 19 cm top's rim, and
  // seated its hem hung through one of the four legs under it, probe v5b)
  { const top = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.045, 24), wood); top.position.y = -0.022; stool.add(top);
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.026, 1, 12), brass); leg.name = 'leg'; leg.position.set(0, -0.5, 0); stool.add(leg);
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.17, 0.025, 24), brass); base.name = 'base'; stool.add(base);
    // (v6) the footring: a brass hoop round the column at a seated foot's height, on three spokes (none under his foot)
    const ring = new THREE.Mesh(new THREE.TorusGeometry(RING_R, 0.009, 8, 48).rotateX(Math.PI / 2), brass); ring.name = 'ring'; stool.add(ring);
    for (const a of [-2.2, 0.0, 2.2]) { const sp = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, RING_R, 6).rotateZ(Math.PI / 2).translate(RING_R / 2, 0, 0), brass); sp.rotation.y = a; sp.name = 'spoke'; stool.add(sp); } }
  // a soft key from beside the lens and a cool fill, so his face is read against the window (v2's close-ups were back-lit)
  const key = new THREE.SpotLight(0xffe2bc, 0, 14, 0.5, 0.8, 1.2); key.position.set(-1.6, 3.0, 6.2); key.target.position.copy(S).setY(1.5); set.add(key, key.target);
  const fill = new THREE.PointLight(0x9ab0ff, 0, 8, 2); fill.position.set(2.2, 1.6, 4.6); set.add(fill);
  // the Vault's lectern (the Ledger, its hinged leaf, the inkwell, the hooded lamp) is brought round to stand in front of
  // him as his writing desk: its local +z is away from the writer, here towards us
  const desk = P.book.parent as THREE.Object3D;
  const keep = { book: P.book.position.clone(), desk: [desk.position.clone(), desk.rotation.y] as const, candle: P.candle.position.clone(), base: P.candleBase.map((o) => o.position.clone()), glow: P.candleGlow.position.clone(), lamp: P.lamp.position.clone(), lampT: P.lamp.target.position.clone() };
  const rot = (p: THREE.Vector3, a: number) => V(p.x * Math.cos(a) + p.z * Math.sin(a), p.y, -p.x * Math.sin(a) + p.z * Math.cos(a));
  const nibAt = (px: number, py: number, lift = 0) => P.pagePoint(px, py, lift);
  const INK = page.ink.filter((k) => k.t0 >= 0);
  const eye = () => v.eyesAt();
  let trk: THREE.Vector3 | null = null, reach0: THREE.Vector3 | null = null, lFrom: THREE.Vector3 | null = null;
  let eye0: THREE.Vector3 | null = null; const eyeHeld = () => eye0 ?? v.eyesAt();
  let shots: Shot[] = [];
  const walk0 = T.turn0 - 0.4; // (where the medium on him starts: v5, just before he turns the page standing)
  const cut2 = T.sit0 + 1.5;     // (the cut to the full figure as he comes down onto the stool)
  const lay = () => {
    const A = v.acting; if (!A || laid) return; laid = true;
    th = -A.seatYaw; const k = host.legScale;
    W = S.clone().sub(rot(V(A.seat[0] * k, 0, A.seat[2] * k), th));
    seatY = A.seat[1] * k - 0.125;
    // (its top 2.5 cm lower: his coat lay 2.2 cm into it as he sat, probe q3; and 3 cm more, v4: still 2 cm in, q4)
    const sy = seatY - 0.055; stool.position.set(S.x, sy, S.z);
    stool.traverse((c) => { if (c.name === 'leg') { c.scale.y = sy; c.position.y = -sy / 2; } if (c.name === 'ring' || c.name === 'spoke') c.position.y = RING_TOP - 0.009 - sy; if (c.name === 'base') c.position.y = -sy + 0.0125; });
    // the desk's top (1.08 up on the lectern, tipped 0.24) at a seated writer's elbows
    // (v5: back up the 6 cm v4 took off it: the contact probe's "forearm 3.5 cm in the top" was the coat over his left
    // knee, which the captured seat lifts into the top's underside (the vertex is skinned to the thigh; his forearm
    // stays 16 to 20 cm over the top), and lowering the top only put it further into his knee, probe v5b)
    const dy = seatY + 0.30 - 1.08; // (v4: 6 cm lower: seated, his forearms lay 3.5 cm into the top whenever a hand was on the Ledger, probe q6: it stood above his elbows)
    // (the top and the Ledger nearly flat for him, 0.04 rad instead of 0.24: tipped away from the writer its near edge stood
    // 9 cm higher than the page's middle and his writing forearm went 3.5 cm through it the whole time he sat, probe q4)
    { const tp = desk.children[0] as THREE.Mesh; tp.rotation.x = 0.04; P.book.rotation.x = 0.04; }
    desk.position.set(S.x, dy, S.z + 0.62); desk.rotation.y = 0; // (14 cm further put his forearms through its raised near edge, q3: the hands kept off it in the sit instead)
    const [, leg, foot] = desk.children as THREE.Mesh[];
    // (its pedestal stands under the far half of the top, its foot plate smaller: centred, the column went 16 cm into
    // the coat over his knees and 9 cm into his chest the whole time he sat, probe q1)
    if (leg && foot) { leg.scale.y = (0.52 * 2 + dy) / 1.04; leg.position.set(0, (0.52 * 2 + dy) / 2 - dy, 0.24); foot.position.set(0, 0.03 - dy, 0.24); foot.scale.set(0.72, 1, 0.72); }
    P.book.position.set(keep.book.x, keep.book.y, keep.book.z - NEAR);
    // his left arm keeps a sleeve's thickness over the desk's top and the Ledger's block (seated, the forearm by the
    // book lay 3.5 cm into the top, probe q7: the arm was set by the hand on the page alone)
    desk.updateWorldMatrix(true, true);
    { const top = desk.children[0] as THREE.Mesh, blk = P.book.children.find((c) => ((c as THREE.Mesh).geometry as THREE.BoxGeometry | undefined)?.parameters?.height === 0.06) as THREE.Mesh | undefined;
      host.setSolids([new THREE.Box3().setFromObject(top), ...(blk ? [new THREE.Box3().setFromObject(blk)] : [])], 'L'); }
    // the page he turns as the light finds him (v4): a leaf of the spread on the spine's hinge, its face the left
    // page's and its back the right page's, so it lies on each exactly and goes away where it lands (no pop)
    if (!tp.children.length) {
      const lp = P.leaf.children[0] as THREE.Mesh, rp = P.book.children[1] as THREE.Mesh;
      const a = new THREE.Mesh(lp.geometry, lp.material); a.position.x = BW2 / 2;
      const b = new THREE.Mesh(rp.geometry, rp.material); b.position.set(BW2 / 2, -0.0004, 0); b.rotation.z = Math.PI;
      tp.add(a, b); tp.name = 'turnPage';
    }
    tp.position.set(0, 0.0325, 0); tp.rotation.z = 0; tp.visible = false; P.book.add(tp);
    // the candle on the desk's far corner, the lamp over his left shoulder onto the page
    desk.updateWorldMatrix(true, true);
    // (out at the desk's corner, clear of his writing hand; its stick and wax go with the flame: take v3c showed a flame
    // floating over the desk on nothing)
    const c = desk.localToWorld(V(-0.68, 1.2, 0.26)); P.candle.position.set(c.x, c.y + 0.172, c.z); P.candleGlow.position.set(c.x, c.y + 0.195, c.z);
    P.candleBase.forEach((o, i) => o.position.copy(keep.base[i]).sub(keep.candle).add(P.candle.position));
    P.lamp.position.set(S.x + 0.7, seatY + 1.4, S.z + 0.2); P.lamp.target.position.copy(nibAt(1024, 600));
    const face = V(S.x, seatY + 0.95, S.z), cdl = P.candle.position.clone();
    // (pacing, owner 2026-11-28: "Make it more slow and dramatic, no need to rush, let the users connect with the
    // game": fewer cuts, each shot held long enough to read, slow pushes, a cut only when the action or a line asks)
    const homeAt = nibAt(INK[1].x + (INK[1].rtl ? -150 : 150), ROW6 - 50); // (the home column, either way round)
    shots = [
      // 1. the Vault in the dark and the black hole through the window, a long slow push down the room (no one yet)
      { t0: 0, t1: 6.8, a: V(S.x + 0.9, 1.25, S.z + 7.2), b: V(S.x + 0.55, 1.35, S.z + 5.9), la: V(0, 3.2, -9), lb: V(0, 2.9, -9), fov: [40, 37], breath: 0.4 },
      // 1a. the room he works in: the desk, the stool, the candle, the window behind (held, almost still); he is already
      // there in the dark at the desk, and the light comes up on him
      { t0: 6.8, t1: walk0, a: V(S.x + 2.6, 1.1, S.z + 4.6), b: V(S.x + 2.35, 1.13, S.z + 4.45), la: V(0, 1.5, 0), lb: V(-0.08, 1.46, 0.15), fov: [36, 35], breath: 0.5 },
      // 1b. standing at the desk he turns a page, glances up at us ("You're early. Sit.") and sits: a longer lens on
      // him that pushes in slowly
      { t0: walk0, t1: cut2, a: V(S.x + 1.9, 1.55, S.z + 3.9), b: V(S.x + 1.55, 1.5, S.z + 3.45), la: V(S.x, 1.4, S.z), fov: [25, 20], breath: 0.4 },
      // (the long lens stays on his face while he turns to the stool and goes down: from above, the turn showed his back
      // at a tilt beside the lectern, take v3c)
      // 2. he sits at the desk: full body, the black hole over his shoulder (from above the lectern, level: the
      // lens is not rolled, and it looks along him and not down across him)
      { t0: cut2, t1: T.write0, a: V(S.x + 1.9, 1.85, S.z + 3.7), b: V(S.x + 1.6, 1.8, S.z + 3.35), la: V(S.x - 0.05, 1.4, S.z), lb: V(S.x - 0.05, 1.25, S.z), fov: [38, 35], breath: 0.5 },
      // 3. from his front left over the desk: he writes the sixth name, the quill pauses, he looks up on "yet"
      { t0: T.write0, t1: T.home0 - 0.4, a: V(S.x + 0.95, seatY + 1.0, S.z + 1.45), b: V(S.x + 0.78, seatY + 0.98, S.z + 1.32), la: nibAt(1250, ROW6 - 40), lb: nibAt(1250, ROW6 - 40).lerp(face, 0.35), fov: [30, 28], f: [1.5, 1.35], ap: 0.008, breath: 0.4 },
      // 4. straight down on the Ledger: six names and homes, the sixth home being written (the frame is centred on the
      // home column and his hand lies off to the right of the line: take v3c, the hand covered "Eu..." as it was written)
      { t0: T.home0 - 0.4, t1: T.look, up: V(0, 0, 1), a: homeAt.clone().add(V(0, 0.6, 0)), b: homeAt.clone().add(V(0, 0.55, 0)), la: homeAt, fov: [34, 33], ap: 0.006, breath: 0.3 },
      // 5. across the desk, his hands in frame: he lays the quill down, looks up slowly and tells us who they are
      { t0: T.look, t1: L['3'] + 2.0, a: V(S.x + 0.34, seatY + 0.66, S.z + 2.7), b: V(S.x + 0.28, seatY + 0.67, S.z + 2.42), la: face.clone().setY(seatY + 0.62), fov: [28, 27], f: [2.6, 2.32], ap: 0.006, breath: 0.4 },
      // 5b. "One holiday past a black hole": low across the desk, looking up past him to the black hole in the window
      { t0: L['3'] + 2.0, t1: L['4'] - 0.3, a: V(S.x + 0.95, seatY + 0.36, S.z + 2.75), b: V(S.x + 0.82, seatY + 0.38, S.z + 2.55), la: V(S.x - 0.25, seatY + 1.45, S.z - 1.0), lb: V(S.x - 0.2, seatY + 1.5, S.z - 1.0), fov: [38, 37], breath: 0.4 },
      // 5c. "I've read how this ends": closer, from his other side, a slow drift round to the front, held through the
      // silence after the line
      { t0: L['4'] - 0.3, t1: T.pull0, a: V(S.x - 0.42, seatY + 0.72, S.z + 2.1), b: V(S.x - 0.08, seatY + 0.74, S.z + 1.9), la: face.clone().setY(seatY + 0.66), fov: [26, 24], f: [2.1, 1.92], ap: 0.007, breath: 0.4 },
      // 6. the pull: low behind his left shoulder towards the window, the slips skating away across the floor under the
      // black hole
      { t0: T.pull0, t1: T.pull0 + 2.3, a: V(S.x - 1.3, 0.55, S.z + 0.9), b: V(S.x - 1.2, 0.6, S.z + 0.66), la: V(-0.3, 0.6, -3.5), lb: V(-0.25, 0.85, -4.5), fov: [44, 43], breath: 0.8 },
      // 6b. the candle on his desk from the side, close: its flame lies over towards the window
      { t0: T.pull0 + 2.3, t1: T.pull0 + 4.0, a: cdl.clone().add(V(-0.3, 0.1, 0.2)), b: cdl.clone().add(V(-0.27, 0.1, 0.18)), la: cdl.clone().add(V(0, 0.02, -0.02)), fov: [32, 31], f: [0.38, 0.35], ap: 0.01, breath: 0.3 },
      // 7. back to him, closer: hair and coat leaning to the window, his palm holding the page down
      { t0: T.pull0 + 4.0, t1: T.stop, a: V(S.x + 0.3, seatY + 0.8, S.z + 1.95), b: V(S.x + 0.22, seatY + 0.82, S.z + 1.72), la: face.clone().setY(seatY + 0.78), fov: [27, 26], f: [1.9, 1.7], ap: 0.01, breath: 0.9 },
      // 8. it stops dead: close, held where his eyes are at the cut, through the silence and the next line
      { t0: T.stop, t1: T.lean0, origin: eyeHeld, a: V(0.14, -0.04, 1.2), b: V(0.1, -0.03, 1.08), la: V(0, -0.035, 0), fov: [21, 20], f: [1.2, 1.08], ap: 0.012, breath: 0.5 },
      // 9. he leans in: the lens holds its place and he comes to it; held after the last line
      { t0: T.lean0, t1: T.lean1, origin: eyeHeld, a: V(0.1, -0.03, 1.06), b: V(0.08, -0.03, 1.0), la: V(0, -0.04, 0), fov: [20, 19], f: [1.05, 0.82], ap: 0.014, breath: 0.5 },
      // 10. he shuts the Ledger: from his left, the cover and his hand in the frame with his face (the whole arc of the
      // cover reads, his fingers on its edge, then his palm on its back)
      { t0: T.lean1, t1: T.shut + 1.2, a: V(S.x + 0.95, seatY + 1.05, S.z + 2.3), b: V(S.x + 0.85, seatY + 1.08, S.z + 2.15), la: V(S.x + 0.05, seatY + 0.62, S.z + 0.45), lb: V(S.x, seatY + 0.66, S.z + 0.4), fov: [36, 35], breath: 0.4 },
      // 11. over him into the window: the photon ring, the shadow, the hand-over to the title (slow)
      { t0: T.shut + 1.2, t1: T.len, a: V(S.x + 0.85, seatY + 1.08, S.z + 2.15), via: V(S.x, 3.0, S.z - 0.6), b: V(0.08, 3.5, -6.2), la: face.clone().setY(seatY + 0.8), lb: win, look: [0, 0.35], fov: [35, 3.2], ease: 'in' },
    ];
  };
  let bed = false, hold = -1, sub = -1, rise = -1, low = -1, back = -1, cut = false, shut = false, grow = false, swell = false, fade = false;
  const beat = (t: number, t0: number, t1: number, inn = 0.22, out = 0.5) => sm(t0 - inn, t0, t) * (1 - sm(t1, t1 + out, t));
  return {
    len: T.len, handover: T.hand, lines: [],
    start: () => {
      v.scene.add(set); void v.loadActing(); laid = false; eye0 = null; trk = null; reach0 = null; lFrom = null;
      P.lampG.visible = false; // (its hood and bulb flared over the right of every medium shot, take r7; its light stays)
      host.root.position.set(0, -50, 0);
      key.intensity = 0; fill.intensity = 0;
      P.drift = 0; P.pullK = 0; P.lampK = 1; P.glowK = 0; P.leaf.rotation.z = 0;
      // the sixth name and its home, on this film's clock
      if (INK[0]) { INK[0].t0 = T.name0; INK[0].t1 = T.name1; } if (INK[1]) { INK[1].t0 = T.home0; INK[1].t1 = T.home1; }
      sceneSound({ music: null, beds: {} });
      bed = cut = shut = grow = swell = fade = false; hold = sub = rise = low = back = -1;
      host.setFace(null); page.draw(0);
    },
    frame: (ft) => {
      lay();
      if (!laid) { cam.position.set(S.x + 2, 1.3, S.z + 4.5); cam.lookAt(S.x, 1.1, S.z); return; }
      const A = v.acting!, dSit = A.clips.mz_sit_down.dur, tSit = ft - T.sit0 + STAND, seated0 = T.sit0 + dSit - STAND;
      // --- the body: the captured walk in, the captured sit, the seated loops; the talk loop's hands under the lines ---
      const perf: { name: string; time: number; w: number; loop?: boolean }[] = [];
      { const up = sm(T.light, T.light + 2.4, ft); key.intensity = 34 * up; fill.intensity = 5 * up; }
      host.root.position.copy(W); host.root.rotation.y = th;
      // (v4: no walk-in. v5: he stands at the desk, in front of his stool, from the first frame, in the sit's own pose
      // where its steps there are done (STAND), so the sit starts from exactly where he stands: no step, no slide)
      if (ft < T.sit0) { perf.push({ name: 'mz_sit_down', time: STAND, w: 1 }); v.setPose('stand'); }
      if (ft >= T.sit0) {
        const wIn = 1;
        // his hands talk a little on the lines he says to us across the desk; still for the pull and the close-ups
        const talk = 0.5 * sm(T.look + 0.6, T.look + 1.4, ft) * (1 - sm(T.pull0 - 0.6, T.pull0 + 0.4, ft));
        if (ft < seated0 - 0.3) perf.push({ name: 'mz_sit_down', time: tSit, w: wIn });
        else {
          const u = sm(seated0 - 0.3, seated0 + 0.3, ft);
          perf.push({ name: 'mz_sit_down', time: tSit, w: 1 - u });
          perf.push({ name: 'mz_sit_idle', time: ft - seated0, w: u * (1 - talk * 0.85), loop: true });
          if (talk > 0) perf.push({ name: 'mz_sit_talk', time: ft - seated0, w: u * talk * 0.85, loop: true });
        }
        v.setPose(tSit > 2.6 ? 'sit' : 'stand');
      }
      // his feet stay where they land through the walk, the stop, the cross into the sit and its steps and seated (the seated loop's feet shuffled 2 to 3 cm over the floor)
      host.setPlant(true);
      // (v5) seated, his left knee kept under the desk's underside (the captured seat lifts it 6 cm into it every 11 s, probe v5b)
      host.setKneeCap('L', ft > T.sit0 + 0.5 ? seatY + KNEE_CAP : null);
      // (v6) standing, his knees nearly straight (the lift eases out as the sit starts down); seated, his left foot on the footring
      host.setHipsLift(STAND_LIFT * (1 - sm(T.sit0, T.sit0 + 0.7, ft)));
      host.setFootRest('L', ft > T.seated - 0.5 ? { c: V(S.x, RING_TOP, S.z), r: RING_R, sole: TOE_SOLE } : null);
      host.perform(perf.length ? perf : null);
      if (ft < T.stop) eye0 = null; else if (!eye0) eye0 = v.eyesAt().clone();
      { const hp = v.eyesAt(); trk = trk && trk.distanceTo(hp) < 1.2 ? trk.lerp(hp, 0.12) : hp.clone(); } // (snaps when he first comes into the room)
      shoot(shots, ft, cam, (t) => (t >= walk0 && t < cut2 && trk ? trk.clone().add(V(0, -0.28, 0)) : null));
      page.draw(ft);
      // --- the Ledger's leaf: the page lifts in the pull under his palm; he lifts the cover by its edge, brings it up
      // over and lays it shut with his palm on its back (set before the hands: they ride it) ---
      const lift = ft < T.stop ? sm(T.pull0 + 2, T.pull0 + 4.5, ft) * (0.08 + 0.05 * Math.sin(ft * 13) + 0.03 * Math.sin(ft * 29)) : 0;
      const LID = Math.PI * 0.985;
      // (up to about 100 degrees by its edge, a still beat at the top while his hand comes round, then laid shut)
      // (lifted by the edge only to ~30 degrees, held near 40 while the hand slides under it onto its back: at 100 the edge of this 0.95 m Ledger is half a metre up and his hand
      // fell 19 cm short of it, probe p3; then his hand goes round the edge onto the back and carries it over from there)
      const theta = ft < T.up ? 0.55 * sm(T.hook, T.up, ft) : ft < T.over ? 0.55 + 0.2 * sm(T.up, T.over, ft) : 0.75 + (LID - 0.75) * sm(T.over, T.shut, ft);
      P.leaf.rotation.z = lift + Math.min(LID, theta);
      P.leaf.updateWorldMatrix(true, false);
      // the turned page: carried by his fingers over the spine to about 110 degrees, then it falls the rest by itself
      // (v6: carried to 80 degrees, not 100, and held nearer the spine as it rises: lifted by its outer edge to 100 degrees
      // the page's edge came to his own shoulder, the arm folded flat and the elbow flipped 16 cm in a frame, probe v5f)
      const CARRY = 1.4, tc = T.turn0 + 1.2;
      const tpA = ft < tc ? CARRY * sm(T.turn0, tc, ft) : CARRY + (Math.PI - CARRY) * Math.pow(Math.min(1, (ft - tc) / (T.turn1 - tc)), 1.7);
      tp.visible = ft > T.turn0 - 0.05 && ft < T.turn1; tp.rotation.z = Math.min(Math.PI, tpA); tp.updateWorldMatrix(true, true);
      if (!shut && ft >= T.shut) { shut = true; snd.thump(0.7, 80); audio.sample('leather', 0.8, { at: { x: S.x, y: 1.2, z: S.z + 0.6 }, near: 2, tag: 'mz' }); }
      P.pullK = ft < T.stop ? sm(T.pull0, T.pull0 + 3, ft) * (0.85 + 0.15 * Math.sin(ft * 3.3)) : 0;
      // --- hands ---
      const nibP = page.nib(ft);
      const seated = ft > T.seated - 0.6; // (v5: the quill comes up off his lap and hovers over the page as he settles: resting in the clip's hand, its end lay 3.4 cm in the desk's near edge, probe v5c)
      const rest = nibAt(1880, 900, 0.012);
      // the right hand: the nib on the name, lifted and paused over the page on line 2, the home, then the quill laid
      // down at his right; a finger's lift on "decide". The hand lies off to the right of the line it writes.
      if (ft < T.look + 0.5) v.hand.pose(V(0.3, -0.55, 1), V(0.7, -0.68, 0.05)); // (the hand more on its side: the curled fingers stay off the page)
      else v.hand.pose(V(0, -0.5, 1), V(0.35, -0.9, 0.1));
      const nameEnd = page.nib(T.name1 - 0.02) ?? [INK[0].x + (INK[0].rtl ? -200 : 200), ROW6 - 28], homeEnd = page.nib(T.home1 - 0.02) ?? [INK[1].x + (INK[1].rtl ? -300 : 300), ROW6 - 20];
      let right: THREE.Vector3 | null = null;
      // (the reach to the page starts from where the quill is in his hand as he settles, not in one frame: the probe
      // measured the hand jump 34 cm a frame onto the page on main)
      if (!seated) reach0 = null; else if (!reach0) { v.quill.updateWorldMatrix(true, false); reach0 = v.quill.localToWorld(V(0, -0.022, 0)); }
      if (seated && ft < T.home1 + 0.15) {
        if (nibP) right = nibAt(nibP[0], nibP[1]);
        else if (ft < T.name0) right = nibAt(INK[0].x + (INK[0].rtl ? 10 : -10), ROW6 - 28, 0.02 * (1 - sm(T.write0 - 0.3, T.name0, ft)) + 0.004 + 0.03 * (1 - sm(T.write0 - 0.9, T.write0 - 0.3, ft)));
        else if (ft >= T.home1 - 0.05) right = nibAt(homeEnd[0], homeEnd[1], 0.01 * sm(T.home1 - 0.05, T.home1 + 0.15, ft)); // (the home written: it stays at its end and lifts; it went back to the home's start for 0.15 s, 9 cm a frame, probe p7)
        else { // between the name and the home: the quill lifts, holds still over the page, then goes to the home column
          const k = sm(T.home0 - 1.1, T.home0 - 0.05, ft), hop = Math.sin(Math.PI * k) * 0.02;
          right = nibAt(nameEnd[0] + (INK[1].x + (INK[1].rtl ? 10 : -10) - nameEnd[0]) * k, nameEnd[1] + (ROW6 - 28 - nameEnd[1]) * k, 0.03 * sm(T.name1, T.name1 + 0.5, ft) * (1 - sm(T.home0 - 0.4, T.home0, ft)) + hop + 0.003);
        }
        if (reach0 && ft < T.seated + 1.0) { const k = sm(T.seated - 0.6, T.seated + 1.0, ft); right = reach0.clone().lerp(right!, k).add(V(0, 0.1 * Math.sin(Math.PI * k), 0)); } // (v5: up over the desk's edge on the way: straight, the quill's end went 3 cm through it, probe v5b)
      } else if (seated) { // (and the quill stays laid down in his hand to the end: let go at T.free the arm jumped back to the clip, probe p7)
        const lift7 = 0.025 * beat(ft, L['7'] + 0.1, L['7'] + 0.5, 0.15, 0.3), k = sm(T.home1 + 0.15, T.look + 0.6, ft);
        right = nibAt(homeEnd[0], homeEnd[1], 0.01).lerp(rest, k).add(V(0, Math.sin(k * Math.PI) * 0.04 + lift7, 0));
      }
      // the left hand: flat on the left page while he talks; held down on the lifting page in the pull; a small
      // open-handed shrug on "I don't decide which"; then he takes the cover's edge, lifts it, comes round over its top
      // edge onto its back and lays it shut, and rests there a moment before he lets go
      const shrug = beat(ft, L['6'] + 0.2, L['6'] + 1.3, 0.35, 1.0);
      type Hold = { at: THREE.Vector3; fingers: THREE.Vector3; palm: THREE.Vector3; rigid?: boolean; elbow?: Dir };
      let left: Hold | null = null;
      const lq = P.leaf.getWorldQuaternion(new THREE.Quaternion());
      const onLeaf = (x: number, y: number, z: number) => P.leaf.localToWorld(V(x, y, z));
      const leafDir = (x: number, y: number, z: number) => V(x, y, z).normalize().applyQuaternion(lq);
      const E = BW2 + 0.02, zc = -0.07;
      // leaf-local: the palm on the open page; fingertips hooked over the outer edge; the palm on the cover's back
      const pageHold = (): Hold => { const p = P.palmOn(640, 740); p.at.addScaledVector(leafDir(0, 1, 0), 0.024 + 0.035); // (v5: 3.5 cm more: his ring and little fingers' ends still lay 2.5 to 3.5 cm under the page, probe v5b diag) // (the palm a little higher: its fingertips went 3 cm into the Ledger's block, probe p3)
         p.at.y += 0.06 * shrug; p.palm.lerp(V(0.7, 0.5, 0.4).normalize(), shrug * 0.7).normalize(); return { ...p, elbow: PAGE_ELBOW }; }; // (v5: the shrug's palm turned out and up, not straight over: through the flip the wrist rolled and the thumb jumped 16 cm, probe v5c)
      const hookHold = (): Hold => ({ at: onLeaf(E - 0.085, 0.075, zc), fingers: leafDir(1, -0.3, 0.12), // (v5: higher, the fingers less steeply over the edge: their ends went 3.5 cm into the desk beside the book, probe v5b)
         palm: leafDir(0.35, -1, 0), rigid: true });
      const backHold = (press = 0): Hold => ({ at: onLeaf(0.26, -0.038 - 0.03 + press, zc), // (v5: 3 cm further off the cover's back: the little finger's end lay 2.8 cm into the shut book, probe v5b)
         fingers: leafDir(0.25, 0, 1), palm: leafDir(0, 1, 0), rigid: true });
      const mixH = (a: Hold, b: Hold, k: number): Hold => ({ at: a.at.lerp(b.at, k), fingers: a.fingers.lerp(b.fingers, k).normalize(), palm: a.palm.lerp(b.palm, k).normalize(), rigid: true, elbow: k > 0.5 ? b.elbow : a.elbow });
      // (v6: the hold taken 0.3 s before the reach starts, on the hand where it is: its critically damped ease was still at 0.9 as
      // the hand came over the page's edge and his little finger dipped 3 cm into the desk beside the Ledger, probe v6c)
      if (ft < T.turn0 - 1.1) lFrom = null;
      // (v5) standing at the desk he turns a page: his left hand comes to the leaf's outer edge near him, carries the page
      // over the spine, lets it fall onto the right page and rests flat on the left page while he reads; it lets go as he
      // sits, and comes back onto the page once he is down, where it stays while he writes and talks
      const onTP = (x: number, y: number, z: number) => tp.localToWorld(V(x, y, z));
      const tq = tp.getWorldQuaternion(new THREE.Quaternion());
      const tpDir = (x: number, y: number, z: number) => V(x, y, z).normalize().applyQuaternion(tq);
      const edgeIn = 1 - 0.42 * sm(T.turn0, tc, ft); // (the hand slides in along the page towards the spine as it lifts)
      const edgeHold = (): Hold => ({ at: onTP((BW2 + 0.03) * edgeIn, 0.07, -0.53 / 2 + 0.09), // (v5: over and past the page's edge: at the edge itself his hand went 3 cm into the Ledger's block, probe v5b)
         fingers: tpDir(-1, 0.05, 0.3), palm: tpDir(0.15, -1, 0), rigid: true }); // (v5c: higher and the fingers level: the little finger's end still lay 3 cm in the page block as he took the page)
      if (ft > T.turn0 - 1.1 && ft < T.lean1) { // (v5: his hand stays on the page as he sits: let go, the clip's own arm swung it 3.5 cm through the desk's edge, probe v5b)
        if (!lFrom) { const hl = host.root.getObjectByName('handL'); lFrom = hl ? hl.getWorldPosition(V(0, 0, 0)) : edgeHold().at; }
        // (up and over the desk's edge and the Ledger's corner on the way, not through them, probe v5b)
        // (v6e: up to the page's height early and down onto the edge from above: on a straight line from his side with the
        // arc over by k 0.87, his hand came in 2 to 3 cm low and the little finger went into the desk beside the Ledger, probe v6c/d)
        if (ft < T.turn0) { const k = sm(T.turn0 - 0.8, T.turn0, ft), ky = 1 - (1 - k) ** 3; left = edgeHold(); const to = left.at.clone(); left.at = lFrom.clone().lerp(to, k); left.at.y = lFrom.y + (to.y - lFrom.y) * ky + 0.1 * Math.sin(Math.PI * k); }
        else if (ft < tc) left = edgeHold();
        else { // the page falls from his fingers; his hand down flat on the left page
          tp.rotation.z = CARRY; tp.updateWorldMatrix(true, true); const e = edgeHold(); tp.rotation.z = Math.min(Math.PI, tpA); tp.updateWorldMatrix(true, true);
          left = mixH(e, pageHold(), sm(tc, tc + 0.9, ft));
        }
      } else if (ft >= T.lean1 && ft < T.hook) { const k = sm(T.lean1, T.hook, ft); left = mixH(pageHold(), hookHold(), k); left.at.y += 0.04 * Math.sin(Math.PI * k); } // (v5: lifted on the way to the cover's edge: slid along the page, the little finger's end went 3 cm in, probe v5e)
      else if (ft >= T.hook && ft < T.up) left = hookHold();
      else if (ft >= T.up && ft < T.over) {
        // round the top edge: out past the edge, then onto the back
        const k = sm(T.up, T.over, ft), h = hookHold(), b2 = backHold(), out = { at: onLeaf(E - 0.03, -0.075, zc), fingers: leafDir(-0.3, 0.2, 1), palm: leafDir(0.9, 0.4, 0), rigid: true }; // (v5: the palm round by its side, not over: the thumb jumped 11 cm, probe v5c) // (under the lifted edge, not round its top: there the hand fell 19 cm short, probe p4)
        // (one smooth curve through the three, not two eased halves: at the joint the fingers moved 9 cm a frame, probe p7)
        const bz = (a: THREE.Vector3, m: THREE.Vector3, c: THREE.Vector3) => a.clone().multiplyScalar((1 - k) * (1 - k)).addScaledVector(m, 2 * k * (1 - k)).addScaledVector(c, k * k);
        left = { at: bz(h.at, out.at, b2.at), fingers: bz(h.fingers, out.fingers, b2.fingers).normalize(), palm: bz(h.palm, out.palm, b2.palm).normalize(), rigid: true };
      } else if (ft >= T.over) left = backHold(-0.006 * beat(ft, T.shut, T.shut + 0.2, 0.15, 0.6)); // (and it stays on the shut book: let go at T.free the arm swung back to the clip's pose, 13 cm a frame, probe p6)
      if (left && !left.elbow) left.elbow = PAGE_ELBOW; // (one way for his left elbow through every hold: switched between holds, it swung)
      v.hand.set(right, left);
      // (flat on the page: at 0.55 the fingertips curled 3 cm into the Ledger, probe on main; the curl round the cover's
      // edge comes and goes over 0.4 s: switched in a frame, the fingers jumped 12 cm, probe p3)
      host.setGrip('L', ft < T.turn0 - 0.8 ? null : { shape: 'relaxed', amount: 0.1 + 0.85 * sm(T.hook - 0.45, T.hook, ft) * (1 - sm(T.up, T.up + 0.9, ft)) + 0.15 * sm(T.up, T.over, ft) });
      // --- eyes: the page as he reads and turns it; us, a glance, as the light finds him; down to the stool as he sits; us; the nib, then us on
      // "yet", the nib for the home; us (looked up to slowly); the slips in the pull; his hand on the cover; the window ---
      const onNib = nibP ? nibAt(nibP[0], nibP[1]) : right ?? nibAt(INK[1].x + (INK[1].rtl ? -120 : 120), ROW6);
      // (v5: standing he reads the left page, follows the page he turns, reads the right; then us, the stool, us, the page)
      const gaze = ft < T.turn0 - 0.5 ? nibAt(700, 640) : ft < T.turn1 ? onTP(BW2 * 0.55, 0, 0) : ft < T.glance ? nibAt(1350, 620) : ft < T.sit0 + 0.3 ? cam.position : ft < T.seated - 0.7 ? V(S.x, 0.2, S.z + 0.4)
        : ft < T.write0 - 0.7 ? cam.position : ft < T.write0 - 0.2 ? nibAt(INK[0].x, ROW6) : ft < T.found ? onNib : ft < T.home0 - 0.6 ? cam.position : ft < T.look ? onNib
        : ft > T.pull0 + 1.2 && ft < T.pull0 + 4.0 ? V(S.x - 0.9, 0.1, S.z - 1.2) // (on the slips until the cut back to him: in the candle insert he must not look into its lens)
        : ft > T.lean1 && ft < T.shut + 0.5 ? (left?.at ?? cam.position) : ft >= T.shut + 0.5 ? V(S.x - 7, 2.6, S.z + 0.5) : cam.position;
      host.setLookTarget(gaze);
      // looks up slowly (the eyes lead, the head follows); the snap only where it stops dead
      host.setGazeRate(ft > T.glance - 0.1 && ft < T.glance + 1.0 ? 1.4 : ft > T.found - 0.1 && ft < T.found + 1.2 ? 1.5 : ft > T.look - 0.1 && ft < T.look + 1.6 ? 1.2 : ft > T.stop && ft < T.stop + 0.5 ? 6 : null);
      // --- the face and the head on the words (word times from tools/tts/visemes.py, en) ---
      const w3 = L['3'], w4 = L['4'], w5 = L['5'], w6 = L['6'], w7 = L['7'];
      const found = beat(ft, T.found, T.found + 0.5, 0.35, 1.0);                         // "yet": he finds us, brows up
      const six = beat(ft, w3 + 0.05, w3 + 0.2, 0.16, 0.35);                             // "Six": the smallest nod
      const hole = beat(ft, w3 + 1.0, w3 + 1.9, 0.3, 0.9);                               // (v4 word times) "a black hole": head a touch to one side, one brow
      const read = beat(ft, w4 + 0.1, w4 + 1.6, 0.3, 0.6);                               // "I've read how this ends": chin down, eyes up
      const more = beat(ft, w4 + 1.5, w4 + 3.3, 0.25, 1.2);                              // "more than one way": the half smile, held into the silence
      const pull = P.pullK;
      const most = beat(ft, w5 + 0.5, w5 + 1.3, 0.3, 0.5);                               // "somebody you like": one brow
      const home = beat(ft, w5 + 1.3, w5 + 2.6, 0.2, 1.0);                               // "doesn't come home": still, a slow blink
      const which = beat(ft, w6 + 0.2, w6 + 1.4, 0.3, 0.5);                              // "I don't decide which": a shrug, a turn of the head
      const write = beat(ft, w6 + 1.2, w6 + 2.2, 0.2, 0.6);                              // "I only write it down": a nod down at the book
      const lean = sm(T.lean0, T.lean0 + 1.6, ft) * (1 - sm(T.lean1, T.lean1 + 1.2, ft));
      const smile = beat(ft, w7 + 1.0, w7 + 3.0, 0.5, 1.2);                              // "Try not to enjoy it.": the smallest smile, held
      const look0 = beat(ft, T.glance + 0.3, L['1'] - 0.1, 0.6, 0.3);                   // the glance up before he speaks: unhurried, a touch amused
      const early = beat(ft, L['1'] + 0.5, L['1'] + 1.3, 0.2, 0.8);                   // "You're early.": one brow, a dry look
      const threat = 0 * beat(ft, w5 + 0.6, w5 + 2.0, 0.4, 1.0); // (v4: no narrowing into a threat, the line is said plainly)                             // "somebody you like doesn't come home": the eyes narrow
      // (owner list: more head acting on the key lines: the nods and turns about 1.5 times what they were, a dry tilt on
      // "You're early." and the head lowered a little into the threat on "doesn't come home")
      host.setAct({
        nod: 0.08 * six + 0.11 * read + 0.09 * write + 0.07 * lean - 0.06 * found, // (cool and nonchalant, owner 2026-11-28: no head lowered into a threat; the line is said plainly)
        turn: 0.09 * which - 0.045 * smile + 0.03 * early,
        tilt: 0.1 * hole - 0.07 * more + 0.06 * which - 0.05 * smile + 0.03 * look0 + 0.045 * early,
        chestNod: 0.02 * six + 0.02 * write,
        chestTilt: 0.02 * hole,
        shoulderL: 0.08 * shrug + 0.02 * hole, shoulderR: 0.06 * shrug,
      });
      host.setFace({
        brow_up: 0.6 * found + 0.25 * six + 0.3 * which,
        brow_upR: 0.55 * early,
        cheek: 0.12 * threat + 0.25 * smile + 0.18 * more,
        brow_upL: 0.55 * hole + 0.45 * most + 0.3 * more,
        brow_down: 0.3 * read + 0.22 * lean * (1 - smile) + 0.25 * pull + 0.05 * threat + 0.15 * look0,
        squint: 0.14 * read + 0.16 * lean + 0.26 * smile + 0.12 * threat + 0.14 * early + 0.16 * look0,
        blink: ft > w5 + 2.3 && ft < w5 + 2.55 ? 0.95 : undefined,
        smileL: 0.5 * more + 0.48 * smile + 0.3 * early + 0.12 * look0,
        smile: 0.1 * smile,
        frown: 0.12 * pull + 0.12 * home,
      });
      // (v4: seated he sits back a little while he talks to us, and leans in only once, on "Try not to enjoy it.")
      const back4 = sm(T.look + 1.0, T.look + 2.6, ft) * (1 - sm(T.pull0 - 1.0, T.pull0, ft));
      // (v5: standing, a small lean over the desk while his hand takes the page and lays it over)
      const over = beat(ft, T.turn0 - 0.3, T.turn0 + 1.6, 0.7, 1.2);
      host.setLean(0.07 * over - 0.05 * back4 + 0.2 * lean + 0.06 * sm(T.write0, T.write0 + 0.8, ft) * (1 - sm(T.look - 0.4, T.look + 0.4, ft)) + 0.08 * sm(T.lean1, T.hook, ft) * (1 - sm(T.shut, T.free + 0.6, ft)));
      // --- sound ---
      snd.scratch(page.writing(ft), ft, 0.08);
      // (room tone first; the bowed chord comes in under it slowly and grows as he talks to us, owner: "let the users
      // connect": 0 to 0.14 over ~12 s from 3 s, to 0.2 from the look)
      if (!bed && ft > 0.2) { bed = true; sceneSound({ music: null, beds: { amb_room: 0.5 } }); }
      if (hold < 0 && ft > 3) hold = snd.hold([73.42, 110.0, 146.83], 0.14, 12);
      if (!grow && ft > T.look) { grow = true; snd.fade(hold, 0.2, 8); }
      if (back < 0 && ft > L['6'] + 0.4) back = snd.hold([55.0, 82.41, 110.0], 0.09, 6); // (after the dead stop: a thread of the chord back under line 6)
      if (sub < 0 && ft > T.pull0) { sub = snd.hold([36.7, 55.0], 0.0, 1, 'sine', 200); snd.fade(sub, 0.55, 6); audio.sample('rumble', 0.55, { tag: 'mz', dur: T.stop - T.pull0 }); rise = snd.hold([220, 233.08], 0.0, 1, 'sawtooth', 900); snd.fade(rise, 0.06, 6); snd.bend(rise, 1.5, 8); }
      if (ft > T.pull0 + 1.5 && ft < T.stop) { if (Math.random() < pull * 0.18) snd.burst(1800 + Math.random() * 2400, 6, 0.04, 0.06 * pull); if (lift > 0.05 && Math.random() < 0.3) snd.burst(500 + Math.random() * 400, 1.2, 0.08, 0.05); }
      if (!cut && ft >= T.stop) { cut = true; for (const id of [hold, sub, rise]) snd.fade(id, 0, 0); audio.stopTag('mz', 0.05); audio.bedLevel('amb_room', 0, 0.05); }
      if (low < 0 && ft >= T.shut) { low = snd.hold([36.71, 55.0, 73.42], 0.26, 2.5); snd.fade(back, 0, 2); audio.bedLevel('amb_room', 0.4, 1.2); }
      // the swell into the title as the lens goes over him into the shadow, then it gives way to the title
      if (!swell && ft >= T.shut + 1.2) { swell = true; snd.fade(low, 0.44, 6); }
      if (!fade && ft >= T.hand) { fade = true; snd.fade(low, 0, 3.4); audio.bedLevel('amb_room', 0, 3); }
    },
    stop: () => {
      v.scene.remove(set); P.book.remove(tp); P.lampG.visible = true; P.pullK = 0; host.perform(null); host.setPlant(false); host.setKneeCap('L', null); host.setHipsLift(0); host.setFootRest('L', null); host.setLean(0); host.setFace(null); host.setAct(null); host.setGrip('L', null); v.hand.set(null); v.hand.pose(V(0, -0.5, 1), V(0.35, -0.9, 0.1));
      desk.position.copy(keep.desk[0]); desk.rotation.y = keep.desk[1];
      P.book.position.copy(keep.book); host.setSolids([]);
      (desk.children[0] as THREE.Mesh).rotation.x = 0.24; P.book.rotation.x = 0.24;
      const [, leg, foot] = desk.children as THREE.Mesh[]; if (leg && foot) { leg.scale.y = 1; leg.position.set(0, 0.52, 0); foot.position.set(0, 0.03, 0); foot.scale.set(1, 1, 1); }
      P.candle.position.copy(keep.candle); P.candleBase.forEach((o, i) => o.position.copy(keep.base[i])); P.candleGlow.position.copy(keep.glow); P.lamp.position.copy(keep.lamp); P.lamp.target.position.copy(keep.lampT);
    },
  };
}
