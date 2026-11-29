import * as THREE from 'three';
import { PASSAGE } from './passage';
import beat from './beatmap.json';
import { clamp, easeInOut, lerp, mulberry32, Simplex, smoothstep } from '../core/noise';
import { audio } from '../core/audio';
import { voice } from '../core/voice';
import { t } from '../i18n';
import { Renderer } from '../core/renderer';
import type { Character, CrewId, CrewPose, Dir, Face, Limbs } from '../characters/character';
import type { Cinematic } from './cinematic';
import { FilmVideo } from './filmvideo';
import { TITLE_STILL } from '../game/arrivals';
import { holdPose } from '../game/arrival';
import type { World } from '../world/world';
import { LAKE } from '../world/heightfield';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { NOISE_GLSL } from '../core/glsl';

const BEAT = 60 / beat.bpm;
/** Where each one's eyes go in their sky (I5): the giant, the black hole, the old stars, the hole overhead, the cloud. */
/** Skyvra's old red sun as a star, not a disc: limb darkening (the edge is cooler and much dimmer than the middle, as
 * on any real star, stronger for a cool giant), slow granulation cells across the face, and a corona that falls off from
 * the limb with a few faint streamers. */
function oldSun(at: THREE.Vector3, r: number) {
  const g = new THREE.Group(); g.position.copy(at);
  const disc = new THREE.Mesh(new THREE.SphereGeometry(r, 64, 32), new THREE.ShaderMaterial({
    vertexShader: 'varying vec3 vN; varying vec3 vV; varying vec3 vO; void main(){ vO = position; vN = normalize(normalMatrix * normal); vec4 mv = modelViewMatrix * vec4(position, 1.0); vV = -mv.xyz; gl_Position = projectionMatrix * mv; }',
    fragmentShader: `varying vec3 vN; varying vec3 vV; varying vec3 vO;
      float h(vec3 p){ return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
      float n3(vec3 p){ vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(mix(h(i), h(i + vec3(1,0,0)), f.x), mix(h(i + vec3(0,1,0)), h(i + vec3(1,1,0)), f.x), f.y),
                   mix(mix(h(i + vec3(0,0,1)), h(i + vec3(1,0,1)), f.x), mix(h(i + vec3(0,1,1)), h(i + vec3(1,1,1)), f.x), f.y), f.z); }
      void main(){
        float mu = clamp(dot(normalize(vN), normalize(vV)), 0.0, 1.0);
        float limb = 1.0 - 0.78 * (1.0 - mu) - 0.17 * (1.0 - mu) * (1.0 - mu); // quadratic limb-darkening law
        vec3 p = normalize(vO) * 5.0;
        float cells = 0.6 * n3(p) + 0.3 * n3(p * 2.3 + 4.1) + 0.1 * n3(p * 5.7);
        vec3 core = vec3(1.05, 0.34, 0.1), edge = vec3(0.42, 0.06, 0.015); // kept under the tone curve's shoulder, or the middle washes out pink
        vec3 c = mix(edge, core, pow(mu, 0.6)) * limb * (0.82 + 0.36 * cells);
        gl_FragColor = vec4(c, 1.0);
      }`,
  }));
  g.add(disc);
  // the corona: a camera-facing glow from the limb outwards, brightest at the edge, with a few long faint streamers
  const cv = document.createElement('canvas'); cv.width = cv.height = 256; const x = cv.getContext('2d')!;
  const R = 128, edgeAt = 0.3;
  const img = x.createImageData(256, 256);
  for (let j = 0; j < 256; j++) for (let i = 0; i < 256; i++) {
    const dx = (i - R + 0.5) / R, dy = (j - R + 0.5) / R, d = Math.hypot(dx, dy), a = Math.atan2(dy, dx);
    const out = Math.max(0, d - edgeAt) / (1 - edgeAt);
    const streak = 1 + 0.22 * Math.pow(Math.max(0, Math.cos(a * 3 + 0.7)), 4) + 0.15 * Math.pow(Math.max(0, Math.cos(a * 7 - 1.1)), 6);
    let v = d < edgeAt ? 0.35 * Math.pow(d / edgeAt, 8) : Math.exp(-out * 7 / streak) * (1 - out) * 0.9 + 0.12 * Math.exp(-out * 2.2) * (1 - out);
    v = Math.min(1, v); const k = (j * 256 + i) * 4;
    img.data[k] = 255; img.data[k + 1] = Math.round(110 + 60 * Math.exp(-out * 4)); img.data[k + 2] = Math.round(55 + 30 * Math.exp(-out * 5)); img.data[k + 3] = Math.round(v * 255);
  }
  x.putImageData(img, 0, 0);
  const tx = new THREE.CanvasTexture(cv); tx.colorSpace = THREE.SRGBColorSpace;
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: tx, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, color: new THREE.Color(0.9, 0.55, 0.45) }));
  glow.scale.setScalar((r / edgeAt) * 2); g.add(glow);
  return g;
}

const SKYDIR: Record<string, THREE.Vector3> = { strong: new THREE.Vector3(-0.28, 0.12, -0.95).normalize(), medic: new THREE.Vector3(0.2, 0.15, -1).normalize(), explorer: new THREE.Vector3(0.1, 0.9, -0.4).normalize(), builder: new THREE.Vector3(-1, 16, -24).normalize(), social: new THREE.Vector3(-0.35, 0.75, -0.6).normalize() };
/** How each one checks themself first (I4): Draxum his fist, Lyrra her pulse, Skyvra her trapped leg, Bolzar the plate, Nuvexa her phone. */
const CHECK: Record<string, 'use' | 'phone' | 'gesture'> = { strong: 'use', medic: 'use', explorer: 'use', builder: 'use', social: 'phone' };
const S = beat.sections;
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** Beats since a hit, as a decay from 1. */
const after = (b: number, at: number, len = 1) => (b < at ? 0 : Math.exp(-((b - at) / len) * 3));
const shakeAt = (time: number, amp: number, out: THREE.Vector3) => out.set(Math.sin(time * 37) + Math.sin(time * 61) * 0.6, Math.sin(time * 43 + 1) + Math.sin(time * 71) * 0.6, 0).multiplyScalar(amp);
const wob = (d: Dir, time: number, seed: number, amt = 0.12): Dir => [d[0] + Math.sin(time * 1.1 + seed) * amt, d[1] + Math.sin(time * 0.9 + seed * 2) * amt, d[2] + Math.sin(time * 1.3 + seed * 3) * amt];

/** Smooth noise, -1..1: three sines that never line up, so no joint ever repeats or rests. */
export const nz = (t: number, s: number) => (Math.sin(t + s) + Math.sin(t * 1.73 + s * 2.3) * 0.6 + Math.sin(t * 2.91 + s * 3.7) * 0.3) / 1.9;
const nzDir = (d: Dir, t: number, s: number, a: number): Dir => [d[0] + nz(t, s) * a, d[1] + nz(t * 1.1, s + 5) * a, d[2] + nz(t * 0.9, s + 11) * a];
/**
 * A thrown body never holds a shape. Every joint chases its own path around the base pose, and
 * forearms and shins run behind the joint above them, so a limb whips instead of pivoting.
 * k is the violence (0 calm, 1 flung), t is seconds.
 */
export function flail(base: Limbs, t: number, seed: number, k: number): Limbs {
  const lag = 0.32, w = 2.6 + k * 2.2, T = t * w;
  const o: Limbs = { ...base };
  const d = (x: Dir | undefined, f: Dir, tt: number, s: number, a: number) => nzDir(x ?? f, tt, s, a);
  o.armL = d(base.armL, [1, 0.3, 0], T, seed, 0.95 * k); o.foreL = d(base.foreL, [1, 0.6, 0.2], T - lag * w, seed + 1, 1.15 * k);
  o.armR = d(base.armR, [-1, 0.3, 0], T * 0.93, seed + 2, 0.95 * k); o.foreR = d(base.foreR, [-1, 0.6, 0.2], T * 0.93 - lag * w, seed + 3, 1.15 * k);
  o.legL = d(base.legL, [0.3, -1, 0], T * 0.8, seed + 4, 0.6 * k); o.shinL = d(base.shinL, [0.2, -1, -0.5], T * 0.8 - lag * w, seed + 5, 0.75 * k);
  o.legR = d(base.legR, [-0.3, -1, 0], T * 0.86, seed + 6, 0.6 * k); o.shinR = d(base.shinR, [-0.2, -1, -0.5], T * 0.86 - lag * w, seed + 7, 0.75 * k);
  o.bend = (base.bend ?? 0) + nz(T * 0.7, seed + 8) * 0.55 * k;
  o.twist = (base.twist ?? 0) + nz(T * 0.6, seed + 9) * 0.7 * k;
  return o;
}
/** Blend two limb sets: from a body on its feet to the same body in the air. */
export function mixLimbs(a: Limbs, b: Limbs, k: number): Limbs {
  const o: Limbs = { ...b };
  for (const n of ['armL', 'armR', 'foreL', 'foreR', 'legL', 'legR', 'shinL', 'shinR'] as const) {
    const x = a[n], y = b[n];
    if (x && y) o[n] = [x[0] + (y[0] - x[0]) * k, x[1] + (y[1] - x[1]) * k, x[2] + (y[2] - x[2]) * k];
  }
  return o;
}
/** Hands down, feet under: where a standing body's limbs already are. */
export const STANDING: Limbs = { armL: [0.18, -1, 0.02], foreL: [0.14, -1, 0.14], armR: [-0.18, -1, 0.02], foreR: [-0.14, -1, 0.14], legL: [0.08, -1, 0], shinL: [0.06, -1, -0.04], legR: [-0.08, -1, 0], shinR: [-0.06, -1, -0.04] };

/** Fill-in for the order they land in; the player is always last. */
const ORDER: CrewId[] = ['strong', 'medic', 'builder', 'explorer', 'social', 'scientist'];
const TRAIL: Record<CrewId, number> = { scientist: 0x45f0e0, strong: 0xff6a12, medic: 0xb58cff, explorer: 0xff4560, builder: 0x63ff6a, social: 0xffd23c, megazron: 0xffffff } as Record<CrewId, number>;

/** Bodies in free fall: where each one's arms and legs are trying to go. */
export const FALL: Record<string, Limbs> = {
  spread: { armL: [1, 0.3, 0.15], foreL: [0.9, 0.65, 0.2], armR: [-1, 0.3, 0.15], foreR: [-0.9, 0.65, 0.2], legL: [0.32, -1, -0.28], shinL: [0.2, -1, -0.65], legR: [-0.28, -1, -0.1], shinR: [-0.22, -1, -0.4], hair: [0, 1, 0], openHands: true },
  strong: { armL: [1, 0.05, 0.5], foreL: [0.25, 0.9, 0.5], armR: [-1, 0.2, 0.55], foreR: [-0.3, 0.3, 1], legL: [0.45, -0.9, 0.3], shinL: [0.25, -1, -0.5], legR: [-0.4, -1, -0.2], shinR: [-0.25, -1, -0.5], bend: 0.3, hair: [0, 1, -0.3] },
  medic: { armL: [0.3, -0.85, 0.45], foreL: [-0.85, 0.3, 0.42], armR: [-0.3, -0.85, 0.45], foreR: [0.85, 0.22, 0.46], legL: [0.08, -1, 0.05], shinL: [0.02, -1, -0.15], legR: [-0.02, -1, 0.15], shinR: [0.08, -1, -0.1], hair: [0, 1, 0] },
  explorer: { armL: [0.65, 0.5, -0.35], foreL: [0.6, 0.8, -0.2], armR: [-0.3, 0.45, 1], foreR: [-0.2, 0.3, 1], legL: [0.3, -1, 0.35], shinL: [0.2, -1, -0.55], legR: [-0.15, -1, -0.3], shinR: [-0.15, -1, -0.55], bend: -0.15, hair: [0, 1, -0.4], openHands: true },
  builder: { armL: [0.5, -0.4, 0.9], foreL: [-0.4, 0.15, 1], armR: [-0.5, -0.4, 0.9], foreR: [0.4, 0.15, 1], legL: [0.2, -0.8, 0.6], shinL: [0.15, -1, -0.4], legR: [-0.25, -0.75, 0.65], shinR: [-0.15, -1, -0.4], bend: 0.45, hair: [0, 1, 0] },
  social: { armL: [0.9, 0.15, -0.3], foreL: [0.9, 0.5, -0.1], armR: [-0.5, 0.25, 0.85], foreR: [0.05, 0.75, 0.65], legL: [0.25, -1, -0.15], shinL: [0.28, -0.9, -0.5], legR: [-0.3, -0.9, 0.3], shinR: [-0.15, -1, -0.5], hair: [0, 1, 0] },
  scientist: { armL: [0.65, 0.6, 0.6], foreL: [0.25, 0.65, 0.8], armR: [-0.65, 0.6, 0.6], foreR: [-0.25, 0.65, 0.8], legL: [0.3, -1, -0.3], shinL: [0.25, -1, -0.65], legR: [-0.25, -1, -0.15], shinR: [-0.2, -1, -0.55], hair: [0, 1, -0.2], openHands: true },
};
const FACE: Record<string, Face> = {
  strong: { frown: 0.9, open: 0.55, squint: 0.3 }, medic: { blink: 0.96, smile: 0.08 }, explorer: { fear: 0.7, open: 0.4, frown: 0.25 },
  builder: { fear: 0.5, frown: 0.5, open: 0.18 }, social: { fear: 0.6, smile: 0.25, open: 0.3 }, scientist: { fear: 0.9, open: 0.5, frown: 0.25 },
};

/** A camera-facing ribbon of light behind a moving point. */
class Trail {
  static N = 56;
  mesh: THREE.Mesh;
  private pos = new Float32Array(Trail.N * 2 * 3);
  private u: THREE.ShaderMaterial;
  private a = new THREE.Vector3(); private b = new THREE.Vector3(); private c = new THREE.Vector3();
  constructor(color: number, parent: THREE.Object3D) {
    const n = Trail.N, g = new THREE.BufferGeometry(), uv = new Float32Array(n * 4), idx: number[] = [];
    for (let i = 0; i < n; i++) {
      uv.set([i / (n - 1), 0, i / (n - 1), 1], i * 4);
      if (i < n - 1) { const k = i * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
    }
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setIndex(idx);
    this.u = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      uniforms: { uColor: { value: new THREE.Color(color) }, uTime: { value: 0 }, uGain: { value: 1 } },
      vertexShader: `varying vec2 vU; void main(){ vU = uv; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor; uniform float uTime, uGain; varying vec2 vU;
        void main(){
          float x = vU.x, y = abs(vU.y * 2.0 - 1.0);
          float core = exp(-y * y * 16.0), halo = exp(-y * y * 3.0);
          float flow = 0.62 + 0.38 * sin(x * 34.0 - uTime * 24.0 + sin(x * 9.0 + uTime * 3.0) * 2.0);
          float fade = pow(1.0 - x, 1.3) * smoothstep(0.0, 0.015, x);
          vec3 c = (uColor * 0.8 * halo * flow + mix(uColor, vec3(1.0), 0.6) * core * 0.9 * (1.0 - x)) * fade * uGain;
          gl_FragColor = vec4(c, 1.0);
        }`,
    });
    this.mesh = new THREE.Mesh(g, this.u);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    parent.add(this.mesh);
  }
  set color(c: number) { this.u.uniforms.uColor.value.set(c); }
  /** `at(s)`: the path, s = 0 at the head. Width in metres. */
  draw(at: (s: number, out: THREE.Vector3) => void, cam: THREE.Camera, width: number, time: number, gain = 1) {
    const n = Trail.N, { a, b, c } = this;
    for (let i = 0; i < n; i++) {
      const s = i / (n - 1);
      at(s, a); at(Math.min(1, s + 0.02), b);
      b.sub(a).normalize();
      c.copy(a).sub(cam.position).cross(b).normalize().multiplyScalar(width * (0.35 + 0.65 * Math.pow(1 - s, 0.7)) * (i === 0 ? 0.05 : 1));
      this.pos[i * 6] = a.x + c.x; this.pos[i * 6 + 1] = a.y + c.y; this.pos[i * 6 + 2] = a.z + c.z;
      this.pos[i * 6 + 3] = a.x - c.x; this.pos[i * 6 + 4] = a.y - c.y; this.pos[i * 6 + 5] = a.z - c.z;
    }
    (this.mesh.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    this.u.uniforms.uTime.value = time;
    this.u.uniforms.uGain.value = gain;
    this.mesh.visible = true;
  }
}

/** Particles as a pure function of time since they were let go: sparks, dust, spray, smoke. */
class Burst {
  points: THREE.Points;
  u: Record<string, THREE.IUniform>;
  constructor(count: number, parent: THREE.Object3D, additive: boolean, seed = 1) {
    const a = new Float32Array(count * 4);
    let s = seed * 9301 + 49297;
    const r = () => { s = (s * 9301 + 49297) % 233280; return s / 233280; };
    for (let i = 0; i < count; i++) {
      const z = r() * 2 - 1, ph = r() * Math.PI * 2, q = Math.sqrt(1 - z * z);
      a.set([q * Math.cos(ph), z, q * Math.sin(ph), r()], i * 4);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    g.setAttribute('aS', new THREE.BufferAttribute(a, 4));
    this.u = {
      uT: { value: 0 }, uLife: { value: 2 }, uSpeed: { value: 8 }, uDrag: { value: 2 }, uGrav: { value: 2 }, uSize: { value: 1 }, uGrow: { value: 2 }, uStagger: { value: 0 },
      uH: { value: 1000 }, uOrigin: { value: new THREE.Vector3() }, uSquash: { value: new THREE.Vector3(1, 1, 1) }, uLift: { value: new THREE.Vector3() },
      uC0: { value: new THREE.Color(1, 1, 1) }, uC1: { value: new THREE.Color(0.2, 0.2, 0.2) }, uAlpha: { value: 1 },
    };
    const m = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending, uniforms: this.u,
      vertexShader: /* glsl */ `
        attribute vec4 aS; uniform float uT, uLife, uSpeed, uDrag, uGrav, uSize, uGrow, uStagger, uH; uniform vec3 uOrigin, uSquash, uLift;
        varying float vK; varying float vOn;
        void main(){
          float life = uLife * (0.6 + 0.4 * fract(aS.w * 7.3));
          float tt = uT - aS.w * uStagger;
          vOn = step(0.0, tt) * step(tt, life);
          tt = max(tt, 0.0);
          float k = clamp(tt / life, 0.0, 1.0); vK = k;
          float d = (1.0 - exp(-tt * uDrag)) / uDrag;
          vec3 p = uOrigin + aS.xyz * uSquash * (0.3 + 0.7 * fract(aS.w * 13.7)) * uSpeed * d + uLift * tt - vec3(0.0, uGrav * tt * tt, 0.0);
          vec4 mv = viewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = min(uSize * (0.4 + k * uGrow) * (0.6 + 0.8 * fract(aS.w * 3.1)) * uH / max(-mv.z, 0.2), 900.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uC0, uC1; uniform float uAlpha; varying float vK; varying float vOn;
        void main(){
          if (vOn < 0.5) discard;
          vec2 q = gl_PointCoord - 0.5;
          float a = smoothstep(0.5, 0.05, length(q)) * (1.0 - vK) * (1.0 - vK) * uAlpha;
          gl_FragColor = vec4(mix(uC0, uC1, sqrt(vK)), a);
        }`,
    });
    this.points = new THREE.Points(g, m);
    this.points.frustumCulled = false;
    this.points.visible = false;
    parent.add(this.points);
  }
  set(o: { at?: THREE.Vector3; c0?: number | THREE.Color; c1?: number | THREE.Color; life?: number; speed?: number; drag?: number; grav?: number; size?: number; grow?: number; stagger?: number; squash?: [number, number, number]; lift?: [number, number, number]; alpha?: number }) {
    const u = this.u;
    if (o.at) u.uOrigin.value.copy(o.at);
    if (o.c0 !== undefined) u.uC0.value.set(o.c0 as THREE.ColorRepresentation);
    if (o.c1 !== undefined) u.uC1.value.set(o.c1 as THREE.ColorRepresentation);
    if (o.life !== undefined) u.uLife.value = o.life;
    if (o.speed !== undefined) u.uSpeed.value = o.speed;
    if (o.drag !== undefined) u.uDrag.value = o.drag;
    if (o.grav !== undefined) u.uGrav.value = o.grav;
    if (o.size !== undefined) u.uSize.value = o.size;
    if (o.grow !== undefined) u.uGrow.value = o.grow;
    if (o.stagger !== undefined) u.uStagger.value = o.stagger;
    if (o.squash) u.uSquash.value.set(...o.squash);
    if (o.lift) u.uLift.value.set(...o.lift);
    if (o.alpha !== undefined) u.uAlpha.value = o.alpha;
    return this;
  }
  play(time: number) { this.u.uT.value = time; this.u.uH.value = innerHeight * Renderer.current!.pixelRatio; this.points.visible = time >= 0; }
}

