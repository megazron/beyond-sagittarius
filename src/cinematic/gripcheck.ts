import * as THREE from 'three';
import { FINGER_R, fingerTip, type Character } from '../characters/character';

/**
 * A hand on a flight control, measured each frame (tools/yoke_check.py, CI job `yoke`): the control is a set of
 * capsules in its own frame (a yoke's two horns, a stick's grip, a throttle's handle); a hand that grips one has a
 * socket on it (where its palm closes) and the fingers wrapped round it.
 *
 *   gap   how far the closed fingers' middle joints are off the grip's surface (m; the fingers should rest on it)
 *   pen   the deepest point of any finger, the palm or the wrist inside any capsule of the control (m)
 *   off   the wrist from where its socket puts it (m; without one, the palm's grip point from the socket)
 *   jump  the largest move of a joint (shoulder, elbow, wrist, a fingertip) in the control's frame since last frame (m)
 *   body  the deepest point of the elbow or forearm inside the torso (m; negative: clear of it)
 *   seat  the deepest point of the elbow or upper arm inside the seat's boxes (m; negative: clear)
 *   side  the hand is on the grip on its own side of the body (its shoulder's side: crossed arms fail)
 */
export interface Capsule { a: THREE.Vector3; b: THREE.Vector3; r: number }
/** Which capsule the hand grips, where along it (0 at a, 1 at b) and where on the palm it lies (0 the wrist, 1 the knuckles). */
export interface GripSocket { cap: number; along: number; palm: number; /** Where the hold puts the wrist for this socket (world): off is the wrist from it. */ wrist?: THREE.Vector3 }
export interface HandRow { gap: number; pen: number; penAt: string; off: number; jump: number; body: number; seat: number; side: boolean; wrist: number[]; tips: number[][]; roots: number[][]; elbow: number[] }
export interface GripRow { t: number; shot: string; L: HandRow | null; R: HandRow | null }

const V = () => new THREE.Vector3();
/** From the palm's bone line to the skin of the palm (m): a palm on a grip has its bone line this far off the grip's surface. */
const PALM_T = 0.02;
function segDist(p: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3, out?: THREE.Vector3) {
  const ab = V().subVectors(b, a), t = THREE.MathUtils.clamp(V().subVectors(p, a).dot(ab) / Math.max(1e-12, ab.lengthSq()), 0, 1);
  const q = (out ?? V()).copy(a).addScaledVector(ab, t);
  return p.distanceTo(q);
}

