import * as THREE from 'three';

/**
 * Work motions shared by the scenes and the animation probe (dev/animqa.ts runs the same paths on every body), so what
 * is measured is what is played. Each returns the hands' holds for a time in the work, in the world.
 *
 * The rules they are made to (tools/anim_qa.py checks them, src/characters/lapqa.ts measures them): the hands at the
 * height of the thing worked, never working at the lap (no periodic motion within 35 cm in front of the pelvis and under
 * the belt); the arms working from the shoulders, the body leaning in; strokes with a start, a few uneven strokes and a
 * finish, not a metronome.
 */
export type WorkHand = { at: THREE.Vector3; fingers: THREE.Vector3; palm: THREE.Vector3; radius?: number; grasp?: boolean; along?: number };

/** Smoothstep, clamped: eased at both ends. */
const ease = (u: number) => { const x = Math.min(1, Math.max(0, u)); return x * x * (3 - 2 * x); };

/** A seeded run of numbers 0..1 (the same work looks the same each time it is played, and differs pass to pass). */
export function seeded(seed: number) { let s = (Math.floor(seed * 233280) % 233280 + 233280) % 233280; return () => (s = (s * 9301 + 49297) % 233280) / 233280; }

/** The hand drill's passes: each a press down the spindle with the palms rubbing it back and forth (uneven lengths and
 *  rates), then the hands slid back to the top and a breath before the next; every third a longer breath. */
export function drillPasses(seed: number, n = 12) {
  const rnd = seeded(seed), out: { t0: number; len: number; hz: number; rest: number }[] = [];
  let t = 0.35;
  for (let i = 0; i < n; i++) {
    const len = 1.15 + rnd() * 0.55, hz = 2.8 + rnd() * 0.9, rest = (i % 3 === 2 ? 0.7 : 0.3) + rnd() * 0.25;
    out.push({ t0: t, len, hz, rest }); t += len + rest;
  }
  return out;
}

/** The hand drill (level 4, drill.ts, anim_qa drill): the spindle's length, its top over the board and where the hands
 *  run on it (m over the notch), the board `out` in front of the knees, the back's `bend` (rad). Bent 0.55 the shorter crew's right hand came 5 to 9 cm off the
 *  spindle for half a second at a time, out of reach (anim_qa drill); bent 0.85 every crew body keeps it. */
export const DRILL = { len: 0.6, top: 0.56, bottom: 0.3, out: 0.45, bend: 0.85 };

/**
 * The hand drill at s seconds: the palms flat either side of the spindle, its foot in the board's notch at `base`, f the
 * way he faces (level), r his right (level). Passes from drillPasses. Returns the holds, the spindle's turn (radians)
 * and whether the palms are rubbing.
 */
export function handDrill(s: number, base: THREE.Vector3, f: THREE.Vector3, r: THREE.Vector3, passes: ReturnType<typeof drillPasses>, speed = 1) {
  s *= speed;
  let h = DRILL.top, w = 0, rub = false, turn = 0;
  for (const p of passes) {
    if (s < p.t0) break;
    const u = (s - p.t0) / p.len;
    if (u <= 1) {
      // pressing down the spindle: the hands lower as they rub (eased in at the top, slower at the bottom as he bears down)
      const d = u * u * (3 - 2 * u) * 0.4 + u * 0.6;
      h = DRILL.top - (DRILL.top - DRILL.bottom) * d;
      const ph = (s - p.t0) * p.hz * Math.PI * 2;
      // the rub's own ease in and out at the ends of the pass (no snap to full speed)
      const env = Math.min(1, u / 0.08, (1 - u) / 0.08);
      w = Math.sin(ph) * 0.045 * env; turn = Math.cos(ph) * 7.5 * env; rub = true;
      break;
    }
    const v = (s - p.t0 - p.len) / p.rest;
    if (v <= 1) { h = DRILL.bottom + (DRILL.top - DRILL.bottom) * (v * v * (3 - 2 * v)); break; }
  }
  const c = base.clone().add(new THREE.Vector3(0, h, 0));
  const fing = f.clone().add(new THREE.Vector3(0, 0.55, 0)).normalize();
  // the palms open on the stem (radius 2 cm: the fingers barely round, a flat hand), one each side, sliding opposite ways
  return {
    R: { at: c.clone().addScaledVector(f, w), fingers: fing.clone(), palm: r.clone().negate(), radius: 0.02, along: 0.45, grasp: true } as WorkHand,
    L: { at: c.clone().addScaledVector(f, -w), fingers: fing, palm: r.clone(), radius: 0.02, along: 0.45, grasp: true } as WorkHand,
    turn, rub, h,
  };
}