/** Torn hull plates: one draw, positions from time alone. */
class Debris {
  mesh: THREE.InstancedMesh;
  private m = new THREE.Matrix4(); private q = new THREE.Quaternion(); private e = new THREE.Euler(); private p = new THREE.Vector3(); private s = new THREE.Vector3();
  private seeds: Float32Array;
  constructor(count: number, mat: THREE.Material, parent: THREE.Object3D) {
    const g = new THREE.BoxGeometry(1, 0.04, 0.7);
    this.mesh = new THREE.InstancedMesh(g, mat, count);
    this.mesh.frustumCulled = false; this.mesh.visible = false;
    this.seeds = new Float32Array(count * 8);
    for (let i = 0; i < this.seeds.length; i++) this.seeds[i] = (Math.sin(i * 127.1) * 43758.5453) % 1;
    parent.add(this.mesh);
  }
  /** Plates leave along `pull` with some scatter, released one by one from `from` to `to` in the hull's length. */
  update(time: number, pull: THREE.Vector3, along: number, spread: number, base = 0, scale = 1) {
    const n = this.mesh.count, sd = this.seeds;
    for (let i = 0; i < n; i++) {
      const k = i * 8, rel = Math.abs(sd[k]) * 0.8, tt = Math.max(0, time - rel * 2.4);
      const z = base + along * sd[k + 1], a = sd[k + 2] * 6.283;
      this.p.set(Math.cos(a) * 1.05, Math.sin(a) * 1.05, z);
      this.p.addScaledVector(pull, tt * tt * (0.8 + Math.abs(sd[k + 3]) * 2.2));
      this.p.x += sd[k + 4] * spread * tt; this.p.y += sd[k + 5] * spread * tt;
      this.e.set(sd[k + 6] * 3 + tt * sd[k + 3] * 3, sd[k + 7] * 3 + tt * sd[k + 4] * 2, tt * sd[k + 5] * 2);
      const sc = tt > 0 ? (0.25 + Math.abs(sd[k + 2]) * 0.8) * scale : 0.0001;
      this.s.set(sc, sc * 1.2, sc);
      this.m.compose(this.p, this.q.setFromEuler(this.e), this.s);
      this.mesh.setMatrixAt(i, this.m);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.visible = true;
  }
}

interface FilmShot { from: number; to: number; where: 'deep' | 'interior' | 'home' | 'world'; enter?: () => void; at: (k: number, b: number) => void; /** Do not cut away from this shot while a line is still being said. */ holdVoice?: boolean }

/** Where each one comes down: the world's own places, the distances the beacon reports in Level 10. */
interface Landing { id: CrewId; at: THREE.Vector3; hit: THREE.Vector3; hours: number; boost: number; from: THREE.Vector3; wide: [THREE.Vector3, THREE.Vector3]; close: [THREE.Vector3, THREE.Vector3]; yaw: number; dir: THREE.Vector3 }

/**
 * "The Scatter": the title sequence between the deck and the wake-up. Every frame is a
 * function of music time, so a slow frame drops, and the picture never drifts off the beat.
 */
export class Montage {
  private set: Cinematic['set'];
  private trails: Trail[] = [];
  private worldTrails: Trail[] = [];
  private embers: Burst;
  private debris: Debris;
  private group = new THREE.Group();
  private crack: THREE.Mesh;
  private shards: Debris;
  private wgroup = new THREE.Group();
  private dust!: Burst; private fire!: Burst; private spray!: Burst; private smoke!: Burst; private scorch!: THREE.Mesh; private ringFx!: THREE.Mesh; private plate!: THREE.Mesh; private heat!: THREE.Mesh; private trunk!: THREE.Mesh;
  private shots: FilmShot[] = [];
  private cur: FilmShot | null = null;
  private cast!: Record<CrewId, Character>;
  private poses: Partial<Record<CrewId, CrewPose>> = {};
  private seen = new Set<CrewId>();
  private posed: Partial<Record<CrewId, CrewPose>> = {};
  private fx: Parameters<Renderer['setFilm']>[0] = {};
  private video: FilmVideo | null = null;
  /** Phones take the small encode. */
  small = false;
  /** The picture is a video: the 3D view need not be drawn. */
  get videoOn() { return !!this.video; }
  /** The lens effects of the current frame, for the offline grade. */
  get lensFx() { return this.fx; }
  private time = 0;
  private lastCue = -1;
  private onDone: (() => void) | null = null;
  /** Seconds the picture runs behind the music (shots held for a line). */
  private lag = 0;
  private cues: { b: number; fn: () => void; done?: boolean }[] = [];
  private lands: Landing[] = [];
  private el: { root: HTMLElement; card: HTMLElement; name: HTMLElement; role: HTMLElement; loc: HTMLElement; bar: HTMLElement; title: HTMLElement; main: HTMLElement; sub: HTMLElement };
  private markL = V(-0.9, -1.45, 0); private markR = V(0.9, -1.45, 0);
  private tmp = new THREE.Vector3(); private tmp2 = new THREE.Vector3(); private tmp3 = new THREE.Vector3();
  playing = false;
  hours = 22;
  /** Night shots are printed brighter than the game's night. */
  boost = 1;
  /** And some of the valley haze is taken out, so distance keeps its detail. */
  fog = 1;
  /** The world camera; its far plane suits the terrain, not the cosmos. */
  wcam = new THREE.PerspectiveCamera(40, innerWidth / innerHeight, 0.1, 2600);
  focus = new THREE.Vector3();
  inWorld = false;
  /** Set when the music is really running: seconds on the audio clock. */
  private score: { now: () => number | undefined; stop: () => void } | null = null;
  /** Tests step the picture by hand: the audio clock doesn't drive it then. */
  manual = false;