/** Keeps the last frame's joints per body and hand, to measure jumps. */
export class GripProbe {
  private last = new Map<string, THREE.Vector3[]>();
  reset() { this.last.clear(); }
  /**
   * One frame of one hand. `frame` is the control's world matrix; `caps` its capsules in that frame; `sock` the grip the
   * hand should be on (null: the hand is not meant to be on the control); `seat` boxes (centre, half size) in world.
   */
  hand(c: Character, sd: 'L' | 'R', frame: THREE.Matrix4, caps: Capsule[], sock: GripSocket | null, seat: THREE.Box3[] = []): HandRow | null {
    const r = c.root, get = (n: string) => r.getObjectByName(n);
    const hd = get(`hand${sd}`), lo = get(`lowerarm${sd}`), up = get(`upperarm${sd}`);
    if (!hd || !lo || !up) return null;
    const inv = frame.clone().invert();
    const w = (o: THREE.Object3D) => o.getWorldPosition(V());
    const loc = (p: THREE.Vector3) => p.clone().applyMatrix4(inv);
    const wrist = w(hd), elbow = w(lo), shoulder = w(up);
    const joints: THREE.Vector3[] = [], tips: THREE.Vector3[] = [], mids: THREE.Vector3[] = [], roots: THREE.Vector3[] = [];
    for (let f = 1; f <= 5; f++) {
      const b1 = get(`finger${f}_1${sd}`), b2 = get(`finger${f}_2${sd}`), b3 = get(`finger${f}_3${sd}`);
      if (!b1 || !b2 || !b3) continue;
      const p1 = w(b1), p2 = w(b2), p3 = w(b3), tip = fingerTip(b3);
      joints.push(p1, p2, p3, tip); tips.push(tip);
      if (f > 1) { mids.push(p2.clone().lerp(p3, 0.5)); roots.push(p1); }
    }
    // the palm: wrist to the knuckles, sampled; the grip point is the palm just under the knuckles' middle
    const kn = roots.reduce((s, p) => s.add(p), V()).multiplyScalar(1 / Math.max(1, roots.length));
    const palmPts = [0.3, 0.6, 0.9].map((k) => wrist.clone().lerp(kn, k));
    const lc = caps.map((q) => ({ a: q.a, b: q.b, r: q.r }));
    // fingers: every segment sampled; palm. penAt: which (f<finger, 1 the thumb>s<segment 1 to 3>, or p<palm point>) '>' the part
    let pen = -9, penAt = '';
    const depth = (pw: THREE.Vector3, rr: number, what: string) => { const p = loc(pw); lc.forEach((q, j) => { const d = q.r + rr - segDist(p, q.a, q.b); if (d > pen) { pen = d; penAt = `${what}>${j}`; } }); };
    for (let i = 0; i + 1 < joints.length; i++) {
      if (i % 4 === 3) continue; // tip to next finger's root is not a segment
      for (const k of [0, 0.5, 1]) depth(joints[i].clone().lerp(joints[i + 1], k), FINGER_R, `f${Math.floor(i / 4) + 1}s${(i % 4) + 1}`);
    }
    palmPts.forEach((p, i) => depth(p, 0.012, `p${i}`));
    let gap = 0, off = 0;
    if (sock) {
      const q = lc[sock.cap], g = V();
      // closed fingers rest on the grip: each long finger's middle segment as near the surface as its thickness allows
      gap = mids.reduce((s, p) => s + Math.max(0, segDist(loc(p), q.a, q.b, g) - q.r - FINGER_R), 0) / Math.max(1, mids.length);
      // the palm's grip point (just under the knuckles) against the socket, on the grip's axis at `along`
      const socket = q.a.clone().lerp(q.b, sock.along);
      const gp = loc(wrist.clone().lerp(kn, sock.palm));
      off = sock.wrist ? wrist.distanceTo(sock.wrist) : Math.abs(segDist(gp, q.a, q.b) - q.r - PALM_T) + Math.abs(V().subVectors(gp, socket).dot(V().subVectors(q.b, q.a).normalize()));
    }
    // jumps in the control's frame
    const key = `${(c as unknown as { id?: string }).id ?? ''}${sd}`, now = [shoulder, elbow, wrist, ...tips].map(loc), prev = this.last.get(key);
    const jump = prev && prev.length === now.length ? Math.max(...now.map((p, i) => p.distanceTo(prev[i]))) : 0;
    this.last.set(key, now);
    // the arm clear of the torso and the seat
    const armPts = [elbow, elbow.clone().lerp(wrist, 0.33), elbow.clone().lerp(wrist, 0.66)];
    const body = Math.max(...armPts.map((p) => c.torsoDepth(p) ?? -9));
    const upPts = [elbow, shoulder.clone().lerp(elbow, 0.5), elbow.clone().lerp(wrist, 0.3)];
    let seatD = -9;
    for (const bx of seat) for (const p of upPts) {
      const cl = bx.clampPoint(p, V());
      seatD = Math.max(seatD, cl.equals(p) ? Math.min(p.x - bx.min.x, bx.max.x - p.x, p.y - bx.min.y, bx.max.y - p.y, p.z - bx.min.z, bx.max.z - p.z) : -cl.distanceTo(p));
    }
    const lw = loc(wrist);
    // the hand on its own side of the body: its wrist on its shoulder's side of the body's middle (a left hand on the
    // right horn crosses the arms in front of the chest)
    // (in the body's own frame: the control rolls, and in its frame a shoulder crossed its middle)
    const bs = c.root.worldToLocal(shoulder.clone()), bw = c.root.worldToLocal(wrist.clone());
    const side = sock ? Math.sign(bs.x) === Math.sign(bw.x) : true;
    const f4 = (v: number) => +v.toFixed(4);
    return { gap: f4(gap), pen: f4(pen), penAt, off: f4(off), jump: f4(jump), body: f4(body), seat: f4(seatD), side, wrist: lw.toArray().map(f4), tips: tips.map((p) => loc(p).toArray().map(f4)), roots: joints.filter((_, i) => i % 4 === 0).map((p) => loc(p).toArray().map(f4)), elbow: loc(elbow).toArray().map(f4) };
  }
}