/** Episode Two's kneeling work, sat back on the heels (settleWork): how far out in front of the kneel spot and how high
 *  each piece is worked (m). Moved out to 0.48 and 0.55 m, the hands no longer reached the bow and the twig, and
 *  anim_qa's budgets for those scenes failed; kept where they were, with strokes that are not a metronome (bowSaw,
 *  barkPeel). NOT yet seen on the GPU. */
export const E2_WORK = { barkY: 0.5, barkOut: 0.42, groundOut: 0.42, bowHand: 0.26, resinSide: 0.26, bowMid: 0.14, barkR: 0.17 };
/** How he kneels for each of Episode Two's kneeling works (episode2.ts workScene, anim_qa e2_*): `heels` sat back on
 *  the heels or up on the knees, `bend` the back's bend over the work (rad); the clay's pot `out` in front on a flat stone
 *  `rise` high. Sat upright on his heels his right hand stopped 20 to 30 cm short of the bow and the clay, the bow sawing
 *  on its own (anim_qa e2_bowdrill, e2_coil, out of reach); bent over them, the bow held higher on the spindle, they
 *  are in his hands. Bent 1.1 over the bow drill on the ground, his head went down into his hands and from in front he
 *  read as a huddle with his face hidden (GPU take taskanim5): the hearth board is now on a stone `rise` high, `out` in
 *  front, and he sits up over it, and the clay's stone is 0.3 m (anim_qa e2_bowdrill, e2_coil variants, taskanim6). The resin's free left arm `armL`/`foreL` down
 *  to his left thigh (it hung out at his side). */
export const E2_POSE = { bark: { heels: true, bend: 0.3 }, bow: { heels: true, bend: 0.45, rise: 0.34, out: 0.48 }, resin: { heels: true, bend: 0.3, armL: [0, -0.9, 0.4] as [number, number, number], foreL: [-0.15, -0.45, 0.85] as [number, number, number] }, clay: { heels: true, bend: 0.55, out: 0.46, rise: 0.3 } };

/** The hafted spear tested (level 12, episode2.ts haft, anim_qa e2_haft), in his body space (x to his left, y up, z
 *  forward, m): the middle between his hands at `mid`, the shaft level and turned `toward` (rad) across his body to his
 *  left, the right hand `near` and the left `far` from the butt; turned down onto the log `log` m out about his hands (the
 *  butt rises behind), then the thrust `push` along the shaft. (From a butt by his right hip and the left hand 0.58 m
 *  along a level shaft, his left hand was 34 cm off the shaft and the right 12: anim_qa e2_haft, out of reach.) */
export const HAFT = { mid: [-0.04, 1.16, 0.3] as [number, number, number], toward: 0.63, near: 0.3, far: 0.54, push: 0.03, log: 1.4, turn: 0.8 };

/** The honey comb wipe (Episode Three, level 18, episode3.ts doseScene, anim_qa work_comb): where he kneels from the mat,
 *  along `out` (away from the shelter) and `d` (the camp's axis), the boy's foot at `foot` m out; sat back on the heels or
 *  not; the back's bend (rad). */
export const COMB = { out: 0.55, d: -0.35, foot: 0.42, heels: true, bend: 1.6 };
/** The comb wiped off the foot with his fingers, lifted on the way back, wipe by wipe. */
export const COMB_WIPE = strokePlan(0.83, { t0: 0.4, push: [0.4, 0.55], back: [0.35, 0.45], gap: [0.15, 0.35] });

/** The ochre ground on a slab (Episode Two, level 13, episode2.ts grind, anim_qa work_ochre): the slab `out` m in front
 *  of where he kneels, on a flat rock `rise` m high; sat back on the heels or up; the back's bend (rad). */
export const OCHRE_AT = { out: 0.5, bend: 1.4, heels: true, rise: 0.2 };
/** The ochre ground out in pushes away from him, each its own length, and drawn back. */
export const OCHRE_GRIND = strokePlan(0.13, { t0: 0.2, push: [0.4, 0.55], back: [0.3, 0.4], gap: [0.1, 0.25] });

/** The resin worked with the twig (Episode Two): the stone at his right knee (E2_WORK.resinSide out to his right: in
 *  front of him the twig hand went round and round in front of his lap), the charcoal folded in a draw at a time, the
 *  twig drawn through towards him, lifted and set in again further out. Returns, at k seconds, the tip's offset along
 *  his facing (m, + away), to his right and up. */
const RESIN = strokePlan(0.71, { t0: 0.3, push: [0.45, 0.6], back: [0.35, 0.45], gap: [0.15, 0.35] });
export function resinStir(k: number) {
  const st = strokeAt(k, RESIN);
  return { f: 0.03 - 0.06 * st.out, r: 0.012 * Math.sin(Math.PI * st.out), up: 0.015 * st.lift };
}