  constructor(private cine: Cinematic, private getWorld: () => World | null, private view: (scene: THREE.Scene, cam: THREE.PerspectiveCamera, ao: boolean) => void, private playerGlow: () => number, private extras: () => THREE.Object3D[], private ui: { subtitle: (k: string | null, sp?: string) => void; fade: (c: 'black' | 'white', to: number, s: number) => void }) {
    this.set = cine.set;
    const s = this.set.scene;
    s.add(this.group);
    this.group.name = 'film';
    for (let i = 0; i < 6; i++) this.trails.push(new Trail(TRAIL[ORDER[i]], this.group));
    this.embers = new Burst(260, this.group, true, 3);
    this.debris = new Debris(240, this.set.ship.broken.hull, this.group);
    const glassMat = new THREE.MeshStandardMaterial({ color: 0xbfe6ff, metalness: 0.2, roughness: 0.08, transparent: true, opacity: 0.55, emissive: 0x335577 });
    this.shards = new Debris(160, glassMat, this.group);
    // the crack is drawn once; its reveal is a shader threshold, so it grows from the first impact point
    const c = document.createElement('canvas'); c.width = c.height = 1024;
    const g = c.getContext('2d')!;
    g.fillStyle = '#000'; g.fillRect(0, 0, 1024, 1024);
    let sd = 7; const r = () => { sd = (sd * 16807) % 2147483647; return sd / 2147483647; };
    g.lineCap = 'round';
    const bolt = (x: number, y: number, a: number, len: number, w: number) => {
      g.lineWidth = w; g.strokeStyle = `rgb(${200 + r() * 55},${220 + r() * 35},255)`;
      g.beginPath(); g.moveTo(x, y);
      for (let i = 0; i < len; i++) {
        a += (r() - 0.5) * 0.7; x += Math.cos(a) * 24; y += Math.sin(a) * 24; g.lineTo(x, y);
        if (w > 1.2 && r() < 0.12) { g.stroke(); bolt(x, y, a + (r() - 0.5) * 2, len * 0.6, w * 0.6); g.lineWidth = w; g.beginPath(); g.moveTo(x, y); }
      }
      g.stroke();
    };
    for (let i = 0; i < 16; i++) bolt(512, 470, (i / 16) * Math.PI * 2 + r() * 0.3, 22, 3.4);
    const tex = new THREE.CanvasTexture(c);
    this.crack = new THREE.Mesh(new THREE.PlaneGeometry(13, 7), new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { tMap: { value: tex }, uK: { value: 0 }, uFade: { value: 1 } },
      vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `uniform sampler2D tMap; uniform float uK, uFade; varying vec2 vUv;
        void main(){ float d = length((vUv - vec2(0.5, 0.54)) * vec2(1.8, 1.0)); vec3 c = texture2D(tMap, vUv).rgb * smoothstep(uK, uK - 0.12, d) * 1.6 * uFade; gl_FragColor = vec4(c, 1.0); }`,
    }));
    this.crack.position.set(0, 0.2, -3.6);
    this.crack.visible = false;
    this.group.add(this.crack);
    this.el = {
      root: document.getElementById('film')!, card: document.getElementById('film-card')!, name: document.getElementById('fc-name')!, role: document.getElementById('fc-role')!,
      loc: document.getElementById('fc-loc')!, bar: document.getElementById('fc-bar')!, title: document.getElementById('film-title')!, main: document.getElementById('ft-main')!, sub: document.getElementById('ft-sub')!,
    };
    this.script();
  }

  /** Things that live in the world scene: built once the world exists, and compiled during loading. */
  private buildWorldFx(w: World) {
    if (this.dust) return;
    w.scene.add(this.wgroup);
    this.wgroup.name = 'film-world';
    this.dust = new Burst(260, this.wgroup, false, 5);
    this.smoke = new Burst(90, this.wgroup, false, 6);
    this.fire = new Burst(200, this.wgroup, true, 7);
    this.spray = new Burst(320, this.wgroup, false, 8);
    for (let i = 0; i < 2; i++) this.worldTrails.push(new Trail(0xffffff, this.wgroup));
    // scorched ground, draped over the terrain when a landing starts
    const sg = new THREE.PlaneGeometry(1, 1, 30, 30);
    sg.rotateX(-Math.PI / 2);
    this.scorch = new THREE.Mesh(sg, new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, uniforms: { uColor: { value: new THREE.Color(1, 0.5, 0.2) }, uHeat: { value: 1 } },
      vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor; uniform float uHeat; varying vec2 vUv;
        void main(){
          vec2 q = vUv - 0.5; float r = length(q) * 2.0, a = atan(q.y, q.x);
          float ragged = r + 0.08 * sin(a * 7.0) + 0.05 * sin(a * 17.0 + 1.0);
          float burn = smoothstep(1.0, 0.45, ragged);
          float ember = smoothstep(0.86, 0.7, ragged) * smoothstep(0.5, 0.72, ragged) * (0.5 + 0.5 * sin(a * 11.0 + r * 30.0));
          gl_FragColor = vec4(mix(vec3(0.006, 0.005, 0.004), uColor * 0.1, ember * uHeat), burn * 0.92);
        }`,
    }));
    this.scorch.frustumCulled = false; this.scorch.visible = false; this.scorch.renderOrder = 2;
    this.wgroup.add(this.scorch);
    this.ringFx = new THREE.Mesh(new THREE.RingGeometry(0.8, 1, 64).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, uniforms: { uColor: { value: new THREE.Color(1, 1, 1) }, uA: { value: 1 } },
      vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `uniform vec3 uColor; uniform float uA; void main(){ gl_FragColor = vec4(uColor * uA * 2.5, 1.0); }`,
    }));
    this.ringFx.visible = false;
    this.wgroup.add(this.ringFx);
    const hull = new THREE.MeshStandardMaterial({ color: 0x3c4148, metalness: 0.7, roughness: 0.62 });
    this.plate = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.12, 1.5), hull);
    this.plate.visible = false; this.plate.castShadow = true;
    this.wgroup.add(this.plate);
    // the tree that started it. Bigger than anything the forest grows, because it won.
    const c = document.createElement('canvas'); c.width = 256; c.height = 512;
    const g = c.getContext('2d')!;
    g.fillStyle = '#3a2a20'; g.fillRect(0, 0, 256, 512);
    for (let i = 0; i < 520; i++) { const x = (i * 97) % 256, y = (i * 193) % 512, v = 26 + (i * 31) % 60; g.fillStyle = `rgba(${v},${v * 0.72},${v * 0.55},0.75)`; g.fillRect(x, y, 3 + (i % 9), 30 + (i * 13) % 150); }
    const bark = new THREE.CanvasTexture(c); bark.wrapS = bark.wrapT = THREE.RepeatWrapping; bark.repeat.set(5, 9); bark.magFilter = THREE.LinearFilter; bark.colorSpace = THREE.SRGBColorSpace;
    this.trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 1.05, 30, 20, 1), new THREE.MeshStandardMaterial({ map: bark, bumpMap: bark, bumpScale: 2, roughness: 0.95 }));
    this.trunk.visible = false; this.trunk.castShadow = true;
    this.wgroup.add(this.trunk);
    this.heat = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uColor: { value: new THREE.Color(1, 0.5, 0.2) }, uA: { value: 1 } },
      vertexShader: `varying vec3 vN; varying vec3 vV; void main(){ vN = normalize(normalMatrix * normal); vec4 p = modelViewMatrix * vec4(position, 1.0); vV = normalize(-p.xyz); gl_Position = projectionMatrix * p; }`,
      fragmentShader: `uniform vec3 uColor; uniform float uA; varying vec3 vN; varying vec3 vV; void main(){ float f = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.2); gl_FragColor = vec4(uColor * f * uA * 2.4, 1.0); }`,
    }));
    this.heat.visible = false;
    this.wgroup.add(this.heat);
    this.layout(w);
  }

  /** Everyone's landing spot, from the world as it was generated. */
  private layout(w: World) {
    const T = w.terrain, L = w.layout;
    const at = (x: number, z: number) => V(x, T.height(x, z), z);
    const above = (v: THREE.Vector3, m: number) => { v.y = Math.max(v.y, T.height(v.x, v.z) + m); return v; };
    const slope = (x: number, z: number) => { const e = 2; return Math.hypot(T.height(x + e, z) - T.height(x - e, z), T.height(x, z + e) - T.height(x, z - e)) / (2 * e); };
    /** Flattest, or highest, spot in a box. */
    const find = (x0: number, x1: number, z0: number, z1: number, score: (x: number, z: number) => number) => {
      let best = at((x0 + x1) / 2, (z0 + z1) / 2), top = -Infinity;
      for (let x = x0; x <= x1; x += 6) for (let z = z0; z <= z1; z += 6) { const s = score(x, z); if (s > top) { top = s; best = at(x, z); } }
      return best;
    };
    /** Comets cross the frame on a diagonal: straight down the lens they'd read as nothing. */
    const across = (cam: THREE.Vector3, to: THREE.Vector3, side: number) => {
      const f = to.clone().sub(cam).normalize(), r = f.clone().cross(V(0, 1, 0)).normalize();
      return r.multiplyScalar(side * 0.85).add(V(0, 0.62, 0)).addScaledVector(f, -0.12).normalize();
    };
    const land = (id: CrewId, p: THREE.Vector3, hit: THREE.Vector3, hours: number, boost: number, side: number, wideCam: THREE.Vector3, closeCam: THREE.Vector3, closeTo: THREE.Vector3, yaw: number, dir = V(0, 0, 1)) => {
      const to = hit.clone().add(V(0, 30, 0)); // the sky is where the comet is
      this.lands.push({ id, at: p, hit, hours, boost, from: across(wideCam, to, side), wide: [wideCam, to], close: [above(closeCam, 0.45), closeTo], yaw, dir });
    };
    const face = (from: THREE.Vector3, to: THREE.Vector3) => Math.atan2(to.x - from.x, to.z - from.z);

    // Draxum: the biggest trunk in the north-east forest, shoulder to bark
    const tp = find(210, 290, -250, -170, (x, z) => -slope(x, z) - (w.forest.blocks(x, z, 4) ? 10 : 0)), td = V(-0.6, 0, 0.8).normalize();
    this.trunk.position.copy(tp).add(V(0, 14, 0)); this.trunk.visible = false;
    const a = tp.clone().addScaledVector(td, 1.85); a.y = T.height(a.x, a.z);
    const aSide = V(td.z, 0, -td.x);
    land('strong', a, a.clone().addScaledVector(td, 6), 18.2, 2.6, 1, above(a.clone().addScaledVector(td, 62).add(V(20, 34, 0)), 30), a.clone().addScaledVector(aSide, 3.1).addScaledVector(td, 0.7).add(V(0, 0.9, 0)), a.clone().add(V(0, 1.45, 0)).addScaledVector(td, -0.5), face(a, tp));

    // Lyrra: splashes down mid-lake, wades to the shore in front of us
    const d = V(-0.75, 0, -0.66).normalize(), c0 = V(LAKE.x, 0, LAKE.z);
    let wade = 0, shore = 0;
    for (let s = 0; s < 120; s += 0.5) { const h = T.height(c0.x + d.x * s, c0.z + d.z * s); if (!wade && h > -0.95) wade = s; if (h > 0.3) { shore = s; break; } }
    const m = c0.clone().addScaledVector(d, wade), sh = c0.clone().addScaledVector(d, shore);
    // the wide sits out over the water: nothing can stand in front of the lens there
    land('medic', m, c0.clone().addScaledVector(d, Math.max(4, wade - 26)), 19.5, 1.05, -1, sh.clone().addScaledVector(d, -7).add(V(0, 5, 0)), sh.clone().add(V(0.6, 0.85, 0)), m.clone().addScaledVector(d, 2).add(V(0, 0.75, 0)), face(c0, sh), d);

    this.lands[1].wide[1].y = 3; // horizon mid-frame, so the splash is in shot

    // Bolzar: a flat rock in the southern hills
    const b = find(10, 90, 290, 370, (x, z) => -slope(x, z) - Math.abs(T.height(x, z) - 30) * 0.002);
    land('builder', b, b.clone(), 20.3, 1.5, 1, above(b.clone().add(V(-50, 30, -44)), 28), b.clone().add(V(-2.2, 1.05, -2.3)), b.clone().add(V(0, 0.75, 0)), face(b, V(b.x - 2.2, 0, b.z - 2.3)));

    // Skyvra: against her pod, which is where the rescue finds her
    const e = L.crewSpot.clone(), away = e.clone().sub(L.pod2).setY(0).normalize(), es = V(away.z, 0, -away.x);
    land('explorer', e, L.pod2.clone(), 4.9, 1.2, -1, above(e.clone().addScaledVector(away, 60).add(V(0, 34, 0)), 30), e.clone().addScaledVector(away, 2.5).addScaledVector(es, 0.9).add(V(0, 0.75, 0)), e.clone().add(V(0, 0.6, 0)).addScaledVector(away, -0.3), face(e, e.clone().addScaledVector(away, 3)));

    // Nuvexa: the highest ledge you could stand on, past the valley
    const s = find(-240, -30, -670, -550, (x, z) => T.height(x, z) - (slope(x, z) > 0.75 ? 1000 : 0));
    const out = V(-s.x, 0, -s.z).normalize();
    land('social', s, s.clone(), 5.25, 1.25, 1, above(s.clone().addScaledVector(out, 120).add(V(30, 30, 0)), 20), s.clone().addScaledVector(out, 2.4).add(V(0.5, 1.5, 0)), s.clone().add(V(0, 1.45, 0)), face(s, s.clone().addScaledVector(out, 3)), out);

    // The player: the clearing where the wake-up starts
    const z = at(0, 2);
    land('scientist', z, z.clone(), 19.3, 1.1, 1, z.clone().add(V(-5, 1.5, 12)), z.clone().add(V(-2.6, 0.55, 3.6)), z.clone().add(V(0, 1.1, 0)), 0.35);
    this.lands[5].wide = [z.clone().add(V(-5, 1.5, 12)), z.clone().add(V(5, 24, -14))];
    this.lands[5].from = V(0.18, 1, -0.4).normalize();
  }

  /** Compile the sequence's world materials while the game loads. */
  warm(w: World, draw: (scene: THREE.Scene, cam: THREE.PerspectiveCamera) => void) {
    this.buildWorldFx(w);
    const shown = [this.scorch, this.ringFx, this.plate, this.heat, this.trunk];
    shown.forEach((o) => (o.visible = true));
    [this.dust, this.smoke, this.fire, this.spray].forEach((b) => b.play(0.1));
    this.worldTrails[0].draw((s, o) => o.set(0, 40 + s * 30, 0), this.wcam, 1, 0);
    this.wcam.position.set(0, 44, 30); this.wcam.lookAt(0, 44, 0); this.wcam.updateMatrixWorld();
    draw(w.scene, this.wcam);
    shown.forEach((o) => (o.visible = false));
    [this.dust, this.smoke, this.fire, this.spray].forEach((b) => (b.points.visible = false));
    this.worldTrails[0].mesh.visible = false;
  }

  /** Draw the crew once under every lighting the title sequence puts them in, while the game loads. Lights decide
   *  which shader each material needs: the crew were only ever compiled for the lit deck, so the first frame with them
   *  in open space (after the ship breaks) compiled every garment at once and froze for seconds on the GPU, and the
   *  first landing (each set adds a sky light) did it again. Also builds and draws the five landing sets. */
  warmStages(draw: (scene: THREE.Scene, cam: THREE.PerspectiveCamera) => void) {
    const cast = this.crew;
    const saved = ORDER.map((id) => { const c = cast[id]; return { c, parent: c.root.parent, p: c.root.position.clone(), q: c.root.quaternion.clone(), v: c.root.visible }; });
    const wasInterior = this.set.interior.group.visible;
    const cam = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 40000);
    const line = (at: THREE.Vector3) => ORDER.forEach((id, i) => {
      const c = cast[id];
      this.group.add(c.root); c.root.visible = true; c.root.quaternion.identity();
      c.root.position.copy(at).add(V(-2.5 + i, 0, 0)); c.root.updateMatrixWorld(); c.animate('float', 0, 0, 0, 0.016);
    });
    // open space, as from the ship breaking to the fates
    this.set.show('deep');
    line(V(0, 0, 0));
    cam.position.set(0, 1.2, 7); cam.lookAt(0, 1, 0); cam.updateMatrixWorld();
    draw(this.set.scene, cam);
    // each landing set, with the crew standing in it
    for (const id of ORDER.slice(0, 5)) {
      const o = this.worldStage(id);
      line(o);
      cam.position.copy(o).add(V(0, 1.4, 7)); cam.lookAt(o.clone().add(V(0, 1, 0))); cam.updateMatrixWorld();
      draw(this.set.scene, cam);
    }
    if (this.stageG) this.stageG.visible = false;
    this.stageOn = false;
    for (const x of saved) { x.parent?.add(x.c.root); x.c.root.position.copy(x.p); x.c.root.quaternion.copy(x.q); x.c.root.visible = x.v; x.c.root.updateMatrixWorld(); }
    this.set.interior.group.visible = wasInterior;
  }

  private get crew() { const ids: CrewId[] = ['scientist', 'strong', 'medic', 'explorer', 'builder', 'social']; return Object.fromEntries(ids.map((id, i) => [id, this.set.interior.crew[i]])) as Record<CrewId, Character>; }

  /** Set by main: compiles the world as the title shot and the wake-up show it (warmWorld), some beats before the hit. */
  onWarmWorld: (() => void) | null = null;
  private worldWarmed = false;
  /**
   * The world as the title shot and the wake-up after it draw it: the six in it, the play's own bodies (the player, the
   * people, the explorer's stand-in) shown, for one compile of every program its first draw would build. All put back
   * at once (no frame is drawn in between). GPU take pods8 a: the title shot, the first draw of the world in a New Game,
   * froze for 2.0 s building 43 programs, and the wake-up's first frames for 0.5 s more.
   */
  warmWorld(compile: (scene: THREE.Scene, cam: THREE.PerspectiveCamera) => void) {
    const w = this.world(); if (!w) return;
    const cast = this.crew;
    const saved = ORDER.map((id) => { const c = cast[id]; return { c, parent: c.root.parent, v: c.root.visible }; });
    const shown = [...this.extras(), w.explorer.root].map((o) => [o, o.visible] as const);
    // from where the world is first seen (the scientist's landing, wide): its near trees are shown for the compile
    const l = this.lands.find((x) => x.id === 'scientist');
    if (l) { this.wcam.position.copy(l.wide[0]); this.wcam.fov = 46; this.wcam.updateProjectionMatrix(); this.wcam.lookAt(l.wide[1]); w.prepView(this.wcam); }
    for (const id of ORDER) { const c = cast[id]; w.scene.add(c.root); c.root.visible = true; }
    for (const [o] of shown) o.visible = true;
    try { compile(w.scene, this.wcam); } finally {
      for (const x of saved) { if (x.parent) x.parent.add(x.c.root); else x.c.root.removeFromParent(); x.c.root.visible = x.v; }
      for (const [o, v] of shown) o.visible = v;
    }
    // the cast now carry the world's atmosphere in their materials (main.ts patches the world before a warm-up): their
    // programs for the film's own set, where they are drawn until the hit, are built too
    compile(this.set.scene, this.set.camera);
  }

  /** Rolls the sequence; `done` fires at the end or on a skip. */
  async play(done: () => void) {
    this.onDone = done;
    this.cast = this.crew;
    const w = this.getWorld();
    if (w) this.buildWorldFx(w);
    this.cues.forEach((c) => (c.done = false));
    this.trails[5].color = this.playerGlow();
    this.time = 0; this.lag = 0; this.cur = null; this.inWorld = false; this.lastCue = -1;
    this.worldWarmed = false;
    this.el.root.classList.remove('hidden');
    this.el.card.style.opacity = '0'; this.el.title.style.opacity = '0';
    // the rendered film if there is one; test runs on a held clock always use the real-time scene
    this.video = this.manual ? null : await FilmVideo.open('scatter', this.el.root, this.small);
    this.score = await audio.playScore('theme', 'theme_sfx');
    // (only now: taken out of the pull's last picture before the film was ready, the six vanished from it for the frames between)
    for (const id of ORDER) { const c = this.cast[id]; c.root.rotation.set(0, 0, 0); this.group.add(c.root); c.root.visible = false; }
    this.playing = true;
  }

  /** Test hook: jump to a beat. Everything on screen is derived from it. */
  seek(b: number) {
    if (!this.playing) return;
    this.time = b * BEAT;
    this.score = null;
    this.cues.forEach((c) => { c.done = c.b < b; });
  }
  get beat() { return this.time / BEAT; }
  get lengthSeconds() { return beat.length * BEAT; }

  skip() { if (this.playing) this.finish(); }

  private finish() {
    for (const el of this.tags) el.style.opacity = '0';
    if (this.fateEl) this.fateEl.style.opacity = '0';
    if (this.sys) this.sys.group.visible = false;
    if (this.stageG) this.stageG.visible = false;
    if (this.vacuum) { this.vacuum = false; audio.vacuum(false); }
    this.playing = false;
    this.video?.close(); this.video = null;
    this.score?.stop(); this.score = null; audio.filmBeds.score = 0;
    this.ui.subtitle(null);
    voice.stop();
    this.clear();
    this.el.root.classList.add('hidden');
    Renderer.current?.setFilm();
    Renderer.current?.setDof(0, 0);
    const { interior, sun, ship } = this.set;
    for (const id of ORDER) {
      const c = this.cast[id];
      c.setLimbs(null); c.setFace(null); c.setLookTarget(null); c.root.visible = true; c.root.quaternion.identity();
      interior.group.add(c.root);
    }
    this.cine.resetEvent();
    sun.intensity = 3.2; sun.color.set(0xfff2e0); sun.position.copy(V(1, 0.22, 0.55).normalize()).multiplyScalar(100);
    ship.group.scale.set(1, 1, 1);
    this.mend();
    this.setRig(null);
    const { dome } = this.set;
    dome.uniforms.uWarp.value = 0; dome.uniforms.uOther.value = 0; dome.uniforms.uBH.value = 0;
    const w = this.world();
    if (w) { w.explorer.root.visible = true; w.grass.setClearings(w.clearings); }
    this.extras().forEach((o) => (o.visible = true));
    const f = this.onDone; this.onDone = null;
    this.inWorld = false;
    f?.();
  }

  private world() { return this.getWorld(); }

  private mend() {
    const b = this.set.ship.broken;
    b.spine.visible = true; b.front.visible = false; b.rear.visible = false;
    this.set.ship.group.children.forEach((c) => { if (c.userData.hatchPart) c.visible = true; });
    this.set.ship.ring.position.set(0, 0, 1.2); this.set.ship.ring.rotation.set(0, 0, 0);
    this.set.ship.group.children.forEach((c) => { const u = c.userData.film as { p: THREE.Vector3; q: THREE.Quaternion } | undefined; if (u) { c.position.copy(u.p); c.quaternion.copy(u.q); } });
  }

  /** Hide everything that belongs to one shot only. */
  private clear() {
    for (const tr of [...this.trails, ...this.worldTrails]) tr.mesh.visible = false;
    this.embers.points.visible = false; this.debris.mesh.visible = false; this.shards.mesh.visible = false; this.crack.visible = false;
    if (this.dust) { [this.dust, this.smoke, this.fire, this.spray].forEach((b) => (b.points.visible = false)); [this.scorch, this.ringFx, this.plate, this.heat, this.trunk].forEach((o) => (o.visible = false)); }
    for (const id of ORDER) if (this.cast[id]) { this.cast[id].root.visible = false; this.cast[id].setLimbs(null); this.cast[id].setFace(null); this.cast[id].look2(0, 0); }
    this.seen.clear();
  }

  private act(id: CrewId, p: THREE.Vector3, q: THREE.Quaternion | null, pose: CrewPose, limbs: Limbs | null, face: Face | null = null) {
    const c = this.cast[id];
    c.root.visible = true;
    c.root.position.copy(p);
    if (q) c.root.quaternion.copy(q);
    c.setLimbs(limbs); c.setFace(face);
    this.poses[id] = pose;
    this.seen.add(id);
    return c;
  }

  private lens(from: THREE.Vector3, to: THREE.Vector3, fov: number, focus: number, aperture: number, roll = 0, up: THREE.Vector3 | null = null) {
    const cam = this.inWorld ? this.wcam : this.set.camera;
    cam.position.copy(from);
    cam.up.copy(up ?? this.tmp3.set(0, 1, 0));
    cam.lookAt(to);
    if (roll) cam.rotateZ(roll);
    if (cam.fov !== fov) { cam.fov = fov; cam.updateProjectionMatrix(); }
    cam.updateMatrixWorld();
    Renderer.current?.setDof(focus, aperture);
    return cam;
  }

  private hole(x: number, y: number, z: number, warp = 0, other = 0) {
    const u = this.set.dome.uniforms;
    u.uBH.value = 1; u.uBHPos.value.set(x, y, z); u.uWarp.value = warp; u.uOther.value = other; u.uNebula.value = 0.8;
  }

  private setRig(l: { p: THREE.Vector3; color: number; i: number; d?: number }[] | null) {
    const scene = this.inWorld ? this.world()!.scene : this.set.scene;
    const rig = scene.getObjectByName('cutscene-rig');
    if (!rig) return;
    rig.children.forEach((c, i) => {
      const light = c as THREE.PointLight, s = l?.[i];
      if (s) { light.position.copy(s.p); light.color.set(s.color); light.intensity = s.i; light.distance = s.d ?? 12; } else light.intensity = 0;
    });
  }

  private sun(dir: THREE.Vector3, color: number, i: number) {
    const s = this.set.sun;
    s.position.copy(dir).normalize().multiplyScalar(100); s.color.set(color); s.intensity = i;
  }

  private sysOn = false;
  private homeSun: THREE.Vector3 | null = null;
  private sys: { group: THREE.Group; at: Record<CrewId, THREE.Vector3> } | null = null;
  /** The system the six are thrown into, for the wide shot: simple lit bodies, each where one of them comes down. */
  private system() {
    if (this.sys) return this.sys;
    const g = new THREE.Group(), at = {} as Record<CrewId, THREE.Vector3>;
    const ball = (r: number, color: number, p: THREE.Vector3, o: { emissive?: number; rough?: number; flat?: boolean } = {}) => {
      const m = new THREE.Mesh(o.flat ? new THREE.IcosahedronGeometry(r, 1) : new THREE.SphereGeometry(r, 48, 24), new THREE.MeshStandardMaterial({ color, roughness: o.rough ?? 0.9, emissive: o.emissive ?? 0, emissiveIntensity: 0.35, flatShading: !!o.flat }));
      m.position.copy(p); g.add(m); return m;
    };
    // the green world (the planet we play) is the set's own `home` at the origin, radius 400
    at.scientist = V(-60, 230, 320);
    // the ringed giant, far behind and to the right, and its haze-orange moon (Draxum)
    const giant = ball(520, 0xcdb48a, V(1900, 260, -2300));
    const ring = new THREE.Mesh(new THREE.RingGeometry(680, 1150, 96), new THREE.MeshBasicMaterial({ color: 0xd8c9a8, transparent: true, opacity: 0.55, side: THREE.DoubleSide }));
    ring.position.copy(giant.position); ring.rotation.set(-1.25, 0.25, 0); g.add(ring);
    at.strong = ball(95, 0xd07a2a, V(1150, 520, -1500), { emissive: 0x5a2a08 }).position;
    // the band of rock between: Skyvra's is one of these
    for (let i = 0; i < 26; i++) { const a = i * 0.47; const r = ball(10 + (i * 7) % 16, 0x77726a, V(700 + Math.cos(a) * 520 + i * 9, -180 + Math.sin(i * 1.3) * 70, -500 + Math.sin(a) * 420), { flat: true }); if (i === 9) at.explorer = r.position; }
    // a small grey moon with one bright rim (Lyrra), and a broken moonlet (Bolzar)
    at.medic = ball(80, 0x9a9aa2, V(-900, 380, -900)).position;
    at.builder = ball(70, 0x6f5a4a, V(-520, -420, 500), { flat: true }).position;
    // the cloud planet, nearer the star, gold (Nuvexa)
    at.social = ball(210, 0xe8c25a, V(1500, -520, 700), { emissive: 0x6a4a10, rough: 1 }).position;
    // lit from our side of the system, so every world shows its day side and not a thin crescent
    const sun = new THREE.DirectionalLight(0xfff2dc, 2.6); sun.position.set(-1400, 1500, 3000); g.add(sun, sun.target);
    this.set.scene.add(g); g.visible = false;
    return (this.sys = { group: g, at });
  }

  /** How each one falls (shot list H3): Draxum fights it, Lyrra goes still, Bolzar curls up, Nuvexa reaches for the
   * others, Skyvra laughs, Zenvik stares at the hole. Each starts in the same shock (the first fifth of the single) and
   * turns into their own. Returns the body, the face and the head (a look2 pair, or 'hole' for a fixed stare). */
  private fallReact(id: CrewId, k: number, t: number, n: number, thrash: number): [Limbs, Face, [number, number] | 'hole'] {
    const own = smoothstep(0.12, 0.45, k), shock: Face = { fear: 0.8, open: 0.45 };
    const wander: [number, number] = [nz(t * 2.7, n + 1) * 0.8, nz(t * 2.1, n + 2) * 0.3];
    const mixF = (f: Face): Face => { const o: Face = {}; for (const key of ['smile', 'frown', 'fear', 'squint', 'open', 'blink'] as const) o[key] = lerp(shock[key] ?? 0, f[key] ?? 0, own); return o; };
    switch (id) {
      case 'strong': { // fights it: big swimming strokes, teeth set, shouting in bursts
        const shout = Math.max(0, Math.sin(t * 5.5)) ** 2;
        return [flail(FALL.strong, t * 1.4, n * 4.3, lerp(thrash, 1.25, own)), mixF({ frown: 0.95, squint: 0.45, open: 0.15 + 0.6 * shout }), wander];
      }
      case 'medic': { // goes still: the thrash runs out, arms come in to the body, the eyes close and stay closed
        const still: Limbs = { armL: [0.25, -0.95, 0.2], foreL: [-0.6, 0.2, 0.75], armR: [-0.25, -0.95, 0.2], foreR: [0.6, 0.2, 0.75], legL: [0.06, -1, 0.04], shinL: [0.02, -1, -0.12], legR: [-0.03, -1, 0.1], shinR: [0.05, -1, -0.1], hair: [0, 1, 0] };
        return [mixLimbs(flail(FALL.medic, t, n * 4.3, 0.6), flail(still, t * 0.4, n, 0.05), own), mixF({ blink: smoothstep(0.35, 0.6, k), smile: 0.05, fear: 0.1 }), [wander[0] * (1 - own), 0.25 * own]];
      }
      case 'builder': { // curls: knees to the chest, arms round them, head down
        const curl: Limbs = { armL: [0.35, -0.5, 0.8], foreL: [-0.7, -0.1, 0.7], armR: [-0.35, -0.5, 0.8], foreR: [0.7, -0.1, 0.7], legL: [0.15, -0.15, 1], shinL: [0.05, -1, 0.1], legR: [-0.15, -0.15, 1], shinR: [-0.05, -1, 0.1], bend: 0.85, hair: [0, 1, 0] };
        return [mixLimbs(flail(FALL.builder, t, n * 4.3, thrash), flail(curl, t * 0.5, n, 0.06), own), mixF({ fear: 0.75, frown: 0.6, squint: 0.7 }), [wander[0] * (1 - own), lerp(wander[1], 0.5, own)]];
      }
      case 'social': { // reaches: one arm out towards the others (the lens), fingers wide, the other arm for balance
        const reach: Limbs = { ...FALL.social, armR: [-0.15, 0.25, 1], foreR: [-0.05, 0.2, 1], armL: [0.95, -0.1, -0.2], foreL: [0.9, 0.2, -0.1], openHands: true };
        return [mixLimbs(flail(FALL.social, t, n * 4.3, thrash), flail(reach, t * 0.6, n, 0.12), own), mixF({ fear: 0.7, open: 0.35, frown: 0.2 }), [lerp(wander[0], 0, own), lerp(wander[1], -0.1, own)]];
      }
      case 'explorer': { // laughs: the fear breaks into a laugh, head back, the body lets go into the spin
        const laugh = 0.5 + 0.5 * Math.max(0, Math.sin(t * 9));
        return [flail({ ...FALL.explorer, openHands: true }, t, n * 4.3, lerp(thrash, 0.45, own)), mixF({ smile: 0.85, open: 0.25 + 0.4 * laugh, squint: 0.35 }), [wander[0] * (1 - own), lerp(wander[1], -0.35, own)]];
      }
      default: // the player stares: the body slows, the eyes do not leave the hole and do not blink
        return [flail(FALL.scientist, t, n * 4.3, lerp(thrash, 0.2, own)), mixF({ fear: 0.85, open: 0.3, blink: 0 }), own > 0.3 ? 'hole' : wander];
    }
  }

  private stageG: THREE.Group | null = null;
  private stageOn = false;
  /** A piece of each world to stand on, with its sky: built once, shown one at a time, far from everything else. */
  private worldStage(id: CrewId) {
    if (!this.stageG) {
      this.stageG = new THREE.Group(); this.set.scene.add(this.stageG);
      // Ground per world, built so it reads at human scale: a dense grid near them (cells of centimetres under the body,
      // tens of metres at the horizon), small undulation, mid-ground swells, ridges on the horizon, craters on the airless
      // ones, the asteroid's ground curving away (a small body: the horizon is close), mottled colour, and stones from
      // pebbles to boulders so the eye has sizes to measure them by.
      const TER: Record<string, { curve: number; craters: number; pebbles: number; ridge: number; mott: number }> = {
        strong: { curve: 0, craters: 0, pebbles: 260, ridge: 30, mott: 0.25 }, medic: { curve: 0, craters: 26, pebbles: 520, ridge: 55, mott: 0.3 },
        explorer: { curve: 260, craters: 14, pebbles: 420, ridge: 0, mott: 0.35 }, builder: { curve: 0, craters: 0, pebbles: 460, ridge: 70, mott: 0.4 },
        social: { curve: 0, craters: 0, pebbles: 0, ridge: 0, mott: 0.15 } };
      const sx = new Simplex(7);
      const heightAt = (name: string, relief: number, craters: [number, number, number][]) => (x: number, z: number) => {
        const T = TER[name], d = Math.hypot(x, z);
        if (name === 'social') {
          // a cloud deck seen from just above it: rounded cells of rising cloud with creases between them (billow
          // noise: round tops, sharp seams), small near the raft, big further out, and the deck curving away with the
          // planet; the raft rides in a hollow of it
          const bil = (f: number, o: number, n = 3) => Math.abs(sx.fbm(x * f + o, z * f - o * 0.7, n));
          const cells = bil(0.06, 3) ** 0.75 * 3.2 + bil(0.17, 11, 2) ** 0.8 * 0.9 + bil(0.016, 23) ** 0.7 * 14 * smoothstep(50, 240, d);
          return (cells - 1.4) * smoothstep(6, 22, d) - 0.7 * smoothstep(3.5, 7, d) - (d * d) / (2 * 7000);
        }
        let y = sx.fbm(x * 0.35, z * 0.35, 3) * 0.16 * smoothstep(1.8, 8, d);
        y += sx.fbm(x * 0.03 + 3, z * 0.03, 3) * 3.5 * smoothstep(8, 70, d) * relief;
        if (T.ridge) { const n = 1 - Math.abs(sx.fbm(x * 0.004 + 9, z * 0.004, 4)); y += n * n * T.ridge * smoothstep(160, 700, d) * relief; }
        for (const [cx, cz, r] of craters) { const q = Math.hypot(x - cx, z - cz) / r; if (q < 1.6) y += r * (q < 1 ? 0.18 * (q * q - 1) + 0.06 * q ** 6 : 0.06 * Math.exp(-(((q - 1) * 5) ** 2))); }
        if (T.curve) y -= (d * d) / (2 * T.curve);
        return y;
      };
      const lumpy = (r: number, seed: number, detail = 3, squash = 0.72) => {
        // the polyhedron comes unindexed (every face its own corners): weld it, or the normals are per face and every stone
        // shows its facets
        const raw = new THREE.IcosahedronGeometry(1, detail); raw.deleteAttribute('normal'); raw.deleteAttribute('uv');
        const geo = mergeVertices(raw), q = geo.getAttribute('position'), n = new Simplex(seed);
        for (let i = 0; i < q.count; i++) {
          const x = q.getX(i), y = q.getY(i), z = q.getZ(i);
          const k = 1 + 0.32 * n.fbm(x * 1.3 + seed, y * 1.3 - z, 4) + 0.18 * n.noise2(y * 3.1 + z, x * 2.7) + 0.08 * n.noise2(z * 6, x * 6 + y);
          q.setXYZ(i, x * r * k, y * r * k * squash, z * r * k);
        }
        geo.computeVertexNormals(); return geo;
      };
      let ground: (x: number, z: number) => number = () => 0;
      const mk = (name: string, ground0: number, rough: number, extra: (g: THREE.Group) => void, relief = 1, amb: [number, number, number] = [0x8090a0, 0x202020, 0.5]) => {
        const g = new THREE.Group(); g.name = name;
        const T = TER[name], rnd = mulberry32(name.length * 131 + 17);
        const craters: [number, number, number][] = [];
        for (let i = 0; i < T.craters; i++) { const a = rnd() * Math.PI * 2, d = 7 + rnd() ** 1.5 * 260, r = 1.2 + rnd() ** 2.5 * (d < 40 ? 6 : 40); craters.push([Math.cos(a) * d, Math.sin(a) * d, r]); }
        ground = heightAt(name, relief, craters);
        const N = 190, geo = new THREE.PlaneGeometry(2, 2, N, N); geo.rotateX(-Math.PI / 2);
        const p = geo.getAttribute('position'), col = new Float32Array(p.count * 3), base = new THREE.Color(ground0);
        for (let i = 0; i < p.count; i++) {
          const ux = p.getX(i), uz = p.getZ(i), x = Math.sign(ux) * 1200 * Math.abs(ux) ** 2.6, z = Math.sign(uz) * 1200 * Math.abs(uz) ** 2.6;
          const y = ground(x, z); p.setXYZ(i, x, y, z);
          const m = 1 + T.mott * sx.fbm(x * 0.12 + 5, z * 0.12, 3) + 0.12 * sx.noise2(x * 1.7, z * 1.7) * smoothstep(30, 3, Math.hypot(x, z));
          col[i * 3] = m; col[i * 3 + 1] = m; col[i * 3 + 2] = m;
        }
        geo.setAttribute('color', new THREE.BufferAttribute(col, 3)); geo.computeVertexNormals();
        g.add(new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: base, roughness: rough, vertexColors: true })));
        // stones: many small ones near, fewer and bigger further out; each sunk a third into the ground
        if (T.pebbles) {
          const pg = lumpy(1, 11, 1, 0.6), pm = new THREE.MeshStandardMaterial({ color: base.clone().multiplyScalar(0.8), roughness: 1 });
          const inst = new THREE.InstancedMesh(pg, pm, T.pebbles), o = new THREE.Object3D();
          for (let i = 0; i < T.pebbles; i++) {
            const a = rnd() * Math.PI * 2, d = 1.3 + rnd() ** 1.8 * 45, sz = (0.025 + rnd() ** 3 * 0.3) * (1 + d * 0.015);
            const x = Math.cos(a) * d, z = Math.sin(a) * d;
            o.position.set(x, ground(x, z) - sz * 0.25, z); o.rotation.set(rnd() * 6, rnd() * 6, rnd() * 6); o.scale.set(sz * (0.7 + rnd() * 0.6), sz, sz * (0.7 + rnd() * 0.6)); o.updateMatrix(); inst.setMatrixAt(i, o.matrix);
            const c = 0.75 + rnd() * 0.45; inst.setColorAt(i, new THREE.Color(c, c, c));
          }
          g.add(inst);
        }
        g.add(new THREE.HemisphereLight(amb[0], amb[1], amb[2]));
        extra(g); this.stageG!.add(g); return g;
      };
      // a boulder: a lumpy, squashed stone sitting in the ground at (x, z); y is how far its middle stands above it (a y
      // well above its size is a stone floating in the sky, as on the asteroid)
      let rockSeed = 1;
      const rock = (g: THREE.Group, r: number, x: number, y: number, z: number, color: number) => { const m = new THREE.Mesh(lumpy(r, rockSeed++), new THREE.MeshStandardMaterial({ color, roughness: 0.95 })); m.position.set(x, y > r * 1.5 ? y : ground(x, z) + Math.min(y, r * 0.45), z); m.rotation.set(x * 0.1, y + z, z * 0.07); g.add(m); return m; };
      const sky = (g: THREE.Group, r: number, x: number, y: number, z: number, color: number, emissive = 0) => { const m = new THREE.Mesh(new THREE.SphereGeometry(r, 48, 24), new THREE.MeshStandardMaterial({ color, roughness: 1, emissive, emissiveIntensity: 0.5 })); m.position.set(x, y, z); g.add(m); return m; };
      // Methryx: black slush, orange haze, the ringed giant huge on the horizon
      mk('strong', 0x2a2018, 0.5, (g) => { ringedGiant(g, V(-170, 45, -560), 110, V(0.7, 0.4, 0.6)); rock(g, 1.2, 3, 0.2, -4, 0x2a211a); rock(g, 0.7, -4, 0.1, -2, 0x2a211a); rock(g, 2.2, -7, 0.5, -9, 0x2a211a); rock(g, 3.5, 11, 1, -18, 0x241c16);
        // a black methane lake behind him, flat and glossy
        const lake = new THREE.Mesh(new THREE.CircleGeometry(26, 48), new THREE.MeshStandardMaterial({ color: 0x050403, roughness: 0.08, metalness: 0.6 })); lake.rotation.x = -Math.PI / 2; lake.position.set(4, ground(4, -34) + 0.25, -34); lake.scale.set(1.6, 1, 0.7); g.add(lake); }, 0.6, [0xc8803a, 0x2a1a0c, 0.95]);
      // the grey moon: dust, hard light, a torn piece of hull
      mk('medic', 0x8a8a90, 1, (g) => { const h = new THREE.Mesh(new THREE.BoxGeometry(5, 3.2, 0.25), new THREE.MeshStandardMaterial({ color: 0xb9bcc4, roughness: 0.4, metalness: 0.7 })); h.position.set(-3.5, 1.2, -4); h.rotation.set(0.2, 0.5, 0.35); g.add(h); rock(g, 0.9, 4, 0.2, -5, 0x77777c); rock(g, 0.5, 2, 0.1, -2.5, 0x77777c); rock(g, 2.6, -11, 0.7, -14, 0x6c6c72); rock(g, 6, 22, 2, -44, 0x64646a); rock(g, 0.35, -1.5, 0.08, 1.2, 0x808086); }, 1, [0x8088a0, 0x18181c, 0.35]);
      // the asteroid: bare tumbling rock, nothing else but stars
      mk('explorer', 0x4a4640, 1, (g) => { rock(g, 2.4, -5, 0.6, -6, 0x55504a); rock(g, 1.1, 4, 0.3, -3, 0x55504a); rock(g, 5, 14, 9, -40, 0x3c3a36); rock(g, 3, -22, 14, -60, 0x3c3a36); rock(g, 0.6, 2, 0.15, 1, 0x55504a); rock(g, 1.6, 9, 4, -22, 0x3c3a36); rock(g, 0.9, -12, 7, -30, 0x3c3a36); rock(g, 2.2, 30, 18, -80, 0x33312e);
        // billions of years on: the sun she sees is an old red one, big and dim, with a faint glow round it
        g.add(oldSun(V(30, 270, -120), 24)); }, 0.25, [0x6a7890, 0x101014, 0.4]);
      // Shardrift: split cliffs, old metal
      mk('builder', 0x5a4636, 1, (g) => { rock(g, 9, -15, 5, -12, 0x4a392c); rock(g, 12, 19, 7, -16, 0x4a392c); rock(g, 6, 0, 2, -20, 0x3a2c22); rock(g, 1.1, 3.5, 0.3, -2.5, 0x4a392c);
        // old metal in the split: ribs of something that was built here long ago
        for (let i = 0; i < 4; i++) { const b = new THREE.Mesh(new THREE.BoxGeometry(0.3, 7, 0.3), new THREE.MeshStandardMaterial({ color: 0x8a8f96, roughness: 0.45, metalness: 0.8 })); b.position.set(-3 + i * 2.1, 3, -10 - i * 0.6); b.rotation.set(0.1 * i, 0, 0.18 - i * 0.12); g.add(b); } }, 1.6, [0xb09a84, 0x1c140e, 0.7]);
      // Aerolis: a raft of hull on gold cloud to every horizon
      mk('social', 0xe2c46a, 1, (g) => { const d = hullRaft(); d.position.set(0, 0.16, 0); d.rotation.set(0.03, 0.4, -0.04); g.add(d);
        // the floor is cloud, not ground: cells of billowing cloud lit from the low sun's side, shaded in their seams,
        // fading into gold haze; heaps of cumulus standing up out of the deck (many rounded puffs each, the edges thin
        // and torn: hard-edged lumps read as rock); over it all a thick hot sky, gold at the horizon, thinning upwards
        // to a young universe's dark, with a few small blue galaxies and hardly any stars
        const sunD = V(0.3, 0.26, -0.92).normalize();
        (g.children[0] as THREE.Mesh).material = cloudFloorMat(sunD);
        const cm = cloudTowerMat(sunD), rr = mulberry32(913);
        const heaps: [number, number, number][] = [[-70, -150, 26], [55, -120, 18], [140, -260, 44], [-190, -320, 52], [10, -420, 70], [260, -180, 30], [-300, -90, 34], [90, -40, 9], [-40, -60, 11], [-120, 40, 22], [180, 90, 28], [380, -420, 80]];
        for (const [x, z, r] of heaps) { const c = new THREE.Mesh(cumulus(r, Math.floor(rr() * 1e6)), cm); c.position.set(x, ground(x, z) - r * 0.35, z); c.rotation.y = rr() * 6.28; c.renderOrder = 3; g.add(c); }
        g.add(aerolisSky(sunD)); }, 0, [0xffe9b0, 0x6a4a20, 0.55]);
      this.stageG.children.forEach((c, i) => c.position.set(i * 4000, -20000, 0));
    }
    for (const c of this.stageG.children) c.visible = c.name === id;
    this.stageG.visible = true; this.stageOn = true;
    return this.stageG.children.find((c) => c.name === id)!.position;
  }

  /** One of the five comes down on their own world, in the shot list's landing grammar (I1 to I6). */
  private arrive(id: CrewId, i: number, b: number, imp: number) {
    const o = this.worldStage(id), col = TRAIL[id], tt = (b - imp) * BEAT, hit = b >= imp;
    const u = this.set.dome.uniforms;
    u.uBH.value = 0; u.uWarp.value = 0;
    // each sky its own: orange haze, hard black, deep stars, dusty brown, gold
    const SKY: Record<string, [number, number, number]> = { strong: [0.5, 1, 1.05], medic: [0.05, 0, 0.9], explorer: [0.35, 0, 1], builder: [0.6, 1, 1.05], social: [0.9, 1, 0.8] };
    const [neb, other, exposure] = SKY[id];
    u.uNebula.value = neb; u.uOther.value = other;
    // whose sky is it: Lyrra's moon is in the crowded cluster round the black hole, which hangs in Bolzar's sky;
    // Skyvra came out billions of years on, under an old, dim sky; Nuvexa's universe is young and nearly starless
    if (id === 'builder') { this.hole(-1, 16, -24, 0, 0); u.uNebula.value = neb; }
    else if (id === 'medic') { this.hole(14, 9, -70, 0, 0); u.uNebula.value = neb; u.uStar.value = 2.6; }
    else if (id === 'explorer') { u.uStar.value = 0.45; u.uNebula.value = 0.15; }
    // Aerolis is in a universe born inside the black hole, still young: hardly any stars and a few small blue galaxies
    // (drawn by its own sky, aerolisSky); the dome's nebulae and the other-universe filaments are off
    else if (id === 'social') { u.uStar.value = 0.12; u.uOther.value = 0; u.uNebula.value = 0; }
    // each world's own sun: the light left over from the ship's last shot was painting every ground orange.
    // Thalwen: a hard white sun low over the rim. The asteroid: an old, dim sky, a faint cold light. Shardrift: the
    // haze round the black hole, dull and warm. Methryx: orange through methane haze. Aerolis: gold through cloud.
    const SUN: Record<string, [THREE.Vector3, number, number]> = { medic: [V(0.9, 0.25, 0.3), 0xffffff, 3.2], explorer: [V(-0.4, 0.5, 0.6), 0xb8c4e0, 0.9], builder: [V(-0.3, 0.4, -1), 0xd8a888, 1.4], strong: [V(0.7, 0.4, 0.6), 0xff9a50, 2.4], social: [V(0.3, 0.26, -0.92), 0xffd890, 2.6] };
    const [sd, sc, si] = SUN[id]; this.sun(sd, sc, si);
    // the landing grammar (shot list I1 to I6), in beats from the hit: the world first (-5), the hit (0), the body still,
    // then a breath (+4), eyes open and the body checks itself (+9), their sky (+14), and only then the line (+19)
    const ph = b - imp, sky0 = SKYDIR[id];
    // Nuvexa stands on her raft of hull, whose deck is 0.3 m up
    const lift = id === 'social' ? 0.3 : 0;
    // they lie where the hit left them (arrivals.ts TITLE_STILL): the shots find the head where it is on the ground
    const headBone = this.cast[id]?.head, head = headBone && this.seen.has(id) ? headBone.getWorldPosition(new THREE.Vector3()) : o.clone().add(V(0, 0.2 + lift, 0));
    let cam: THREE.Camera;
    if (ph < 0) cam = this.lens(o.clone().add(V(9, 1.4, 16)), o.clone().add(V(-6, 5 + 2 * clamp((ph + 5) / 5, 0, 1), -40)), 53, 30, 0.001); // I1 extreme wide, low: the world
    // (I2 and I3 creep in on the body: the body lies still by design, and with the lens held too the picture was a still for
    // about 7 s, Nuvexa's landing in glitch sweep G06. The body stays still; the lens does not)
    else if (ph < 4) cam = this.lens(o.clone().add(V(3.6, 0.7, 6.2).multiplyScalar(1 - 0.1 * easeInOut(clamp(ph / 4, 0, 1)))).add(shakeAt(b, 0.5 * after(b, imp, 1.0), this.tmp2)), o.clone().add(V(0, 0.8, 0)), 38, 7, 0.003); // I2 wide, low: the hit
    else if (ph < 9) { const u = clamp((ph - 4) / 5, 0, 1); cam = this.lens(o.clone().add(V(1.7 - 0.35 * u, 1.0 - 0.12 * u, 2.6 - 0.45 * u)), o.clone().add(V(0, 0.2 + lift, 0)), 30, 3.1 - 0.5 * u, 0.006); } // I3 medium, a slow push: still, then a breath
    else if (ph < 14) cam = this.lens(head.clone().add(V(0.45, 0.55, 0.85)), head.clone().add(V(0, -0.03, 0)), 24, 1.1, 0.01); // I4 close-up from above the face on the ground: eyes, then the check
    else if (ph < 19) { const u = easeInOut(clamp((ph - 14) / 5, 0, 1)); cam = this.lens(head.clone().add(V(sky0.x * 0.35, 0.12, sky0.z * 0.35 + 0.2)), head.clone().add(V(sky0.x * 10, lerp(0.5, sky0.y * 10, u), sky0.z * 10)), 53, 40, 0.001); } // I5 their eyeline up to the sky, from just in front of their eyes
    else cam = this.lens(head.clone().add(V(0.9, 0.5, 1.4)), head.clone().add(V(0, -0.05, 0)), 28, 1.8, 0.006); // I6 medium close: the look, then the line
    // the light comes down the sky to where they will be
    const tr = this.trails[i]; tr.color = col;
    if (!hit && ph > -2.5) { const h = clamp((b - (imp - 2)) / 2, 0, 1); const from = o.clone().add(V(-40, 60, -70)), to = o.clone().add(V(0, 0.4, 0)); tr.draw((s, out) => out.lerpVectors(from, to, Math.max(0, h - s * 0.35)), cam, 0.9, b, 2); }
    else tr.mesh.visible = false;
    if (hit) {
      // where the hit left them: crumpled on the ground, never sat or stood (LANDINGS.md; arrivals.ts TITLE_STILL). Still,
      // then a breath (+4), the eyes and a hand that checks the body (+9), the head turned up to their sky (+14), then
      // the line, said lying down. Getting up is their own arrival, the first time you play them
      const YAW: Record<string, number> = { strong: 2.2, medic: 2.6, explorer: 1.9, builder: 2.4, social: 2.0 };
      const hp = holdPose(TITLE_STILL[id]!, o.clone().add(V(0, lift, 0)), YAW[id] ?? 2);
      hp.limbs.bend = (hp.limbs.bend ?? 0) + (ph >= 4 ? Math.max(0, Math.sin((ph - 4) * BEAT * 1.9)) * 0.05 : 0);
      const eyes = ph < 9 ? 0 : 1;
      const face: Face = { blink: 1 - eyes * 0.6, frown: 0.25 + eyes * 0.35, squint: eyes * 0.5, open: 0.15 };
      const c = this.act(id, hp.pos, hp.quat, 'lie', hp.limbs, face);
      if (ph < 14) c.look2(0, 0); else { c.setLookTarget(null); c.look2(0, -0.35); }
      if (ph >= 9 && ph < 9.2 && !c.task) c.doTask(CHECK[id], { seconds: 5 * BEAT * 0.9, hands: 'R', prop: id === 'social' ? 'phone' : null });
      this.embers.set({ at: o.clone().add(V(0, 0.3, 0)), c0: col, c1: 0x202020, life: 1.6, speed: 5, drag: 1.4, grav: id === 'explorer' ? 0 : -2, size: 0.06, grow: 0.4, stagger: 0.1 }).play(tt);
    }
    // key light per world, and the colour of their own trail from behind
    // (on the asteroid the trail's rim sits close in and short, or it lit the rocks behind her red)
    const KEY: Record<string, number> = { strong: 0xffb070, medic: 0xffffff, explorer: 0xdfe8ff, builder: 0xffd0a0, social: 0xffe6a0 };
    this.setRig([{ p: o.clone().add(V(3, 4, 4)), color: KEY[id], i: ({ medic: 48, builder: 60, social: 22, strong: 44 } as Record<string, number>)[id] ?? 34, d: 18 }, id === 'explorer' ? { p: o.clone().add(V(-1.1, 1.3, -1.1)), color: new THREE.Color(col).lerp(new THREE.Color(0xdfe8ff), 0.45).getHex(), i: 6, d: 2.8 } : { p: o.clone().add(V(-2.5, 1.5, -2.5)), color: col, i: 14, d: 9 }, { p: o.clone().add(V(0, 9, -14)), color: KEY[id], i: id === 'builder' ? 40 : 10, d: 70 }]);
    const f = after(b, imp, 0.45) * 0.8, c2 = new THREE.Color(col).lerp(new THREE.Color(1, 1, 1), 0.7);
    this.fx = { flash: [c2.r * f, c2.g * f, c2.b * f], zoom: 0.05 * after(b, imp, 0.6), exposure };
    this.card(id, (b - (imp + 19.3)) / 0.5);
    if (b >= imp + 26.6 || b < imp + 19) this.el.card.style.opacity = '0';
    // Skyvra has no air round her: the world goes silent but for what she hears inside her own head
    this.vacuum = id === 'explorer' && hit;
  }
  private vacuum = false;

  private tags: HTMLElement[] = [];
  private tagsOn = false;
  /** A name riding on a trail's head (the planet shot): null hides it. */
  private tag(i: number, at: THREE.Vector3 | null, cam: THREE.Camera) {
    let el = this.tags[i];
    if (!el) {
      el = document.createElement('div');
      el.style.cssText = 'position:absolute;left:0;top:0;font:600 clamp(11px,1.5vw,18px) var(--font-ui);letter-spacing:.16em;text-transform:uppercase;white-space:nowrap;pointer-events:none;text-shadow:0 0 8px #000,0 0 2px #000;will-change:transform;opacity:0;transition:opacity .25s';
      this.el.root.appendChild(el); this.tags[i] = el;
    }
    if (!at) { el.style.opacity = '0'; this.tagPos[i] = null; return; }
    const id = ORDER[i], c = new THREE.Color(id === 'scientist' ? this.playerGlow() : TRAIL[id]).lerp(new THREE.Color(1, 1, 1), 0.45);
    // only the name rides the light: the fate is written in the list once it is settled (see fateList)
    const name = t(`crew.${id}.name`);
    if (el.textContent !== name) { el.textContent = name; this.tagW[i] = 0; }
    el.style.color = `#${c.getHexString()}`;
    const p = at.clone().project(cam), w = this.el.root.clientWidth || window.innerWidth, h = this.el.root.clientHeight || window.innerHeight;
    // the light has left the frame (or is behind the camera): its name goes with it. In the frame the name stays whole:
    // it rode half off the right edge as a trail neared it (glitch sweep, Lyrra's name 19 px past a 1280 px screen)
    if (p.z > 1 || Math.abs(p.x) > 1 || Math.abs(p.y) > 1) { el.style.opacity = '0'; this.tagPos[i] = null; return; }
    const tw = this.tagW[i] || (this.tagW[i] = el.offsetWidth);
    this.tagPos[i] = [Math.max(8, Math.min(w - tw - 8, (p.x * 0.5 + 0.5) * w + 14)), Math.max(8, Math.min(h - 32, (-p.y * 0.5 + 0.5) * h - 22))];
    el.style.opacity = '1';
  }
  private tagPos: ([number, number] | null)[] = [];
  private tagW: number[] = [];
  /** Push overlapping names apart (top to bottom), then place them. */
  private layoutTags() {
    const live = this.tagPos.map((p, i) => (p ? { i, x: p[0], y: p[1] } : null)).filter(Boolean) as { i: number; x: number; y: number }[];
    live.sort((a, b) => a.y - b.y);
    for (let a = 0; a < live.length; a++) for (let b = 0; b < a; b++) {
      const A = live[a], B = live[b];
      if (Math.abs(A.x - B.x) < 120 && A.y - B.y < 24) A.y = B.y + 24;
    }
    for (const L of live) this.tags[L.i].style.transform = `translate(${L.x.toFixed(1)}px, ${L.y.toFixed(1)}px)`;
  }
  private fateEl: HTMLElement | null = null;
  /** The list of fates, bottom left, a line written as each one is settled. */
  private fateList(shown: boolean[]) {
    if (!this.fateEl) {
      const el = document.createElement('div');
      el.style.cssText = 'position:absolute;left:4%;bottom:27%;font:600 clamp(11px,1.35vw,16px) var(--font-ui);letter-spacing:.14em;text-transform:uppercase;line-height:1.7;pointer-events:none;text-shadow:0 0 8px #000,0 0 2px #000;transition:opacity .4s';
      this.el.root.appendChild(el); this.fateEl = el;
      ORDER.forEach((id) => { const d = document.createElement('div'); d.style.cssText = 'opacity:0;transition:opacity .6s'; el.appendChild(d); });
    }
    const el = this.fateEl;
    el.style.opacity = shown.some(Boolean) ? '1' : '0';
    ORDER.forEach((id, i) => {
      const d = el.children[i] as HTMLElement, c = new THREE.Color(id === 'scientist' ? this.playerGlow() : TRAIL[id]).lerp(new THREE.Color(1, 1, 1), 0.45);
      const txt = `${t(`crew.${id}.name`)} · ${t(`film.fate.${id}`)}`;
      if (d.textContent !== txt) d.textContent = txt;
      d.style.color = `#${c.getHexString()}`;
      d.style.opacity = shown[i] ? '1' : '0';
    });
  }

  private card(id: CrewId | null, show: number) {
    const e = this.el;
    if (!id) { e.card.style.opacity = '0'; return; }
    if (e.card.dataset.id !== id) {
      e.card.dataset.id = id;
      e.name.textContent = t(`crew.${id}.name`);
      e.role.textContent = t(`crew.${id}.role`);
      e.loc.textContent = t(`film.loc.${id}`);
      const c = new THREE.Color(id === 'scientist' ? this.playerGlow() : TRAIL[id]);
      e.bar.style.background = `#${c.getHexString()}`;
      e.name.style.color = `#${c.clone().lerp(new THREE.Color(1, 1, 1), 0.55).getHexString()}`;
    }
    // slams in from the left, overshoots a touch, settles
    const k = clamp(show, 0, 1), o = 1 - Math.pow(1 - k, 3);
    e.card.style.opacity = String(Math.min(1, k * 3));
    e.card.style.transform = `translateX(${(1 - o) * -60}px) skewX(${(1 - o) * -14}deg)`;
  }

  private script() {
    const P = (from: number, to: number, where: FilmShot['where'], at: FilmShot['at'], enter?: () => void) => this.shots.push({ from, to, where, at, enter });
    const set = this.set, ship = set.ship, tmp = this.tmp;
    const down = V(0, 0, -1);
    this.cues.push(
      // "Hold on to something!" is said in the pull, as the deck tips (cinematic.ts); not twice
      // over the hands (H2): she calls it as the fingers touch; it runs on over the black (an L cut)
      { b: 26.8, fn: () => this.ui.subtitle('op.21', 'crew.explorer.name') },
      // said over the six fates, which hold long enough to be read
      { b: 57.5, fn: () => this.ui.subtitle('mz.science', 'mz.name') },
      { b: 32.7, fn: () => this.ui.subtitle(null) },
      ...ORDER.slice(0, 5).map((id, i) => ({ b: beat.impacts[i] + 20.4, fn: () => { this.ui.subtitle(`film.${id}`, `crew.${id}.name`); this.cast[id].say(voice.duration(`film.${id}`) ?? 1.4); } })),
      ...ORDER.slice(0, 5).map((_, i) => ({ b: beat.impacts[i] + 26.9, fn: () => this.ui.subtitle(null) })),
      // early enough to be said whole before the title leaves (it was cut off after one word at 129.2)
      { b: Math.min(S.hit + 3, S.end - ((voice.duration('film.scientist') ?? 2.5) + 0.8) / BEAT), fn: () => this.ui.subtitle('film.scientist', 'crew.scientist.name') },
    );

    // ---- Act I: The Horizon ----
    const breakShip = () => {
      const b = ship.broken;
      b.spine.visible = false; b.front.visible = true; b.rear.visible = true;
      ship.group.children.forEach((c) => { if (c.userData.hatchPart) c.visible = false; });
      ship.group.children.forEach((c) => { if (!c.userData.film) c.userData.film = { p: c.position.clone(), q: c.quaternion.clone() }; });
    };
    P(0, 8, 'deep', (k, b) => {
      const e = easeInOut(k);
      ship.group.position.set(lerp(-1.8, 2, k), 0.5, 0);
      ship.group.rotation.set(0.1, 1.15, lerp(-0.08, 0.05, k));
      set.ship.ring.rotation.z = b * 0.05;
      (ship.plume.material as THREE.ShaderMaterial).uniforms.uPower.value = 0;
      this.hole(4, -3.5, -44);
      this.sun(V(0.4, -0.3, -1), 0xff9a50, 1.2);
      this.lens(V(0, 1.4, 120 - e * 8), V(0, 0.4, 0), 13, 110, 0);
      this.fx = { exposure: 0.42 };
    }, () => { this.mend(); });

    P(8, 16, 'deep', (k, b) => {
      const tt = (b - 8) * BEAT, e = easeInOut(k);
      ship.group.position.set(0, 0, 0);
      ship.group.rotation.set(0, 0, 0.1 + k * 0.25);
      ship.group.scale.set(1 - k * 0.1, 1 - k * 0.1, 1 + k * k * 0.5);
      // front and rear part ways, the ring lets go
      const gap = smoothstep(0.1, 1, k) * 5;
      ship.broken.front.position.z = gap; ship.broken.rear.position.z = -gap * 0.4;
      ship.broken.front.rotation.y = gap * 0.04;
      ship.group.children.forEach((c) => {
        const u = c.userData.film as { p: THREE.Vector3 } | undefined;
        if (!u || c === ship.broken.front || c === ship.broken.rear || c === ship.ring) return;
        c.position.z = u.p.z + (u.p.z > 0 ? gap : -gap * 0.4);
      });
      ship.ring.position.set(k * k * 2.4, k * k * -1.6, 1.2 + gap); ship.ring.rotation.set(k * 0.7, k * 0.3, tt * 0.8);
      this.debris.update(tt, tmp.set(0.05, -0.04, -1).normalize(), 6, 2.4);
      const a = lerp(2.5, 1.7, e);
      const cam = V(Math.sin(a) * 15, 3.4 - k * 1.2, Math.cos(a) * 15 + 2);
      this.hole(-3, -2, -30, 0.1);
      // a whiter sun than the old 0xffa060: under it the white hull read as brown wood (owner)
      this.sun(V(0.1, 0.2, -1), 0xffe2c4, 3.6);
      this.lens(cam.add(shakeAt(b, 0.03 + k * 0.05, tmp)), V(0, 0, 1.5), 30, 15, 0.002, Math.sin(b * 0.5) * 0.02);
      this.fx = { exposure: 0.8 };
    }, breakShip);

    // Thrown, not lifted: each one goes at their own moment, and the rotation builds as they go. They go from where the
    // run to the pods left them in the passage (cinematic.ts runEnd), aft and out through where it tore open: the
    // lounge is behind them (before, this shot put the six back on the lounge floor at their first marks, gravity on)
    const PA = PASSAGE;
    const mark = (id: CrewId, i: number) => this.cine.runEnd?.[id] ?? { p: V(PA.tearX - 1.2 - i * 0.75, -1.9 + (i % 3) * 0.25, PA.doorZ + (i % 2 ? 0.45 : -0.45)), q: new THREE.Quaternion().setFromEuler(new THREE.Euler(1.1, Math.PI / 2, 0, 'YXZ')) };
    /** The passage as the break leaves it: open to the lounge, dark but for the hole's light, torn open aft. */
    const passage = (torn: number, t: number) => {
      const pas = set.interior.passage;
      pas.show(true); pas.door(1); pas.lamps(0.26, 0.35 * (1 - torn), false); pas.tear(torn, t); pas.drift(t); // (the battery strips stay on, as the run's last shot left them)
      this.cine.damage = Math.max(this.cine.damage, 3); this.cine.airOut = true; this.cine.gravOff = true;
    };
    const RAIL = V(PA.tearX - 1.6, PA.railY, PA.doorZ - (PA.half - PA.railOff)), DRX_AT = V(RAIL.x - 0.25, RAIL.y - 0.2, RAIL.z + 0.45), DRX_Q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-1.15, -Math.PI / 2, 0.12, 'YXZ'));
    const lift = (id: CrewId, i: number, k: number, b: number) => {
      const t = b * BEAT, go = smoothstep(0.04 * i, 0.5 + 0.05 * i, k), g2 = go * go;
      const m = mark(id, i), side = i % 2 ? 1 : -1;
      // aft with the air, then out of the open side (towards the hole, the window's side of the ship) and up
      const p = V(m.p.x + g2 * (4.2 + (i % 3) * 0.6) + nz(t * 2.1, i) * 0.2 * go, m.p.y + go * (0.2 + (i % 3) * 0.3) + g2 * 1.1 + nz(t * 1.7, i + 3) * 0.15 * go, m.p.z - g2 * (1.6 + (i % 2) * 0.9) + nz(t * 1.9, i + 5) * 0.12 * go);
      const spin = new THREE.Quaternion().setFromEuler(new THREE.Euler(g2 * (1.6 + (i % 3) * 0.7) + nz(t * 2, i) * 0.3 * go, side * g2 * 1.8, side * g2 * (1 + (i % 2)) + nz(t * 2.4, i + 7) * 0.25 * go));
      const q = m.q.clone().multiply(spin);
      const c = this.act(id, p, q, 'float', mixLimbs(FALL[id] ?? FALL.spread, flail({ ...FALL.spread, openHands: true }, t, i * 3.1, 0.75), smoothstep(0, 0.3, go)), { fear: 0.6 + 0.3 * go, open: 0.25 + 0.35 * go });
      c.look2(nz(t * 2.4, i + 2) * 0.9, nz(t * 1.8, i + 4) * 0.35);
      return c;
    };
    P(16, 20, 'interior', (k, b) => {
      const i = set.interior;
      this.crack.visible = false; this.shards.mesh.visible = false;
      passage(lerp(0.8, 1, smoothstep(0, 0.8, k)), b * BEAT);
      ORDER.forEach((id, n) => lift(id, n, k, b));
      // Draxum is not thrown clear with the rest: he is dragged aft along the rail to its last metre, where the next shot finds him
      { const m = mark('strong', 0), g = smoothstep(0.05, 0.9, k), c = this.cast.strong; c.root.position.copy(m.p).lerp(DRX_AT, g); c.root.quaternion.copy(m.q).slerp(DRX_Q, g); }
      i.alarmLight.intensity = 0; i.mainLight.intensity = 0.6; i.consoleLight.intensity = 1.5;
      this.hole(-2, 6, -20, 0.1);
      // from the hatch's end of the passage, down it: the six torn off their holds and out through the open side
      this.lens(V(6.6 + k * 0.5, -0.3, PA.doorZ + 0.7).add(shakeAt(b, 0.012 + k * 0.03, tmp)), V(15, -1.15, PA.doorZ - 0.85), 58, 4.5, 0.003, -0.05 + k * 0.09);
      this.setRig([{ p: V(PA.tearX + 2.2, 0.8, PA.doorZ - PA.half - 1.2), color: 0xffc890, i: 14, d: 18 }, { p: V(9, -0.4, PA.doorZ + 0.9), color: 0xd8c8c0, i: 1.5, d: 8 }]); // the hole's light from outside the far wall, where the run's own glow is
      const fl = after(k, 0.45, 0.1) * 0.3;
      this.fx = { flash: [fl, fl, fl * 1.2], exposure: 0.8 };
      this.cine.logFilm('H0a', ORDER.map((id) => this.cast[id]));
    }, () => set.show('interior'));

    P(20, 24, 'interior', (k, b) => {
      const i = set.interior;
      i.alarmLight.intensity = 0; i.mainLight.intensity = 0.6;
      passage(1, b * BEAT);
      // Draxum: one hand still on the passage's rail, and the whole body streaming aft from it
      const t = b * BEAT, rail = RAIL;
      const m = mark('strong', 0), p0 = DRX_AT, e = smoothstep(0, 0.25, k);
      // (the shot before threw him aft with the others: here he has caught the last of the rail)
      const p = p0.clone().add(V(nz(t * 2.6, 1) * 0.18, nz(t * 2.2, 2) * 0.12, nz(t * 1.9, 3) * 0.12)); void m; void e;
      const body = flail({ ...FALL.strong, armR: [-0.3, 0.1, 1], foreR: [-0.2, 0.1, 1], openHands: true, hair: [0, 0.4, 1] }, t, 4, 0.5);
      const c = this.act('strong', p, new THREE.Quaternion().setFromEuler(new THREE.Euler(-1.15 + nz(t * 2.1, 5) * 0.25, -Math.PI / 2 + nz(t * 1.7, 6) * 0.25, 0.12 + nz(t * 2.4, 7) * 0.2, 'YXZ')), 'float', { ...body, armL: [0.55, 0.85, -0.2], foreL: [0.45, 0.9, -0.1] }, { frown: 0.8, open: 0.45, squint: 0.2 });
      c.setHold({ L: { at: rail, fingers: V(0.3, 1, 0).normalize(), palm: V(0, 0, -1), radius: 0.018, grasp: true } }); c.setGrip('L', { shape: 'grip', radius: 0.02 });
      c.look2(nz(t * 2, 8) * 0.55, nz(t * 1.6, 9) * 0.2);
      // two of the others go past him, aft and out
      (['social', 'builder'] as CrewId[]).forEach((id, n) => {
        const u = clamp((k - 0.12 - n * 0.36) / 0.5, 0, 1);
        if (u <= 0 || u >= 1) { this.cast[id].root.visible = false; return; }
        this.act(id, V(lerp(7.5, 17.5, u), -1.5 + u * 1.3 + n * 0.3, PA.doorZ + 0.35 - n * 0.3 - u * u * 1.4), new THREE.Quaternion().setFromEuler(new THREE.Euler(u * 5 + n, u * 3.4, u * 2.6)), 'float', flail({ ...FALL.spread, openHands: true }, t, n * 7, 0.9), { fear: 0.9, open: 0.6 });
      });
      const h = c.head.getWorldPosition(tmp);
      this.lens(V(h.x + 1.5 - k * 0.3, h.y + 0.1, PA.doorZ + 0.8).add(shakeAt(b, 0.012, this.tmp2)), V(h.x, h.y - 0.1, h.z), 40, 2.0, 0.012, 0.06);
      this.setRig([{ p: V(h.x + 1.6, h.y + 0.8, h.z - 1.4), color: 0xffc890, i: 10 }, { p: V(h.x - 1.2, h.y + 0.2, h.z + 1.0), color: 0xd8c8c0, i: 2 }]);
      this.hole(-2, 6, -18, 0.1);
      this.cine.logFilm('H0b', (['strong', 'social', 'builder'] as CrewId[]).map((id) => this.cast[id]));
    }, () => { set.show('interior'); });

    // Six in a ring above the hole, hand reaching for hand. The ring is breaking.
    P(24, 27, 'deep', (k, b) => {
      const e = easeInOut(k), R = lerp(1.0, 1.9, e * e);
      ship.group.visible = false; this.cast.strong.setHold(null); this.cast.strong.setGrip('L', null);
      const spin = b * 0.03;
      ORDER.forEach((id, i) => {
        const a = (i / 6) * Math.PI * 2 + spin;
        const radial = V(Math.cos(a), 0, Math.sin(a));
        const up = radial.clone().negate(), fwd = V(0, -1, 0), left = up.clone().cross(fwd);
        const m = new THREE.Matrix4().makeBasis(left, up, fwd);
        const h = 1.75, t = b * BEAT;
        // the grip is going: arms still reach, bodies pitch and roll against each other, legs kick for nothing
        const roll = new THREE.Quaternion().setFromEuler(new THREE.Euler(nz(t * 1.5, i) * 0.45 * (0.4 + e), nz(t * 1.2, i + 2) * 0.4 * (0.4 + e), nz(t * 1.7, i + 4) * 0.5 * (0.4 + e)));
        const c = this.act(id, radial.clone().multiplyScalar(R + h + nz(t * 1.4, i + 6) * 0.14), new THREE.Quaternion().setFromRotationMatrix(m).multiply(roll), 'float', {
          ...flail({ armL: [1, 0.32, 0.02], armR: [-1, 0.32, 0.02], legL: [0.22, -1, 0.05], shinL: [0.15, -1, 0.3], legR: [-0.2, -1, 0], shinR: [-0.15, -1, 0.25], openHands: true, hair: [0, 0.2, 1] }, t, i * 2.7, 0.22 + 0.3 * e),
        }, { fear: 0.5, frown: 0.5 });
        c.look2(nz(t * 1.6, i + 8) * 0.7, nz(t * 1.3, i + 9) * 0.25);
      });
      this.hole(1.2, -26, -1.2);
      this.fx = { exposure: 0.7 };
      this.sun(V(0.2, -1, 0.1), 0xffb070, 3.5);
      this.setRig([{ p: V(0, 4, 0), color: 0xc8d8ff, i: 70, d: 16 }]);
      this.lens(V(0.3, 8.5 + e * 3.5, 0.4), V(0, 0, 0), 44, 10, 0, 0.3 + b * 0.008, down);
    }, () => set.show('deep'));

    // H2 two hands: they reach, the fingertips touch, hold for a breath, and slide apart. One action, no flourish
    P(27, 31, 'deep', (k, b) => {
      ship.group.visible = false;
      const gap = lerp(0.14, 0.074, smoothstep(0, 0.32, k)) + 0.26 * smoothstep(0.55, 1, k) * smoothstep(0.55, 1, k); // fingertips meet near 0.074
      const fit = (c: Character, side: 'L' | 'R', want: number, id: CrewId, o: THREE.Vector3, tilt: number) => {
        // the arm's length differs per body: steer the body so the wrist lands on its mark
        const w = this.handOf(c, side);
        if (c.root.visible && this.seen.has(id)) o.set(o.x + want - w.x, o.y - w.y, o.z - w.z);
        const t = b * BEAT, loose = flail({ ...FALL.spread, openHands: true }, t, side === 'L' ? 3 : 9, 0.3);
        return this.act(id, o, new THREE.Quaternion().setFromEuler(new THREE.Euler(nz(t * 1.1, 2) * 0.1, nz(t * 0.9, 4) * 0.1, tilt + nz(t, side === 'L' ? 6 : 8) * 0.08)), 'float', side === 'L'
          ? { ...loose, armL: [1, 0.05 + nz(t * 2, 1) * 0.06, nz(t * 1.6, 3) * 0.05], foreL: [1, 0.02 + nz(t * 2.4, 2) * 0.08, nz(t * 1.9, 5) * 0.06] } : { ...loose, armR: [-1, 0.05 + nz(t * 2, 7) * 0.06, nz(t * 1.6, 9) * 0.05], foreR: [-1, 0.02 + nz(t * 2.4, 8) * 0.08, nz(t * 1.9, 11) * 0.06] }, FACE[id]);
      };
      fit(this.cast.explorer, 'L', -gap, 'explorer', this.markL, -0.03);
      fit(this.cast.scientist, 'R', gap, 'scientist', this.markR, 0.03);
      this.hole(0.5, 0.3, -30);
      this.sun(V(0, 0.2, -1), 0xffa060, 3);
      this.setRig([{ p: V(0.1, 0.5, 0.9), color: 0xbfd6ff, i: 3, d: 4 }, { p: V(-0.6, -0.3, -0.6), color: 0xff9a50, i: 2.5, d: 4 }]);
      const dist = lerp(0.9, 0.8, k);
      this.lens(V(lerp(-0.06, 0.06, k), 0.05, dist), V(0, 0, 0), 26, dist, 0.012, -0.06);
      this.fx = { exposure: 0.5 };
    }, () => set.show('deep'));

    P(31, 32, 'deep', () => { ship.group.visible = false; this.hole(0, 0, -6000); this.lens(V(0, 0, 0), V(0, 0, -1), 40, 0, 0); this.fx = { flash: [-1, -1, -1] }; }, () => set.show('deep'));

    // ---- Act II: The Scatter ----
    const dirs = [V(1, 0.5, 0.2), V(-1, 0.65, 0.1), V(0.35, -1, 0.2), V(-0.75, -0.75, 0.3), V(0.9, -0.3, 0.6), V(-0.1, 0.95, 0.5)].map((d) => d.normalize());
    P(32, 36, 'deep', (k, b) => {
      ship.group.visible = false;
      const tt = (b - 32) * BEAT, e = 1 - Math.pow(1 - k, 3);
      this.lens(V(0, 0, lerp(10, 44, e)).add(shakeAt(b, 0.3 * (1 - k), tmp)), V(0, 0, 0), lerp(70, 46, e), 0, 0);
      this.hole(0, 0, -34, 0.35);
      const cam = set.camera;
      this.trails.forEach((tr, i) => {
        const len = 22 + e * 26, d = dirs[i];
        tr.draw((s, o) => { o.copy(d).multiplyScalar(len * (1 - s * 0.97)); o.x += Math.sin(s * 3 + i) * s * 2; o.y += Math.cos(s * 3 + i) * s * 2; }, cam, 1 + (1 - k) * 0.8, b);
      });
      this.embers.set({ at: V(0, 0, 0), c0: 0xfff2d0, c1: 0xff8040, life: 2, speed: 40, drag: 1.2, grav: 0, size: 0.2, grow: 0.2, stagger: 0, squash: [1, 1, 0.3] }).play(tt);
      const f = after(b, 32, 1.1);
      this.fx = { flash: [f * 1.2, f * 1.15, f * 1.1], zoom: 0.12 * (1 - k), lines: 0.8 * (1 - k), exposure: 0.7 };
    }, () => set.show('deep'));

    const fly = (from: number, to: number, id: CrewId, n: number, o: { cam: (k: number) => THREE.Vector3; aim?: THREE.Vector3; roll?: (k: number) => number; spin?: (b: number) => THREE.Euler; dir: THREE.Vector3; fov?: number; thrash?: number }) => {
      P(from, to, 'deep', (k, b) => {
        ship.group.visible = false;
        const eu = o.spin ? o.spin(b) : new THREE.Euler(-1.1, 0, 0);
        const t = b * BEAT;
        // H3: each one's own reaction to falling, played across the single (k 0 to 1), a beat of shock first
        const [body, face, look] = this.fallReact(id, k, t, n, o.thrash ?? 0.8);
        const c = this.act(id, V(nz(t * 2.6, n) * 0.3, -0.9 + nz(t * 2.2, n + 3) * 0.3, nz(t * 2, n + 6) * 0.25), new THREE.Quaternion().setFromEuler(eu), 'float', body, face);
        if (look === 'hole') { c.setLookTarget(V(30 * o.dir.x, 30 * o.dir.y, -70)); c.look2(0, 0); }
        else { c.setLookTarget(null); c.look2(look[0], look[1]); }
        const col = id === 'scientist' ? this.playerGlow() : TRAIL[id];
        const h = c.chest.getWorldPosition(tmp).clone();
        const cam = this.lens(o.cam(k).add(shakeAt(b, 0.012, this.tmp2)), o.aim ?? h, o.fov ?? 32, 3.2, 0.006, o.roll ? o.roll(k) : 0);
        const dir = o.dir, tr = this.trails[n];
        tr.color = col;
        tr.draw((s, out) => { out.copy(h).addScaledVector(dir, -s * 34); out.x += Math.sin(s * 6 + b * 2) * s * 0.9; out.y += Math.cos(s * 5 + b * 2) * s * 0.9; }, cam, 0.34, b, 0.7);
        this.embers.set({ at: h, c0: col, c1: col, life: 0.8, speed: 3, drag: 0.5, grav: 0, size: 0.03, grow: 0.5, stagger: 0.4, lift: [-dir.x * 18, -dir.y * 18, -dir.z * 18] }).play(0.4 + (b % 2) * BEAT);
        this.setRig([{ p: h.clone().addScaledVector(dir, -1.2).add(V(0.3, 0.6, 0)), color: col, i: 26, d: 7 }, { p: cam.position.clone().add(V(0.6, 1, 0)), color: 0xe8efff, i: 7, d: 8 }]);
        const u = set.dome.uniforms;
        u.uWarpDir.value.copy(dir).negate();
        this.hole(30 * dir.x, 30 * dir.y, -70, 0.5);
        const hit = after(b, from, 0.5);
        this.fx = { zoom: 0.02 + hit * 0.05, flash: [hit * 0.1, hit * 0.1, hit * 0.1], lines: 0.15, exposure: 0.75 };
      }, () => set.show('deep'));
    };
    fly(36, 38, 'strong', 0, { dir: V(0.8, 0.1, -0.6).normalize(), cam: (k) => V(lerp(3.2, 2.2, k), 0.4, 3.4), roll: (k) => 0.3 - k * 0.5, spin: (b) => new THREE.Euler(-1.0 + b * 0.5, b * 1.5, 0.4 + b * 0.35), thrash: 1 });
    fly(38, 40, 'medic', 1, { dir: V(-0.9, 0.2, -0.2).normalize(), cam: (k) => V(-1.3, -1.6 + k * 0.5, 2.8), roll: (k) => -0.25 + k * 0.3, spin: (b) => new THREE.Euler(-0.3 + (b - 38) * 0.32, 0.3 + (b - 38) * 0.22, -0.5 + (b - 38) * 0.5), thrash: 0.3 });
    fly(40, 42, 'explorer', 2, { dir: V(0.2, -0.3, 0.92).normalize(), cam: (k) => V(0.8, 0.6, -3.1 - k * 0.8), spin: (b) => new THREE.Euler(0.8 + nz(b, 1) * 0.5, Math.PI + nz(b * 0.8, 2) * 0.6, 0.15 + (b - 40) * 0.8), thrash: 0.85 });
    fly(42, 44, 'builder', 3, { dir: V(-0.3, 0.2, 0.9).normalize(), cam: (k) => V(0.5, -0.5, lerp(5, 2.1, k)), spin: (b) => new THREE.Euler(-0.5 + (b - 42) * 0.7, 0.2 + nz(b, 3) * 0.4, 0.2 + (b - 42) * 0.9), thrash: 0.55 });
    fly(44, 46, 'social', 4, { dir: V(-0.95, -0.1, 0.25).normalize(), cam: (k) => V(0.3, 0.7, 3.2 - k * 0.7), roll: (k) => 0.35 - k * 0.3, spin: (b) => new THREE.Euler(-0.4 + (b - 44) * 0.9, -0.5 + (b - 44) * 1.1, 0.5 + nz(b, 5) * 0.5), thrash: 0.75 });
    fly(46, 48, 'scientist', 5, { dir: V(0, -0.1, 1).normalize(), cam: (k) => V(0.15, 0.3, lerp(1.9, 3.8, k)), spin: (b) => new THREE.Euler(-0.15 + nz(b * 0.9, 7) * 0.4, nz(b * 0.7, 8) * 0.5, 0.08 + (b - 46) * 0.7), thrash: 0.85 });

    P(48, 52, 'deep', (k, b) => {
      ship.group.visible = false;
      const z = -(b - 48) * 26;
      const cam = this.lens(V(Math.sin(b * 0.7) * 0.6, Math.cos(b * 0.55) * 0.5, z), V(0, 0, z - 20), lerp(70, 104, k), 0, 0, b * 0.09);
      this.trails.forEach((tr, i) => {
        tr.color = i === 5 ? this.playerGlow() : TRAIL[ORDER[i]];
        const ph = (i / 6) * 6.283;
        tr.draw((s, o) => { const zz = z - 34 + s * 70, a = ph + zz * 0.09, r = 3.2 + Math.sin(zz * 0.05 + i) * 1.4; o.set(Math.cos(a) * r, Math.sin(a) * r, zz); }, cam, 0.3, b, 0.9);
      });
      const u = set.dome.uniforms;
      u.uWarpDir.value.set(0, 0, -1);
      this.hole(0, 0, -2600, 1.3, smoothstep(0, 1, k));
      set.dome.uniforms.uBH.value = 0;
      this.fx = { zoom: 0.04 + k * 0.08, lines: 0.3 + k * 0.5, exposure: 0.8 };
    }, () => set.show('deep'));

    const face = (from: number, to: number, id: CrewId) => P(from, to, 'deep', (k, b) => {
      ship.group.visible = false;
      const c = this.act(id, V(0, -1.62, 0), new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.02, 0.28 * (id === 'medic' ? -1 : 1), 0.02)), 'float', { ...FALL[id], hair: [0.3, 1, 0] }, FACE[id]);
      const h = c.head.getWorldPosition(tmp).clone();
      const push = 1 - k * 0.1;
      this.lens(h.clone().add(V(0.1, 0.07, 0.95 * push)), h.clone().add(V(0, 0.06, 0)), 30, 0.95, 0);
      const col = id === 'scientist' ? this.playerGlow() : TRAIL[id];
      const u = set.dome.uniforms; u.uBH.value = 0; u.uOther.value = 1; u.uWarp.value = 0.4;
      this.setRig([{ p: h.clone().add(V(0.7, 0.5, 0.9)), color: 0xffffff, i: 3, d: 5 }, { p: h.clone().add(V(-0.7, 0.2, -0.6)), color: col, i: 9, d: 5 }]);
      const ink = 1 - smoothstep(0.3, 0.5, k);
      this.fx = { ink, dark: new THREE.Color(col).multiplyScalar(0.12), light: new THREE.Color(col).lerp(new THREE.Color(1, 1, 1), 0.8), lines: 0.4 * ink, exposure: 0.8 };
    }, () => set.show('deep'));
    const fh = beat.faceHits;
    ORDER.forEach((id, i) => face(fh[i], fh[i + 1] ?? S.planet, id));

    // Six fates. Thrown clear of the breaking ship above the edge, each on their own line. Seen from here nobody is
    // ever seen to cross: four lights fall to the black and redden and fade at its edge (real: an outside observer
    // never sees anything go in). Lyrra's is whirled round just outside the edge and flung away; Bolzar's is caught
    // going round and round. MegaZroN says what is theory.
    P(56, S.landing - 2, 'deep', (k, b) => {
      const C = this.tmp.set(0, 30000, 0).clone(), hc = C.clone().add(V(0, -1.5, -14));
      this.hole(0, -1.5, -14, 0.25, 0);
      const cam = this.lens(C.clone().add(V(Math.sin(k * 0.6) * 0.3, 0.2, 0)), hc.clone().add(V(0, 0.6, 0)), 52, 0, 0);
      const origin = C.clone().add(V(-0.4, 2.0, -7));
      const rim = (a: number, r: number, z = 0) => hc.clone().add(V(Math.cos(a) * r, Math.sin(a) * r * 0.9, z));
      const FALL_TO: Record<string, THREE.Vector3> = { scientist: rim(-1.2, 1.9), explorer: rim(2.5, 1.9), strong: rim(0.4, 1.9), social: rim(3.6, 1.9) };
      const settled: boolean[] = [];
      this.trails.forEach((tr, i) => {
        const id = ORDER[i];
        tr.color = i === 5 ? this.playerGlow() : TRAIL[id];
        // set off one after another so the six lights (and their names) are apart from the first moment
        const head = smoothstep(0.03 + i * 0.07, 0.62 + i * 0.06, k);
        settled[i] = FALL_TO[id] ? head > 0.86 : head > 0.8;
        let at: (t: number, o: THREE.Vector3) => THREE.Vector3;
        if (FALL_TO[id]) {
          const end = FALL_TO[id], mid = origin.clone().lerp(end, 0.5).add(V(Math.sin(i * 2.4) * 1.6, 1.2 + Math.cos(i * 1.7) * 0.6, 0.5));
          at = (t, o) => { const a = 1 - t; return o.set(a * a * origin.x + 2 * a * t * mid.x + t * t * end.x, a * a * origin.y + 2 * a * t * mid.y + t * t * end.y, a * a * origin.z + 2 * a * t * mid.z + t * t * end.z); };
        } else if (id === 'medic') {
          // whirled round just outside the edge, then flung clear
          at = (t, o) => { const th = 1.9 + t * 4.6, r = t < 0.75 ? lerp(5.5, 2.5, smoothstep(0, 0.45, t)) : lerp(2.5, 12, smoothstep(0.75, 1, t)); return o.copy(rim(th, r, 0.4)).lerp(origin, 1 - smoothstep(0, 0.22, t)); };
        } else {
          // caught going round: an orbit that does not close
          at = (t, o) => { const th = -1.4 - t * 5.2, r = lerp(6.5, 3.6, smoothstep(0, 0.5, t)); return o.copy(rim(th, r, -0.6)).lerp(origin, 1 - smoothstep(0, 0.22, t)); };
        }
        // the fallers redden and fade at the edge: from out here nothing is ever seen to go in
        const fade = FALL_TO[id] ? 1 - smoothstep(0.82, 1, head) : 1;
        tr.draw((s, o) => at(Math.max(0, head - s * 0.3), o), cam, (0.03 + head * 0.03) * fade, b, head > 0 && fade > 0.02 ? 1.7 * fade : 0);
        this.tag(i, head > 0.06 && fade > 0.4 ? at(head, new THREE.Vector3()) : null, cam);
      });
      this.layoutTags();
      this.fateList(settled);
      this.tagsOn = true;
      const br = after(b, 56.2, 0.9) * 0.25;
      this.fx = { flash: [br, br, br * 0.9], exposure: 1.1 };
    }, () => set.show('deep'));

    { const f = this.shots[this.shots.length - 1]; if (f && f.from === 56) f.holdVoice = true; }
    // ---- Act III: The Landing ----
    // Each of the other five comes down on a world of its own: its own sky, its own ground. The light comes in, the
    // hit lands on the downbeat, then them, a name and a world, and one line said to its end before the next one falls.
    ORDER.slice(0, 5).forEach((id, i) => {
      const imp = beat.impacts[i];
      // MegaZroN's line has been said whole by now (the fates shot holds for it): its subtitle goes with the cut
      this.shots.push({ from: imp - 5, to: imp + 27, where: 'deep', at: (k, b) => this.arrive(id, i, b, imp), enter: () => { set.show('deep'); if (i === 0) this.ui.subtitle(null); }, holdVoice: true });
    });

    // ---- Act IV: The player comes down ----
    P(S.rise - 10, S.rise - 4, 'world', (k, b) => this.lookUp(k, b), () => this.setLand('scientist'));
    P(S.rise - 4, S.rise, 'world', (k, b) => this.falling(k, b, 0));
    P(S.rise, S.rise + 4, 'world', (k, b) => this.falling(k, b, 1));
    P(S.rise + 4, S.rise + 6, 'world', (k, b) => this.falling(k, b, 2));
    P(S.rise + 6, S.rise + 7, 'world', (k, b) => this.falling(k, b, 3));
    P(S.rise + 7, S.hit, 'world', (k, b) => this.falling(k, b, 4));
    P(S.hit, S.end + 1, 'world', (k, b) => this.titleShot(k, b));
  }

  private handOf(c: Character, side: 'L' | 'R') { return (side === 'L' ? c.handL : c.handR).getWorldPosition(new THREE.Vector3()); }
  private land(id: CrewId) { return this.lands.find((l) => l.id === id)!; }

  private setLand(id: CrewId) {
    const w = this.world();
    if (!w) return;
    const l = this.land(id), T = w.terrain;
    this.hours = l.hours; this.boost = l.boost; this.fog = id === 'social' || id === 'scientist' ? 0.3 : 0.75;
    w.grass.setClearings([[l.at.x, l.at.z, 11], [l.hit.x, l.hit.z, 9]]);
    const size = id === 'medic' ? 1 : 15;
    const pos = this.scorch.geometry.getAttribute('position') as THREE.BufferAttribute;
    const base = this.scorchXZ ??= Float32Array.from({ length: pos.count * 2 }, (_, i) => (i % 2 ? pos.getZ(i >> 1) : pos.getX(i >> 1)));
    this.scorch.position.set(l.hit.x, 0, l.hit.z);
    this.scorch.scale.set(size, 1, size);
    for (let i = 0; i < pos.count; i++) pos.setY(i, T.height(l.hit.x + base[i * 2] * size, l.hit.z + base[i * 2 + 1] * size) + 0.12);
    pos.needsUpdate = true;
    (this.scorch.material as THREE.ShaderMaterial).uniforms.uColor.value.set(id === 'scientist' ? this.playerGlow() : TRAIL[id]);
  }
  private scorchXZ: Float32Array | null = null;

  /** The comet comes in on a long lens; the hit lands exactly on the downbeat. */
  private wide(id: CrewId, b: number, imp: number) {
    const l = this.land(id), col = TRAIL[id];
    const k = b < imp ? clamp((b - (imp - 2)) / 2, 0, 1) : 1;
    const head = this.tmp.copy(l.hit).addScaledVector(l.from, 58 * (1 - k)); // on screen for the whole approach
    const sh = shakeAt(b, b >= imp ? 0.7 * after(b, imp, 1.2) : 0.03, this.tmp2);
    const cam = this.lens(this.tmp3.copy(l.wide[0]).add(sh).clone(), l.wide[1], 38, 0, 0);
    if (b < imp) {
      const tr = this.worldTrails[0]; tr.color = col;
      const h = head.clone();
      tr.draw((s, o) => o.copy(h).addScaledVector(l.from, s * 150), cam, 2.6, b, 2.2);
    } else this.worldTrails[0].mesh.visible = false;
    this.impact(l, id, (b - imp) * BEAT, col);
    const f = after(b, imp, 0.45) * 0.8;
    const c = new THREE.Color(col).lerp(new THREE.Color(1, 1, 1), 0.7);
    this.fx = { flash: [c.r * f, c.g * f, c.b * f], zoom: 0.06 * after(b, imp, 0.6) };
  }

  /** Everything that happens at the point of impact, from `tt` seconds after it. */
  private impact(l: Landing, id: CrewId, tt: number, col: number) {
    const on = tt >= 0;
    const at = l.hit;
    this.scorch.visible = on && id !== 'medic';
    if (id === 'medic') {
      this.spray.set({ at, c0: 0xe0f4ff, c1: 0x8fb0c8, life: 1.8, speed: 26, drag: 0.9, grav: 7, size: 0.5, grow: 2, stagger: 0.1, squash: [0.4, 1.6, 0.4], alpha: 0.85 }).play(on ? tt : -1);
      this.smoke.set({ at, c0: 0xd0e4f0, c1: 0x708090, life: 1.6, speed: 12, drag: 1.1, grav: 0, size: 2, grow: 3, stagger: 0.1, squash: [1.2, 0.3, 1.2], lift: [0, 1, 0], alpha: 0.28 }).play(on ? tt : -1);
    } else {
      this.dust.set({ at, c0: 0x4b3a2c, c1: 0x2a2520, life: 2.6, speed: 24, drag: 1.3, grav: 1.6, size: 1.1, grow: 2.6, stagger: 0.05, squash: [1, 1.2, 1], alpha: 0.9 }).play(on ? tt : -1);
      this.smoke.set({ at, c0: 0x2e2a28, c1: 0x121214, life: 6, speed: 3, drag: 1, grav: 0, size: 1.6, grow: 3.2, stagger: 2.4, squash: [1, 0.5, 1], lift: [0.6, 3.4, 0.2], alpha: 0.55 }).play(on ? tt : -1);
    }
    this.fire.set({ at, c0: new THREE.Color(col).lerp(new THREE.Color(1, 1, 1), 0.4), c1: col, life: 1.2, speed: 30, drag: 1.4, grav: 5, size: 0.22, grow: 0.5, stagger: 0.1, squash: [1, 1.3, 1] }).play(on ? tt : -1);
    const glow = on ? Math.exp(-tt * 1.1) : 0;
    this.setRig([{ p: at.clone().add(this.tmp3.set(0, 4, 0)), color: col, i: 260 * glow + 14, d: 70 }]);
    this.focus.copy(at);
  }

  /** The dust settles, the card lands, one beat of character. */
  private closeShot(id: CrewId, k: number, b: number, imp: number) {
    const l = this.land(id), col = TRAIL[id], tt = (b - imp) * BEAT;
    this.impact(l, id, tt, col);
    const q = (x: number, y: number) => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, 0, 'YXZ'));
    const p = l.at.clone(), yaw = l.yaw;
    const cam = l.close[0].clone(), to = l.close[1].clone();
    const drift = easeInOut(k);
    let fov = 34;
    switch (id) {
      case 'strong':
        this.trunk.visible = true;
        // shoulder to the trunk, feet dug in. The tree has not noticed.
        this.act(id, p, q(0.2, yaw), 'float', { armL: [0.42, -0.12, 1], foreL: [0.1, 0.1, 1], armR: [-0.42, -0.05, 1], foreR: [-0.1, 0.16, 1], legL: [0.12, -1, 0.3], shinL: [0.1, -1, -0.15], legR: [-0.14, -1, -0.5], shinR: [-0.1, -1, -0.75], bend: 0.25, openHands: true }, { frown: 0.95, squint: 0.5, open: 0.1 });
        cam.add(V(0.25, 0, 0.2).multiplyScalar(drift));
        break;
      case 'medic': {
        const w = this.world()!, s = lerp(-1.8, 1.0, drift), wx = p.x + l.dir.x * s, wz = p.z + l.dir.z * s;
        this.act(id, V(wx, w.terrain.height(wx, wz), wz), q(0, yaw), 'walk', { armL: [0.55, -0.7, 0.1], armR: [-0.55, -0.7, 0.1] }, { smile: 0.05, squint: 0.15 });
        to.set(wx, w.terrain.height(wx, wz) + 1.4, wz); fov = 20;
        break;
      }
      case 'builder':
        this.plate.visible = true; this.plate.position.copy(p).add(V(0, 0.16, 0)); this.plate.rotation.set(-0.06, yaw, 0.1);
        this.act(id, p.clone().add(V(0, 0.2, 0)), q(0, yaw), 'sit', { armR: [-0.65, 0.4, 0.65], foreR: [-0.1, 1, 0.3] }, { smile: 0.55, frown: 0.3, squint: 0.2 });
        break;
      case 'explorer':
        this.act(id, p, q(0, yaw), 'injured', null, { frown: 0.5, squint: 0.25 });
        break;
      case 'social':
        this.act(id, p, q(0, yaw), 'selfie', null, { smile: 0.85 });
        fov = 30;
        break;
    }
    const pos = cam.add(shakeAt(b, 0.012 * after(b, imp + 1, 1.5), this.tmp2)).clone();
    this.lens(pos, to, fov, pos.distanceTo(to), 0.01);
    const side = this.tmp3.copy(to).sub(pos).cross(V(0, 1, 0)).normalize().clone();
    const back = to.clone().sub(pos).setY(0).normalize();
    this.setRig([
      { p: pos.clone().lerp(to, 0.45).addScaledVector(side, 1.2).add(V(0, 1.1, 0)), color: 0xffe8d0, i: 9, d: 10 },
      { p: to.clone().addScaledVector(back, 1.3).addScaledVector(side, -1).add(V(0, 0.7, 0)), color: col, i: 3.5, d: 7 },
    ]);
    this.card(id, (b - (imp + 1.1)) / 0.5);
    if (b >= imp + 5.6) this.el.card.style.opacity = '0';
  }

  /** From the clearing: one light up there, and it is getting bigger. */
  private lookUp(k: number, b: number) {
    const l = this.land('scientist');
    const cam = this.lens(l.wide[0], l.wide[1], 46, 0, 0, 0);
    const c = this.playerGlow();
    const head = l.at.clone().addScaledVector(l.from, lerp(1500, 520, k * k));
    const tr = this.worldTrails[0]; tr.color = c;
    tr.draw((s, o) => o.copy(head).addScaledVector(l.from, s * 500), cam, 4 + k * 8, b, 2);
    this.focus.copy(l.at);
  }

  /** The player, in pieces of a fall that gets shorter and closer every cut. */
  private falling(k: number, b: number, n: number) {
    const l = this.land('scientist'), col = this.playerGlow();
    const u = (b - (S.hit - 12)) / 12; // 0 at the first cut, 1 at the ground
    const alt = 480 * Math.pow(1 - u, 1.6) + 8;
    const p = l.at.clone().addScaledVector(l.from, alt);
    const c = this.act('scientist', p, new THREE.Quaternion().setFromEuler(new THREE.Euler(1.3, 0.25, Math.sin(b * 0.4) * 0.2)), 'float', { ...FALL.scientist, armL: wob(FALL.scientist.armL!, b, 1, 0.08), armR: wob(FALL.scientist.armR!, b, 3, 0.08), hair: [0, 0, -1] }, { fear: 0.95, open: 0.65 });
    c.root.updateWorldMatrix(true, true);
    const chest = c.chest.getWorldPosition(this.tmp).clone(), hd = c.head.getWorldPosition(this.tmp2).clone();
    const sh = shakeAt(b, 0.03 + u * 0.12, this.tmp3).clone();
    let cam: THREE.PerspectiveCamera;
    if (n === 0) cam = this.lens(chest.clone().add(V(-2.2, 0.8, 3.1)).add(sh), chest, 30, 3.5, 0.004, 0.35);
    else if (n === 1) cam = this.lens(chest.clone().add(V(0.3, 2.8, -0.9)).add(sh), l.at, 54, 3, 0.002, b * 0.03);
    else if (n === 2) cam = this.lens(hd.clone().add(V(0.35, -1.0, 0.5)).add(sh), hd, 32, 1.1, 0.008, -0.2);
    else if (n === 3) cam = this.lens(hd.clone().add(V(0.12, -0.52, 0.28)).add(sh), hd, 26, 0.6, 0.008, 0.25);
    else cam = this.lens(chest.clone().add(V(0, -1.1, 0.2)).add(sh), l.at, 76, 0, 0, 0);
    const tr = this.worldTrails[0]; tr.color = col;
    const dir = l.from;
    tr.draw((s, o) => o.copy(chest).addScaledVector(dir, 0.6 + s * 60), cam, 0.42, b, 0.7);
    this.fire.set({ at: chest, c0: 0xffffff, c1: col, life: 0.7, speed: 3, drag: 0.5, grav: -40, size: 0.05, grow: 0.5, stagger: 0.6 }).play(0.6 + (b % 1) * 0.3);
    this.setRig([{ p: chest.clone().add(V(0, -2, 0.5)), color: col, i: 5, d: 8 }, { p: chest.clone().add(V(1.5, 1.5, 2)), color: 0xfff0e0, i: 4, d: 7 }]);
    this.card('scientist', n === 0 ? (b - (S.hit - 11)) / 0.5 : 0);
    if (n > 0) this.el.card.style.opacity = '0';
    const hit = after(b % 1, 0, 0.5) * (0.05 + u * 0.15) + (n === 4 ? k * k * 1.4 : 0);
    this.fx = { zoom: 0.015 + u * 0.07, lines: u * 0.5, flash: [hit, hit, hit] };
    this.focus.copy(p);
  }

  /** The hit. White, then the title over the clearing at dawn. */
  private titleShot(k: number, b: number) {
    const l = this.land('scientist'), col = this.playerGlow();
    const tt = (b - S.hit) * BEAT;
    this.hours = l.hours;
    const e = easeInOut(clamp((b - S.hit) / 12, 0, 1));
    this.lens(l.close[0].clone().lerp(this.tmp.copy(l.close[0]).add(V(0.9, 0.05, -1.1)), e), l.close[1], 40, 0, 0);
    this.impact(l, 'scientist', tt + 0.3, col);
    // face down at the end of his own furrow. Two doctorates.
    this.act('scientist', l.at.clone().add(V(0, 0.2, 0)), new THREE.Quaternion().setFromEuler(new THREE.Euler(1.5, 2.2, 0, 'YXZ')), 'float', { armL: [1, 0.3, 0.05], foreL: [0.9, 0.5, 0.05], armR: [-1, 0.25, 0.05], foreR: [-0.9, 0.5, 0.05], legL: [0.2, -1, 0], shinL: [0.18, -1, 0.1], legR: [-0.16, -1, 0], shinR: [-0.2, -1, -0.05] }, { blink: 0.92 });
    this.boost = 1.5;
    this.setRig([{ p: l.at.clone().add(V(-2.4, 3, 3)), color: 0xffd8b0, i: 30, d: 14 }, { p: l.at.clone().add(V(2.5, 2, -2)), color: 0xff9a70, i: 14, d: 10 }]);
    const f = after(b, S.hit, 1.6);
    const out = smoothstep(S.end - 1.5, S.end, b);
    this.fx = { flash: [f * 1.4 - out, f * 1.4 - out, f * 1.4 - out] };
    const ti = this.el, on = smoothstep(S.hit + 0.15, S.hit + 0.7, b);
    if (ti.main.textContent === '') { ti.main.textContent = t('title.name'); ti.sub.textContent = t('film.sub'); }
    ti.title.style.opacity = String(on * (1 - smoothstep(S.end - 1.5, S.end - 0.4, b)));
    ti.main.style.letterSpacing = `${0.32 - 0.1 * easeInOut(clamp((b - S.hit) / 10, 0, 1))}em`;
    ti.main.style.transform = `scale(${1 + 0.35 * Math.exp(-Math.max(0, b - S.hit) * 3.2)})`;
    this.card(null, 0);
  }

  /** Advance on the music's clock; without music, on the frame clock. */
  update(dt: number) {
    if (!this.playing) return;
    const now = this.manual ? undefined : this.score?.now();
    const was = this.time;
    this.time = now !== undefined ? Math.max(now - this.lag, this.time) : this.time + dt;
    // a line is never cut by the edit: a shot that carries one holds until it has been said (the picture falls a
    // little behind the music, and catches up while the player's light is still far off)
    const cur = this.cur;
    if (cur?.holdVoice && this.time / BEAT >= cur.to && voice.remaining() > 0.05) { this.lag += this.time - Math.min(was, cur.to * BEAT - 0.001); this.time = Math.min(was, cur.to * BEAT - 0.001); }
    else if (this.lag > 0 && this.time / BEAT >= S.hit - 18 && this.time / BEAT < S.hit - 12.5) { const d = Math.min(this.lag, dt * 0.8); this.lag -= d; this.time += d; }
    const b = this.time / BEAT;
    // never leave on a line still being said
    if (b >= S.end) { if (voice.remaining() > 0) { this.time = (S.end - 0.02) * BEAT; return; } this.finish(); return; }
    const land = !!this.world();
    // the world's programs, linked in the background while the last landings play (before its first draw at the hit).
    // (GPU takes pods9 b1 and pods13 c1: the first draw at beat 240 still builds all 41 programs whether this runs 8 or
    // 150 beats ahead, 1.9 s and 6.2 s: the warm-up's program keys do not match the draw's. Under investigation.)
    if (land && !this.worldWarmed && b >= S.hit - 16 && b < S.hit) { this.worldWarmed = true; this.onWarmWorld?.(); }
    const bb = !land && b >= S.landing - 2 ? S.end - 0.01 : b;
    if (bb !== b) { this.finish(); return; }
    const shot = this.shots.find((s) => b >= s.from && b < s.to) ?? null;
    this.fx = {};
    const entered = !!shot && shot !== this.cur;
    if (shot && shot !== this.cur) {
      const wasWorld = this.inWorld;
      this.clear();
      this.card(null, 0);
      this.cur = shot;
      this.inWorld = shot.where === 'world';
      if (this.inWorld && !wasWorld) {
        const w = this.world()!;
        for (const id of ORDER) w.scene.add(this.cast[id].root);
        w.explorer.root.visible = false;
        this.extras().forEach((o) => (o.visible = false));
        this.view(w.scene, this.wcam, true);
      } else if (!this.inWorld && wasWorld) {
        for (const id of ORDER) this.group.add(this.cast[id].root);
        this.view(this.set.scene, this.set.camera, false);
      }
      if (!this.inWorld) this.set.show(shot.where as 'deep' | 'interior' | 'home');
      this.setRig(null);
      shot.enter?.();
    }
    for (const c of this.cues) if (!c.done && b >= c.b) { c.done = true; c.fn(); }
    this.tagsOn = false; this.sysOn = false; this.stageOn = false; this.set.dome.uniforms.uStar.value = 1; const wasVac = this.vacuum; this.vacuum = false;
    if (shot) shot.at(clamp((b - shot.from) / (shot.to - shot.from), 0, 1), b);
    if (!this.tagsOn) { for (const el of this.tags) el.style.opacity = '0'; if (this.fateEl) this.fateEl.style.opacity = '0'; }
    if (!this.sysOn && this.sys) this.sys.group.visible = false;
    if (!this.sysOn && this.homeSun) { ((this.set.home.material as THREE.ShaderMaterial).uniforms.uSun.value as THREE.Vector3).copy(this.homeSun); this.homeSun = null; }
    if (!this.stageOn && this.stageG) this.stageG.visible = false;
    if (this.vacuum !== wasVac) audio.vacuum(this.vacuum);
    // shots that place a body by where its hand ended up need one solved pose first, or their first frame snaps
    if (shot && entered) {
      for (const id of this.seen) { const c = this.cast[id]; c.root.updateMatrixWorld(); const pose = this.poses[id] ?? 'float'; this.posed[id] = pose; c.animate(pose, 0, 0, this.time, 1.2); }
      shot.at(clamp((b - shot.from) / (shot.to - shot.from), 0, 1), b);
    }
    for (const id of this.seen) {
      const c = this.cast[id];
      c.root.updateMatrixWorld();
      const pose = this.poses[id] ?? 'float';
      // a cut is a cut: the body is already in its pose, it doesn't blend there on camera
      if (this.posed[id] !== pose) { this.posed[id] = pose; c.animate(pose, 0, 0, this.time, 1.2); }
      c.animate(pose, 0, 0, this.time, dt);
    }
    this.set.tick(dt);
    if (shot && this.inWorld) this.set.camera.updateMatrixWorld();
    if (this.video) this.video.sync(this.time); else Renderer.current?.setFilm(this.fx);
  }
}

