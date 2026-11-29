import * as THREE from 'three';

/**
 * The work-motion check (tests only: off unless LAPQA.on). Every frame, after the arms are final, each hand's palm (the
 * middle of the wrist and the middle finger's root) is put in the body's own frame round the pelvis (x his side, y up
 * from the hips, z forward). Two things are counted, per hand, while one stay lasts:
 * - LAP: the hand inside the box in front of the pelvis (|x| < 0.22 m, 0.55 m under the hips to 0.15 m over them, 0.05 m
 *   behind to 0.45 m in front) moving back and forth: each turn of its way along one axis by more than 2 cm is a
 *   stroke (counted per axis, the most of the three kept). A reach that passes through (down to a thing and back) is one or two; three or more is a periodic motion
 *   at the lap, which is what a task must never be.
 * - LOW: standing (not kneeling or crouched: the hips over 80 % of their standing height) with the hand below the hips and in
 *   front of the body (not hanging at the side),
 *   and the same strokes counted. A pickup goes down and back once; work done standing at that height is not done.
 * The worst stay of each context (LAPQA.ctx, set by the probe or a scene; '' is the task kind or 'hold') is kept in
 * LAPQA.worst, and the stays with three or more strokes in LAPQA.events.
 */
export interface LapWorst { lap: number; low: number; lapSecs: number; lowSecs: number; who: string; task: string; /** each palm's range in the body frame while a task or hold ran: [min x, y, z, max x, y, z] (cm) */ box?: Record<string, number[]> }
export const LAPQA = {
  on: false,
  ctx: '',
  worst: {} as Record<string, LapWorst>,
  events: [] as { ctx: string; who: string; hand: 'L' | 'R'; kind: 'lap' | 'low'; strokes: number; secs: number; task: string; kneel: number; at: number[] }[],
  reset() { this.worst = {}; this.events = []; },
};

const ZONE = { x: 0.22, y0: -0.55, y1: 0.15, z0: -0.05, z1: 0.45 };
const HYST = 0.02;
type Track = { ext: number[]; dir: number[]; n: number; ax: number[]; secs: number; out: number; kind: 'lap' | 'low' | null; ctx: string };
const fresh = (): Track => ({ ext: [0, 0, 0], dir: [0, 0, 0], n: 0, ax: [0, 0, 0], secs: 0, out: 0, kind: null, ctx: '' });
const V = { h: new THREE.Vector3(), p: new THREE.Vector3(), f: new THREE.Vector3(), r: new THREE.Vector3(), o: new THREE.Vector3(), fw: new THREE.Vector3(), sd: new THREE.Vector3() };

export function lapTracker(who: string) {
  const tr = { L: fresh(), R: fresh() };
  let hip0 = 0;
  function close(t: Track, hand: 'L' | 'R', task: string, kneel: number, at: number[]) {
    if (t.kind && t.n > 0) {
      const w = LAPQA.worst[t.ctx] ??= { lap: 0, low: 0, lapSecs: 0, lowSecs: 0, who: '', task: '' };
      // a stroke is periodic only over time: three turns inside 1.2 s are one reach with its settle (a put-down)
      const n = t.secs >= 1.2 ? t.n : Math.min(t.n, 2);
      if (n > w[t.kind]) { w[t.kind] = n; w.who = who; w.task = task; }
      if (t.kind === 'lap') w.lapSecs = Math.max(w.lapSecs, t.secs); else w.lowSecs = Math.max(w.lowSecs, t.secs);
      if (n >= 3 && LAPQA.events.length < 400) LAPQA.events.push({ ctx: t.ctx, who, hand, kind: t.kind, strokes: t.n, secs: +t.secs.toFixed(2), task, kneel: +kneel.toFixed(2), at });
    }
    Object.assign(t, fresh());
  }
  return function sample(bs: Map<string, THREE.Bone>, root: THREE.Object3D, dt: number, task: string, kneel: number) {
    if (!LAPQA.on || dt <= 0) return;
    const hips = bs.get('hips'); if (!hips) return;
    root.updateWorldMatrix(true, true);
    hips.getWorldPosition(V.o); root.getWorldPosition(V.p);
    const hipH = V.o.y - V.p.y;
    if (kneel < 0.05) hip0 = Math.max(hip0, hipH);
    const standing = kneel < 0.25 && hip0 > 0 && hipH > hip0 * 0.8;
    V.fw.set(0, 0, 1).transformDirection(root.matrixWorld); V.fw.y = 0; V.fw.normalize();
    V.sd.set(V.fw.z, 0, -V.fw.x);
    const ctx = LAPQA.ctx || task || '';
    for (const sd of ['L', 'R'] as const) {
      const t = tr[sd], hd = bs.get(`hand${sd}`), f3 = bs.get(`finger3_1${sd}`); if (!hd) continue;
      hd.getWorldPosition(V.h); if (f3) V.h.lerp(f3.getWorldPosition(V.f), 0.5);
      V.r.copy(V.h).sub(V.o);
      const p = [V.r.dot(V.sd), V.r.y, V.r.dot(V.fw)];
      const lap = Math.abs(p[0]) < ZONE.x && p[1] > ZONE.y0 && p[1] < ZONE.y1 && p[2] > ZONE.z0 && p[2] < ZONE.z1;
      const low = !lap && standing && p[1] < 0 && p[2] > 0.05 && Math.abs(p[0]) < 0.25 && task !== '';
      const kind = lap ? 'lap' : low ? 'low' : null;
      const at = p.map((v) => +v.toFixed(3));
      if (task) { const w = LAPQA.worst[ctx] ??= { lap: 0, low: 0, lapSecs: 0, lowSecs: 0, who, task }; const b = (w.box ??= {})[sd] ??= [999, 999, 999, -999, -999, -999]; for (let i = 0; i < 3; i++) { b[i] = Math.min(b[i], Math.round(p[i] * 100)); b[i + 3] = Math.max(b[i + 3], Math.round(p[i] * 100)); } }
      if (t.kind && (kind !== t.kind || t.ctx !== ctx)) {
        // a stay ends a quarter second after the hand has left (a stroke that swings out and back is still one stay)
        t.out += dt;
        if (t.out > 0.25 || t.ctx !== ctx || (kind && kind !== t.kind)) close(t, sd, task, kneel, at);
        else continue;
      }
      if (!kind) continue;
      if (!t.kind) { t.kind = kind; t.ctx = ctx; t.ext = p.slice(); t.dir = [0, 0, 0]; }
      t.out = 0; t.secs += dt;
      for (let i = 0; i < 3; i++) {
        const d = p[i] - t.ext[i];
        if (t.dir[i] > 0 && d > 0) t.ext[i] = p[i]; else if (t.dir[i] < 0 && d < 0) t.ext[i] = p[i];
        else if (t.dir[i] >= 0 && d < -HYST) { if (t.dir[i] > 0) t.n = Math.max(t.n, ++t.ax[i]); t.dir[i] = -1; t.ext[i] = p[i]; }
        else if (t.dir[i] <= 0 && d > HYST) { if (t.dir[i] < 0) t.n = Math.max(t.n, ++t.ax[i]); t.dir[i] = 1; t.ext[i] = p[i]; }
      }
    }
  };
}