/** The bow's stroke across the spindle at k seconds (m to his right of its middle E2_WORK.bowMid, -0.15..0.15: from
 *  0.2 m and 18 cm each way the hand came in to his middle at the stroke's end, the arm into the body): long strokes that
 *  start slow, run faster, and a pause half way to settle the socket stone and the grip. */
export function bowSaw(k: number) {
  // the pause: the stroke's clock slowed to a stop and eased back up (a held clock stopped the bow dead in a frame)
  const D = 0.9, x = Math.min(Math.max(k - 1.75, 0), D), held = (x - Math.sin((2 * Math.PI * x) / D) * D / (2 * Math.PI)) / 2, kk = k - held;
  // a settling beat first, the bow held drawn back (the stroke under way as he knelt brought the hand across him), then
  // under way, its speed eased up
  const go = kk < 0.45 ? 0 : kk < 0.85 ? (kk - 0.45) ** 2 / 0.8 : kk - 0.65;
  const ph = 5.2 * go + 0.9 * (1 - Math.cos(go * 1.3));
  // from the outer end, still (the bow drawn back at the start: from the middle, the hand crossed his body as he knelt)
  return Math.cos(ph) * 0.15;
}

/** The bark strip split along the grain at k seconds: two peels by the right thumb from the middle out to his right,
 *  each its own length, the hand back in between (m along the strip, 0 at the start). */
export function barkPeel(k: number) {
  for (const [a, len] of [[0.25, 0.9], [1.45, 0.8]]) {
    const u = (k - a) / len;
    if (u >= 0 && u <= 1) return 0.07 * u * u * (3 - 2 * u);
    if (u > 1 && u < 1.35) return 0.07 * (1 - ease((u - 1) / 0.35));
  }
  return 0;
}

/** Knapping (level 3): the cobble held up in his left hand in front of his chest, out past his knees, sat back on his
 *  heels; the hammer comes down onto it from 20 cm above (knap.ts tap). (At 36 cm up, over his knees, the GPU take still
 *  read as hands at his lap from every side: the work is lifted clear of it.) */
/** The hafted spear tested (level 12): turned down onto the log over HAFT.turn s (0.8: over 0.6 s Skyvra's right hand trailed the shaft by 1.5 cm), then the thrust in 0.25 s
 *  from 0.95 s, both eased at both ends (a = the turn down, th = the thrust). Started at full speed, the turn and the
 *  thrust jerked the forearm 9.6 cm in a frame (anim_qa e2_haft). */
export function haftThrust(k: number) { return { a: ease(k / HAFT.turn), th: k < 0.95 ? 0 : ease((k - 0.95) / 0.25) }; }

export const KNAP = { out: 0.42, y: 0.66 };
/** The hammer hand's way off the struck edge (knap.ts tap, anim_qa stone_knap), `u` 0 on the edge to 1 at the top of the
 *  lift: up and out to his right, a little forward, so the blow comes down across from his right shoulder. (Lifted 17 cm
 *  straight up over the stone, the hand was at his chin in front of his bowed face and the arm crossed it at the top of
 *  each blow: GPU take of 96946f5c.) Returns metres up, to his right and forward. */
export function knapLift(u: number) { return { up: 0.12 * u, right: 0.14 * u, out: 0.03 * u }; }

/** The saddle quern (Episode Three, level 17), measured from where he kneels: the stone's top `top` m over the ground
 *  `dist` m in front of him, the hands `wide` either side of its middle, pushed from `near` to `far` along the hollow;
 *  `heels` sat back on the heels or up on the knees, `bend` the back's bend (rad). Shared by the scene
 *  (episode3.ts beforeGrain) and anim_qa work_quern. Up on his knees 0.55 m back, the back bent 1 rad, the stone pushed
 *  out 18 cm: sat on his heels 0.5 m back with 16 cm strokes his knees were under the stone and his elbows folded at his
 *  sides (owner: cramped). Up on his knees the hands never reached the stone: 12 to 19 cm off it on the crew (median), 24
 *  to 30 at the stroke's far end, the stone sliding on its own (anim_qa had counted a hand off a hold out of reach as 0).
 *  Sat back on his heels 0.46 m back, bent 1.4 rad over it, every crew body has both palms on it (within 1.1 cm) through
 *  the whole stroke, nothing into the torso (anim_qa qv/qh variants, taskanim5). Folded that far over it his head went
 *  down into his hands, the face hidden (GPU take taskanim5): the quern now sits on a bed stone `base` high, so he is
 *  bent 0.75 rad, not 1.4, and both palms stay on it (reach error under 1 cm on every crew body, taskanim6 variants). */