const DECK: Record<string, [number, number]> = { social: [-1.5, 1.4], strong: [-0.25, 2.0], medic: [1.15, 1.75], explorer: [1.95, 0.75], builder: [-2.5, 0.5], scientist: [0.3, -0.45] };

/**
 * Methryx's ringed giant (the landing's horizon): turbulent belts and zones with a storm, and a ring of many thin
 * bands with a dark gap, lit from the sun's side, with the planet's shadow lying across the ring behind it.
 */
function ringedGiant(g: THREE.Group, at: THREE.Vector3, r: number, sunDir: THREE.Vector3) {
  const W = 512, H = 256, cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const x2 = cv.getContext('2d')!, img = x2.createImageData(W, H), d = img.data;
  const h1 = (n: number) => { const v = Math.sin(n * 127.1) * 43758.5453; return v - Math.floor(v); };
  const vn = (x: number) => { const i = Math.floor(x), f = x - i, u = f * f * (3 - 2 * f); return h1(i) * (1 - u) + h1(i + 1) * u; };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const lat = y / H, lon = x / W * Math.PI * 2;
    // the belts are bent by eddies, more so near the edges of each band
    const warp = (vn(x * 0.03 + y * 0.11) - 0.5) * 7 + Math.sin(lon * 3 + lat * 20) * 2.2;
    const yy = y + warp;
    const band = 0.5 + 0.5 * Math.sin(yy * 0.19) * Math.cos(yy * 0.051 + 1) + 0.18 * Math.sin(yy * 0.83);
    const fine = vn(x * 0.09 + yy * 0.7) * 0.18;
    // a storm, an oval with a pale rim, in the southern belts
    const sx = (x - W * 0.62) / 34, sy = (y - H * 0.64) / 15, so = Math.hypot(sx, sy);
    const storm = so < 1.25 ? (so < 1 ? 0.35 : 0.65) * (1 - Math.max(0, so - 1) * 4) : 0;
    const v = Math.min(1, Math.max(0, band * 0.85 + fine));
    let R = 150 + 95 * v, G = 100 + 75 * v, B = 55 + 55 * v;
    if (storm) { R = R * (1 - storm) + 210 * storm; G = G * (1 - storm) + 120 * storm; B = B * (1 - storm) + 80 * storm; }
    // the poles darker and greyer
    const pole = Math.pow(Math.abs(lat - 0.5) * 2, 3) * 0.45;
    const k = (y * W + x) * 4; d[k] = R * (1 - pole); d[k + 1] = G * (1 - pole * 0.9); d[k + 2] = B * (1 - pole * 0.6); d[k + 3] = 255;
  }
  x2.putImageData(img, 0, 0);
  const tx = new THREE.CanvasTexture(cv); tx.colorSpace = THREE.SRGBColorSpace; tx.anisotropy = 4;
  const ball = new THREE.Mesh(new THREE.SphereGeometry(r, 96, 48), new THREE.MeshStandardMaterial({ map: tx, roughness: 1, emissive: 0x3a2a10, emissiveIntensity: 0.5 }));
  ball.position.copy(at); ball.rotation.z = 0.35; g.add(ball);
  const ri = r * 1.27, ro = r * 2.05;
  const geo = new THREE.RingGeometry(ri, ro, 160, 1);
  const mat = new THREE.ShaderMaterial({
    transparent: true, side: THREE.DoubleSide, depthWrite: false,
    fog: true,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uR: { value: r }, uIn: { value: ri }, uOut: { value: ro }, uSun: { value: sunDir.clone().normalize() } }]),
    // the ring's centre is the planet's: the offset from it, in the world's axes, wherever the stage is moved
    vertexShader: '#include <fog_pars_vertex>\nvarying vec3 vO; varying vec2 vL; void main(){ vL = position.xy; vec4 w = modelMatrix * vec4(position, 1.0); vO = w.xyz - (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz; vec4 mvPosition = viewMatrix * w; gl_Position = projectionMatrix * mvPosition;\n#include <fog_vertex>\n}',
    fragmentShader: `
      #include <fog_pars_fragment>
      uniform vec3 uSun; uniform float uR, uIn, uOut; varying vec3 vO; varying vec2 vL;
      float h(float n){ return fract(sin(n * 91.7) * 43758.5); }
      void main(){
        float t = (length(vL) - uIn) / (uOut - uIn);
        // many thin ringlets of differing density, a wide dark gap two thirds out, a faint inner ring
        float q = t * 140.0, i = floor(q);
        float d = mix(h(i), h(i + 1.0), smoothstep(0.0, 1.0, fract(q)));
        d = 0.35 + 0.65 * d;
        d *= 0.55 + 0.45 * sin(t * 37.0 + 1.3) * sin(t * 11.0);
        d *= 1.0 - 0.95 * smoothstep(0.6, 0.62, t) * (1.0 - smoothstep(0.68, 0.7, t));
        d *= mix(0.25, 1.0, smoothstep(0.0, 0.18, t)) * (1.0 - smoothstep(0.93, 1.0, t));
        // the planet's shadow: is the sun blocked on the way from here?
        vec3 o = vO; float b = dot(o, uSun), c = dot(o, o) - uR * uR;
        float lit = (b < 0.0 && b * b - c > 0.0) ? 0.06 : 1.0;
        vec3 col = mix(vec3(0.62, 0.55, 0.45), vec3(0.88, 0.8, 0.66), h(i * 1.7)) * lit;
        gl_FragColor = vec4(col, clamp(d, 0.0, 1.0) * 0.85);
        #include <fog_fragment>
      }`,
  });
  const ring = new THREE.Mesh(geo, mat);
  ring.position.copy(at); ring.rotation.set(-1.3, 0.3, 0); g.add(ring);
}

