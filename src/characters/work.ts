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

/** The spindle's top over the board and where the hands run on it (m over the notch). */
export const DRILL = { len: 0.6, top: 0.56, bottom: 0.3, out: 0.45 };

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
 *  each piece is worked (m). The bark is split held up in front of the chest; the resin and the bow drill are on the
 *  ground out past the knees (at 0.42 m out the bow hand sawed and the twig stirred in his lap; at 0.55 m his
 *  hands could not reach them). The bow is worked 24 cm up the spindle (at 16 cm the bow hand never reached the bow). */
export const E2_WORK = { barkY: 0.62, barkOut: 0.42, groundOut: 0.48, bowHand: 0.24 };

/** The bow's stroke across the spindle at k seconds (m to his right of its middle, -0.18..0.18): long strokes that
 *  start slow, run faster, and a pause half way to settle the socket stone and the grip. */
export function bowSaw(k: number) {
  const held = Math.min(Math.max(k - 1.9, 0), 0.45), kk = k - held;
  const ph = 5.2 * kk + 0.9 * (1 - Math.cos(kk * 1.3));
  return Math.sin(ph) * 0.18 * Math.min(1, k / 0.4);
}

/** The bark strip split along the grain at k seconds: two peels by the right thumb from the middle out to his right,
 *  each its own length, the hand back in between (m along the strip, 0 at the start). */
export function barkPeel(k: number) {
  for (const [a, len] of [[0.25, 0.9], [1.45, 0.8]]) {
    const u = (k - a) / len;
    if (u >= 0 && u <= 1) return 0.1 * u * u * (3 - 2 * u);
    if (u > 1 && u < 1.35) return 0.1 * (1 - (u - 1) / 0.35);
  }
  return 0;
}

/** Knapping (level 3): the cobble in his left hand out past his knees and up off the ground, sat back on his heels with
 *  his back bent over it; the hammer comes down onto it from 20 cm above (knap.ts tap). */
export const KNAP = { out: 0.45, y: 0.36 };

/** The vine tested (the first night, level 6): held up in front of his chest between his fists, three hard pulls of
 *  their own lengths, each held a beat and eased (0 the fists in, 1 spread); VINE the place, out from the kneel spot. */
export const VINE = { out: 0.36, y: 0.8 };
export function vinePull(k: number) {
  for (const [a, len] of [[0.45, 1.0], [1.85, 1.25], [3.45, 0.9]]) { const u = (k - a) / len; if (u >= 0 && u <= 1) return Math.min(1, u / 0.3) * (u < 0.7 ? 1 : 1 - (u - 0.7) / 0.3) ** 2; }
  return 0;
}