export const QUERN = { base: 0.24, dist: 0.45, top: 0.25, wide: 0.08, near: 0, far: 0.18, heels: true, bend: 0.75 };
export const QUERN_GRIND = { t0: 0.35, push: [0.75, 1.0] as [number, number], back: [0.5, 0.65] as [number, number], gap: [0.12, 0.3] as [number, number] };

/** The house's posts (Episode Three, level 16, episode3.ts beforeFrame, anim_qa work_posts): up on his knees `dist` m
 *  from the post, facing it, the back bent `bend` (rad), both hands round the post, the right `low` m up and the left
 *  `gap` over it, rocking it to plumb in small pushes of `tilt` rad while the stones round its foot take it. (Ramming the
 *  stones at its foot from 0.75 m back, sat on his heels, his hands stopped 40 to 46 cm short of them, palms down in front
 *  of his lap; bent right over, still 8 to 12 cm short with the forearms jerking: anim_qa work_posts, taskanim6.) */
export const POSTS = { dist: 0.42, heels: false, bend: 0.15, low: 0.8, gap: 0.2, tilt: 0.05 };
export const POSTS_ROCK = strokePlan(0.41, { t0: 0.3, push: [0.5, 0.7], back: [0.45, 0.6], gap: [0.2, 0.45] });

/** The vine tested (the first night, level 6): held up in front of his chest between his fists, three hard pulls of
 *  their own lengths, each held a beat and eased (0 the fists in, 1 spread); VINE the place, out from the kneel spot. */
export const VINE = { out: 0.36, y: 0.8 };
export function vinePull(k: number) {
  for (const [a, len] of [[0.45, 1.0], [1.85, 1.25], [3.45, 0.9]]) { const u = (k - a) / len; if (u >= 0 && u <= 1) return ease(u / 0.3) * (1 - ease((u - 0.7) / 0.3)); }
  return 0;
}

/** A run of work strokes (grinding, wiping, scraping): each a push out of its own length, a way back of its own length and
 *  a pause (every third a longer one, to look, gather, set the grip), all from a seed so no two runs are the same beat.
 *  strokeAt gives, at k seconds, how far out the stroke is (0 back, 1 out, eased at both ends: no snap) and whether the
 *  hand is on the way back (lift 0..1, eased: a scrape or a wipe comes back off the surface, a quern's stone does not). */
export function strokePlan(seed: number, o: { t0?: number; push: [number, number]; back: [number, number]; gap: [number, number]; n?: number }) {
  const rnd = seeded(seed), out: { t0: number; push: number; back: number; gap: number }[] = [];
  let t = o.t0 ?? 0.3;
  for (let i = 0; i < (o.n ?? 16); i++) {
    const push = o.push[0] + rnd() * (o.push[1] - o.push[0]), back = o.back[0] + rnd() * (o.back[1] - o.back[0]);
    const gap = (o.gap[0] + rnd() * (o.gap[1] - o.gap[0])) * (i % 3 === 2 ? 2.2 : 1);
    out.push({ t0: t, push, back, gap }); t += push + back + gap;
  }
  return out;
}
export function strokeAt(k: number, plan: ReturnType<typeof strokePlan>) {
  for (const p of plan) {
    if (k < p.t0) break;
    const u = k - p.t0;
    if (u < p.push) return { out: ease(u / p.push), lift: 0 };
    if (u < p.push + p.back) { const v = (u - p.push) / p.back; return { out: 1 - ease(v), lift: Math.sin(Math.PI * v) }; }
  }
  return { out: 0, lift: 0 };
}

/** Laying thatch along an eave (Episode Three): the hands move together to the next place along it (eased), press the
 *  bundle down and tuck it (a short push in and down), and go on; along the row and back to its start a little higher.
 *  Returns, at k seconds, the place along the eave (m, -0.4..0.4) and the press (0..1). */
export function thatchLay(k: number) {
  const STEP = 0.2, N = 5, MOVE = 0.5, PRESS = 0.55;
  let t = 0.2, i = 0;
  const rnd = seeded(0.37);
  for (;;) {
    const wait = 0.15 + rnd() * 0.25, row = i % N, from = row === 0 ? (i === 0 ? 0 : N - 1) : row - 1;
    const a = -0.4 + from * STEP, b = -0.4 + row * STEP, mv = row === 0 && i > 0 ? MOVE * 2 : MOVE;
    if (k < t + mv) return { along: a + (b - a) * ease((k - t) / mv), press: 0 };
    if (k < t + mv + PRESS) return { along: b, press: Math.sin(Math.PI * (k - t - mv) / PRESS) };
    if (k < t + mv + PRESS + wait) return { along: b, press: 0 };
    t += mv + PRESS + wait; i++;
    if (i > 400) return { along: b, press: 0 };
  }
}