/** Aerolis's cloud floor: the deck's own cells (its geometry) lit from the low sun, the seams between them in shade,
 * fine billows on every cell, the far deck going into the gold haze of the sky above it. */
function cloudFloorMat(sun: THREE.Vector3) {
  return new THREE.ShaderMaterial({
    fog: true,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uSun: { value: sun } }]),
    vertexShader: '#include <fog_pars_vertex>\nvarying vec3 vW; varying vec2 vR; varying vec3 vN; varying float vH; void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; vH = position.y; vN = normalize(mat3(modelMatrix) * normal); vR = w.xz - (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xz; vec4 mvPosition = viewMatrix * w; gl_Position = projectionMatrix * mvPosition;\n#include <fog_vertex>\n}',
    fragmentShader: `
      #include <fog_pars_fragment>
      ${NOISE_GLSL}
      uniform vec3 uSun; varying vec3 vW; varying vec2 vR; varying vec3 vN; varying float vH;
      float bil(vec2 p){ float a = 0.0, w = 0.55; for (int i = 0; i < 5; i++) { a += w * (1.0 - abs(vnoise2(p) * 2.0 - 1.0)); p = p * 2.03 + 7.1; w *= 0.5; } return a; }
      void main(){
        float r = length(vR);
        // fine billows on the cells, fading out with distance (they would shimmer)
        vec2 p = vR * 0.35;
        float h = bil(p), hs = bil(p + normalize(uSun.xz + 1e-4) * 0.08), near = 1.0 - smoothstep(25.0, 140.0, r);
        vec3 N = normalize(vN);
        // soft light that wraps round each cell, as light does through cloud; the seams (low) in shade
        float wrap = clamp(dot(N, uSun) * 0.6 + 0.45, 0.0, 1.0);
        float seam = smoothstep(-2.5, 3.0, vH - (-(r * r) / 14000.0));
        float lit = wrap * mix(0.55, 1.0, seam) + (hs - h) * 1.8 * near + (h - 0.6) * 0.25 * near;
        vec3 shade = vec3(0.42, 0.33, 0.24), sunny = vec3(1.0, 0.9, 0.68);
        vec3 col = mix(shade, sunny, clamp(lit, 0.0, 1.0));
        // a little cooler down in the seams, warmer on the sunlit tops
        col = mix(col, col * vec3(0.86, 0.9, 1.05), (1.0 - seam) * 0.5);
        // the far deck into the haze of the sky (aerolisSky's horizon colour)
        vec3 dir = normalize(vW - cameraPosition);
        float sd = max(dot(dir, uSun), 0.0);
        vec3 hz = mix(vec3(0.86, 0.62, 0.32), vec3(1.0, 0.86, 0.58), pow(sd, 3.0)) * (0.55 + 0.6 * pow(sd, 8.0));
        col = mix(col, hz, smoothstep(60.0, 850.0, r) * 0.92);
        gl_FragColor = vec4(col, 1.0);
        #include <fog_fragment>
      }`,
  });
}

/** The piece of the liner Nuvexa rides: a torn section of hull plating, ragged at the edges, scorched, with the
 * ribs of its frame under it (a box read as a table). About 6 by 4 m. */
function hullRaft() {
  const rnd = mulberry32(77), sh = new THREE.Shape(), N = 28;
  for (let i = 0; i < N; i++) {
    const a = (i / N) * Math.PI * 2, r = 1 + (rnd() - 0.5) * 0.28 + (i % 3 === 0 ? -0.12 * rnd() : 0);
    const x = Math.cos(a) * 3 * r, y = Math.sin(a) * 2 * r;
    if (i === 0) sh.moveTo(x, y); else sh.lineTo(x, y);
  }
  const plate = new THREE.ExtrudeGeometry(sh, { depth: 0.12, bevelEnabled: true, bevelSize: 0.03, bevelThickness: 0.02, bevelSegments: 1 });
  plate.rotateX(-Math.PI / 2);
  // the hull's curve: the plate bows along its length
  const p = plate.getAttribute('position');
  const col = new Float32Array(p.count * 3), n = new Simplex(5);
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i);
    p.setY(i, p.getY(i) - (x * x) * 0.018);
    // scorched towards the torn rim, panel seams every 1.5 m
    const rim = Math.min(1, Math.max(0, (Math.hypot(x / 3, z / 2) - 0.7) / 0.3));
    const seam = Math.abs(((x + 30) % 1.5) - 0.75) < 0.03 ? 0.75 : 1;
    const k = (0.78 + 0.12 * n.noise2(x * 0.9, z * 0.9)) * (1 - rim * 0.65) * seam;
    col[i * 3] = k; col[i * 3 + 1] = k * 0.99; col[i * 3 + 2] = k * 1.03;
  }
  plate.setAttribute('color', new THREE.BufferAttribute(col, 3));
  plate.computeVertexNormals();
  const m = new THREE.MeshStandardMaterial({ color: 0xb4b6bb, roughness: 0.78, metalness: 0.45, vertexColors: true }); // scuffed and sooted: a broad dull sheen, no hard sun glint (WIP6)
  const g = new THREE.Group(); g.add(new THREE.Mesh(plate, m));
  const rib = new THREE.MeshStandardMaterial({ color: 0x5a5d64, roughness: 0.6, metalness: 0.7 });
  for (let i = -2; i <= 2; i++) { const b = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.22, 3.4 - Math.abs(i) * 0.4), rib); b.position.set(i * 1.3, -0.14 - i * i * 0.03, 0); g.add(b); }
  return g;
}

/** A heap of cumulus about r across: rounded puffs piled on a flat-ish base, smaller and fewer towards the top. */
function cumulus(r: number, seed: number) {
  const rnd = mulberry32(seed), n = new Simplex(seed), parts: THREE.BufferGeometry[] = [];
  const count = 16 + Math.floor(rnd() * 8);
  for (let i = 0; i < count; i++) {
    const lift = rnd() ** 1.3, spread = r * (1 - lift * 0.65), a = rnd() * Math.PI * 2, q = Math.sqrt(rnd()) * spread * 0.7;
    const pr = r * (0.28 + rnd() * 0.22) * (1 - lift * 0.45);
    const raw = new THREE.IcosahedronGeometry(1, 3); raw.deleteAttribute('normal'); raw.deleteAttribute('uv');
    const geo = mergeVertices(raw), p = geo.getAttribute('position');
    for (let k = 0; k < p.count; k++) {
      const x = p.getX(k), y = p.getY(k), z = p.getZ(k);
      // a lumpy puff with a flatter underside
      const m = 1 + 0.22 * n.noise2(x * 2.1 + i, y * 2.1 - z) + 0.1 * n.noise2(z * 4.3 + i, x * 4.3);
      p.setXYZ(k, Math.cos(a) * q + x * pr * m, lift * r * 1.1 + (y < 0 ? y * 0.45 : y) * pr * m, Math.sin(a) * q + z * pr * m);
    }
    parts.push(geo);
  }
  const g = mergeGeometries(parts); parts.forEach((x) => x.dispose());
  g.computeVertexNormals();
  return g;
}

/** Aerolis's sky: thick, hot air, gold to the horizon round the sun, thinning to the dark of a young universe
 * overhead, where a few small blue galaxies show (no old stars to speak of). Drawn over the far deck, so its edge
 * melts into the haze. */
function aerolisSky(sun: THREE.Vector3) {
  const m = new THREE.Mesh(new THREE.SphereGeometry(900, 48, 24), new THREE.ShaderMaterial({
    side: THREE.BackSide, transparent: true, depthWrite: false, fog: false,
    uniforms: { uSun: { value: sun.clone().normalize() } },
    vertexShader: 'varying vec3 vD; void main(){ vD = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `
      ${NOISE_GLSL}
      uniform vec3 uSun; varying vec3 vD;
      void main(){
        vec3 d = normalize(vD);
        float up = clamp(d.y, -1.0, 1.0), s = max(dot(d, uSun), 0.0);
        // haze: thick at the horizon, thin overhead; brighter towards the sun
        float thick = exp(-max(up, 0.0) * 5.0);
        vec3 hz = mix(vec3(0.86, 0.62, 0.32), vec3(1.0, 0.86, 0.58), pow(s, 3.0));
        vec3 col = hz * (0.55 + 0.6 * pow(s, 8.0)) + vec3(1.0, 0.9, 0.7) * pow(s, 300.0) * 3.0;
        float a = clamp(thick * 1.05 + pow(s, 6.0) * 0.6, 0.0, 1.0);
        // the dark above: a deep violet-brown, not black, the air still in it
        col = mix(vec3(0.06, 0.04, 0.07), col, a);
        a = max(a, 0.55 + 0.45 * thick);
        // a few small blue galaxies, only where the air is thin: few, but each a few degrees across with a bright
        // core, so they read at 540p (WIP6: at a third of a degree they never showed)
        vec3 p = d * 7.0, id = floor(p), f = fract(p) - 0.5;
        float h = hash13(id);
        if (h > 0.8) {
          vec3 q = f - (hash33(id) - 0.5) * 0.4; q -= d * dot(q, d);
          vec3 ax = hash33(id + 3.0) - 0.5; ax -= d * dot(ax, d); ax = normalize(ax);
          float u = dot(q, ax), v = length(q - ax * u), sz = 0.7 + (h - 0.8) * 6.0;
          // young galaxies, still making stars: a deep blue disc, knots of blue star-forming clumps along it, a
          // small blue-white core (owner: bluer; they read white against the violet-brown)
          float disc = exp(-(u * u * 70.0 + v * v * 420.0) / sz), core = exp(-(u * u + v * v) * 2600.0 / sz);
          float knots = smoothstep(0.62, 0.9, vnoise(vec3(u, v, h) * 38.0)) * disc;
          vec3 gc = vec3(0.16, 0.36, 1.1) * disc * 1.1 + vec3(0.35, 0.6, 1.25) * knots * 1.2 + vec3(0.62, 0.78, 1.15) * core * 1.2;
          col += gc * smoothstep(0.75, 0.2, thick);
        }
        gl_FragColor = vec4(col, a);
      }`,
  }));
  m.renderOrder = -1; m.frustumCulled = false; m.name = 'aerolis-sky';
  return m;
}

/** A tower of cloud: bright on the sun's side and on top, grey-gold underneath, the edge thin and torn. */
function cloudTowerMat(sun: THREE.Vector3) {
  return new THREE.ShaderMaterial({
    fog: true, transparent: true, depthWrite: false,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uSun: { value: sun } }]),
    vertexShader: '#include <fog_pars_vertex>\nvarying vec3 vW; varying vec3 vN; varying vec3 vL; void main(){ vL = position; vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; vN = normalize(mat3(modelMatrix) * normal); vec4 mvPosition = viewMatrix * w; gl_Position = projectionMatrix * mvPosition;\n#include <fog_vertex>\n}',
    fragmentShader: `
      #include <fog_pars_fragment>
      ${NOISE_GLSL}
      uniform vec3 uSun; varying vec3 vW; varying vec3 vN; varying vec3 vL;
      void main(){
        vec3 V = normalize(cameraPosition - vW), N = normalize(vN);
        float n = vnoise(vL * 0.18) * 0.55 + vnoise(vL * 0.5) * 0.3 + vnoise(vL * 1.3) * 0.15;
        float wrap = clamp(dot(N, uSun) * 0.5 + 0.5 + (n - 0.5) * 0.6, 0.0, 1.0);
        float up = clamp(N.y * 0.5 + 0.5, 0.0, 1.0);
        vec3 col = mix(vec3(0.6, 0.5, 0.36), vec3(1.0, 0.95, 0.82), wrap * 0.75 + up * 0.25);
        // the silhouette thins out into wisps
        float rim = clamp(dot(N, V), 0.0, 1.0);
        float a = smoothstep(0.05, 0.45, rim + (n - 0.5) * 0.7) * smoothstep(-0.25, 0.2, N.y + (n - 0.5));
        gl_FragColor = vec4(col, a);
        #include <fog_fragment>
      }`,
  });
}
