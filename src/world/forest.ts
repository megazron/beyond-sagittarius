import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { mulberry32, smoothstep } from '../core/noise';
import type { Quality } from '../core/quality';
import { Terrain, HALF, LAKE } from './terrain';
import { applyBark, chainCompile } from './pbr';
import { loadSet, meanColor, capSize } from '../core/assets';
import { foliageAtlas, coniferCrown, broadCrown, CROWN_LODS } from './foliage';
import { modelMaterial, modelMats, type ModelPack, type ModelInfo } from './models';
import { nearFade } from '../core/nearfade';
import { InstancedBatch, BATCH, batchDepth, MAX_GEOMETRIES } from '../core/ibatch';

const LUM = 'vec3(0.2126, 0.7152, 0.0722)';
export const windUniforms = { uTime: { value: 0 }, uWind: { value: 1 } };

function colorize(g: THREE.BufferGeometry, hex: number, jitter = 0): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const j = 1 + (Math.random() - 0.5) * jitter;
    arr[i * 3] = c.r * j; arr[i * 3 + 1] = c.g * j; arr[i * 3 + 2] = c.b * j;
  }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  if (!g.attributes.aBark) g.setAttribute('aBark', new THREE.BufferAttribute(new Float32Array(n), 1));
  return g;
}

/** Marks a geometry as bark and scales its cylinder UVs to ~1.4 m texture tiles. */
function barkify(g: THREE.BufferGeometry, circumference: number, height: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  g.setAttribute('aBark', new THREE.BufferAttribute(new Float32Array(n).fill(1), 1));
  const uv = g.attributes.uv;
  const ru = Math.max(1, Math.round(circumference / 1.4)), rv = height / 1.4;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * ru, uv.getY(i) * rv);
  return g;
}

/** Tapered cylinder bent along a quadratic curve. */
function bentTrunk(h: number, r0: number, r1: number, bend: number, radial = 9, hs = 8): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r1, r0, h, radial, hs, false);
  g.translate(0, h / 2, 0);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i) / h;
    p.setX(i, p.getX(i) + bend * y * y * h);
    p.setZ(i, p.getZ(i) + Math.sin(y * 4) * 0.08 * h * 0.1);
  }
  g.computeVertexNormals();
  return barkify(g, Math.PI * (r0 + r1), h);
}

function place(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, s: [number, number, number] = [1, 1, 1]) {
  const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(...s));
  g.applyMatrix4(m);
  return g;
}

interface Variant { solid: THREE.BufferGeometry; glow: THREE.BufferGeometry | null; radius: number }

/** The planet's three alien species, only found in rare groves. Units: metres, base at origin. */
function buildVariants(): Variant[] {
  const out: Variant[] = [];
  // 1. Parasol: bent trunk with a violet cap and glowing hanging tendrils
  {
    const solid: THREE.BufferGeometry[] = [];
    const glow: THREE.BufferGeometry[] = [];
    solid.push(colorize(bentTrunk(9, 0.42, 0.18, 0.12), 0x4a3b3a, 0.15));
    const capTop = new THREE.SphereGeometry(4.2, 20, 8, 0, Math.PI * 2, 0, Math.PI * 0.42);
    place(capTop, 1.0, 8.2, 0, 0, 0, 0, [1, 0.42, 1]);
    solid.push(colorize(capTop, 0x4a3a52, 0.25));
    const under = new THREE.CylinderGeometry(3.9, 0.6, 0.8, 20, 1, true);
    place(under, 1.0, 8.0, 0);
    solid.push(colorize(under, 0x241d28, 0.1));
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2;
      const r = 2.2 + (i % 3) * 0.6;
      const len = 1.4 + (i % 4) * 0.5;
      const t = new THREE.CylinderGeometry(0.03, 0.05, len, 4);
      place(t, 1.0 + Math.cos(a) * r, 8.0 - len / 2, Math.sin(a) * r);
      solid.push(colorize(t, 0x3a2a4c));
      const b = new THREE.SphereGeometry(0.16, 8, 6);
      place(b, 1.0 + Math.cos(a) * r, 8.0 - len, Math.sin(a) * r);
      glow.push(colorize(b, 0x4fbfd0));
    }
    const rim = new THREE.TorusGeometry(3.85, 0.06, 6, 40);
    place(rim, 1.0, 7.95, 0, Math.PI / 2);
    glow.push(colorize(rim, 0x6a62b0));
    out.push({ solid: mergeGeometries(solid)!, glow: mergeGeometries(glow)!, radius: 0.5 });
  }
  // 2. Lantern spire: tall trunk, spiralling fronds, pink lantern pods
  {
    const solid: THREE.BufferGeometry[] = [];
    const glow: THREE.BufferGeometry[] = [];
    solid.push(colorize(bentTrunk(15, 0.55, 0.08, -0.05, 10, 10), 0x2c3a3c, 0.15));
    for (let i = 0; i < 22; i++) {
      const y = 4 + i * 0.5;
      const a = i * 2.4;
      const len = 3.4 * (1 - i / 26);
      const f = new THREE.SphereGeometry(1, 8, 5);
      place(f, Math.cos(a) * len * 0.5, y, Math.sin(a) * len * 0.5, 0, -a, 0.5, [len * 0.55, 0.12, 0.42]);
      solid.push(colorize(f, i % 2 ? 0x24403a : 0x2c4c44, 0.3));
      if (i % 3 === 0) {
        const p = new THREE.SphereGeometry(0.28, 10, 8);
        place(p, Math.cos(a) * len * 0.95, y - 0.6, Math.sin(a) * len * 0.95, 0, 0, 0, [1, 1.35, 1]);
        glow.push(colorize(p, 0xc06a9c));
      }
    }
    const tip = new THREE.SphereGeometry(0.35, 10, 8);
    place(tip, -0.05 * 15, 15.2, 0);
    glow.push(colorize(tip, 0xd8b4c8));
    out.push({ solid: mergeGeometries(solid)!, glow: mergeGeometries(glow)!, radius: 0.6 });
  }
  // 3. Coral fan: several bent tubes from one root, glowing tips and gill fans
  {
    const solid: THREE.BufferGeometry[] = [];
    const glow: THREE.BufferGeometry[] = [];
    solid.push(colorize(barkify(new THREE.CylinderGeometry(0.5, 0.9, 1.2, 10).translate(0, 0.6, 0), Math.PI * 1.4, 1.2), 0x3b2c2a, 0.1));
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2 + 0.3;
      const h = 4.5 + (i % 3) * 1.6;
      const tb = bentTrunk(h, 0.28, 0.09, 0.22, 7, 6);
      place(tb, 0, 0.8, 0, 0, a, 0);
      solid.push(colorize(tb, 0x5e4040, 0.2));
      const tipX = Math.cos(-a) * 0.22 * h * 1.0, tipZ = Math.sin(-a) * 0.22 * h;
      const g = new THREE.SphereGeometry(0.25, 8, 6);
      place(g, tipX, 0.8 + h, tipZ);
      glow.push(colorize(g, 0x9fc06a));
      const fan = new THREE.CircleGeometry(0.9, 10, 0, Math.PI);
      place(fan, tipX * 0.7, 0.8 + h * 0.75, tipZ * 0.7, Math.PI / 2 * 0.3, a, 0);
      solid.push(colorize(fan, 0x8a5a5e, 0.2));
    }
    const merged = mergeGeometries(solid.map((g) => g.toNonIndexed()))!;
    out.push({ solid: merged, glow: mergeGeometries(glow)!, radius: 0.9 });
  }
  return out;
}

function windify(mat: THREE.Material, amp: number, flutter = 0, flutterMask = '') {
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = windUniforms.uTime;
    sh.uniforms.uWind = windUniforms.uWind;
    sh.vertexShader = 'uniform float uTime; uniform float uWind;\n' + sh.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
      #if defined( USE_INSTANCING )
        vec3 ip = instanceMatrix[3].xyz;
      #elif defined( USE_BATCHING )
        vec3 ip = batchingMatrix[3].xyz;
      #else
        vec3 ip = vec3(0.0);
      #endif
      float sw = pow(max(position.y, 0.0) * 0.1, 2.0) * uWind * ${amp.toFixed(3)};
      transformed.x += sin(uTime * 1.1 + ip.x * 0.07 + ip.z * 0.05) * sw;
      transformed.z += cos(uTime * 0.9 + ip.z * 0.07) * sw * 0.7;
      ${flutter > 0 ? `transformed.y += sin(uTime * 2.3 + position.x * 1.7 + position.z * 1.3 + ip.x) * ${flutter.toFixed(3)} * uWind${flutterMask};` : ''}`,
    );
    nearFade(mat, sh); // a branch right at the lens dissolves instead of filling the screen
  };
}

/** A geometry with up to three LODs and the material to draw it. */
interface Part { lods: THREE.BufferGeometry[]; mat: THREE.Material; shadow: [boolean, boolean, boolean]; depth?: THREE.Material }

/**
 * All instances of one model or tree species in the world. Instead of one draw
 * per area, each LOD is a single instanced draw whose instance list is rebuilt
 * as the camera moves: a tree costs a few dozen triangles until you are close.
 *
 * Where the browser has WEBGL_multi_draw (BATCH.on), the fields do not draw themselves: `Forest.batch` puts every
 * field's parts that share a material into one InstancedBatch (core/ibatch.ts), the instances' matrices and colours
 * are written once, and a refresh only hands the batch lists of instance ids. One draw per material per pass instead
 * of one per model, part and LOD; and no matrices copied as you walk.
 */
class Field {
  n = 0;
  private x: Float32Array;
  private z: Float32Array;
  m: Float32Array;
  c: Float32Array;
  private meshes: (THREE.InstancedMesh[] | null)[] = [];
  /** Batch mode: per part, its batch, the batch's geometry id per LOD, and the batch's instance id per instance. */
  bat: ({ b: InstancedBatch; geo: number[]; ids: Int32Array } | null)[] = [];
  readonly shadowK: boolean[][];
  private list: Int32Array[] = [];

  /** `shadowReach`: metres the sun's shadow cascades cover; a LOD that only starts beyond them casts no shadow (it was
   * drawn into the shadow maps for every far tree and rock on the planet, none of it inside them). */
  constructor(cap: number, readonly parts: Part[], group: THREE.Group, private near: [number, number], private far: number, shadowReach = Infinity, readonly name = 'forest') {
    const starts = [0, near[0], near[1]];
    this.x = new Float32Array(cap); this.z = new Float32Array(cap);
    this.m = new Float32Array(cap * 16); this.c = new Float32Array(cap * 3);
    this.shadowK = parts.map((p) => p.lods.map((_, k) => p.shadow[k] && starts[k] < shadowReach * 0.9));
    for (let k = 0; k < 3; k++) this.list.push(new Int32Array(Math.max(1, cap)));
    this.cap = cap; this.group = group;
    if (!BATCH.on) parts.forEach((_, pi) => this.instanced(pi)); // else drawn by the forest's batches (Forest.batch)
  }
  private cap: number;
  private group: THREE.Group;

  /** Part `pi` drawn as an InstancedMesh per LOD (no batches, or its batch could not be made). */
  instanced(pi: number) {
    const p = this.parts[pi], cap = this.cap, name = this.name;
    {
      const row: THREE.InstancedMesh[] = [];
      p.lods.forEach((g, k) => {
        const im = new THREE.InstancedMesh(g, p.mat, Math.max(1, cap));
        im.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, cap) * 3), 3);
        im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        im.instanceColor.setUsage(THREE.DynamicDrawUsage);
        im.frustumCulled = false; // lists are small and spread out; the LOD does the saving
        im.castShadow = this.shadowK[pi][k];
        im.receiveShadow = true;
        if (p.depth) im.customDepthMaterial = p.depth;
        im.count = 0;
        im.name = `${name}:l${k}`;
        row.push(im);
        this.group.add(im);
      });
      this.meshes[pi] = row;
      // instances placed before now: their lists are rebuilt at the next refresh
    }
  }

  /** What draws this field (its instanced meshes, or the batches it is in). */
  objects(): THREE.Object3D[] { return [...new Set([...this.bat.flatMap((b) => (b ? [b.b] : [])), ...this.meshes.flatMap((r) => r ?? [])])]; }

  add(mat: THREE.Matrix4, col: THREE.Color) {
    const i = this.n++;
    this.x[i] = mat.elements[12]; this.z[i] = mat.elements[14];
    this.m.set(mat.elements, i * 16);
    this.c[i * 3] = col.r; this.c[i * 3 + 1] = col.g; this.c[i * 3 + 2] = col.b;
  }

  /** LOD k now draws the first `n` instances of `list` (indices into this field). */
  private emit(k: number, list: Int32Array, n: number) {
    for (const b of this.bat) {
      if (!b) continue;
      const ids = b.ids, out = tmpIds(n);
      for (let q = 0; q < n; q++) out[q] = ids[list[q]];
      b.b.setList(b.geo[k], out, n);
    }
    for (const row of this.meshes) {
      if (!row) continue;
      const im = row[k], ma = im.instanceMatrix.array as Float32Array, ca = im.instanceColor!.array as Float32Array;
      for (let q = 0; q < n; q++) { const i = list[q]; ma.set(this.m.subarray(i * 16, i * 16 + 16), q * 16); ca.set(this.c.subarray(i * 3, i * 3 + 3), q * 3); }
      im.count = n; im.visible = n > 0;
      im.instanceMatrix.clearUpdateRanges(); im.instanceMatrix.addUpdateRange(0, n * 16); im.instanceMatrix.needsUpdate = true;
      const ic = im.instanceColor!; ic.clearUpdateRanges(); ic.addUpdateRange(0, n * 3); ic.needsUpdate = true;
    }
  }

  /** LOD 1 and 2 (from `CULL_FROM` on) are kept in bearing order round the point of the last refresh: `view` puts only
   * the sectors in front of the camera into their instance lists. Every far tree and rock behind the camera was drawn
   * before (the lists were rings round you, culling off). */
  private order: Int32Array[] = [];
  private secStart: Int32Array[] = [];
  private seen = '';

  refresh(cx: number, cz: number) {
    const d0 = this.near[0] ** 2, d1 = this.near[1] ** 2, d2 = this.far ** 2;
    const count = [0, 0, 0];
    const cull = CULL.on;
    if (cull && !this.order.length) for (let k = 0; k < 3; k++) { this.order.push(new Int32Array(this.x.length)); this.secStart.push(new Int32Array(SECTORS + 1)); }
    const per = cull ? this.secStart.map((a) => a.fill(0)) : null;
    const sec = cull ? (this.secOf ??= new Uint8Array(this.x.length)) : null, lod = cull ? (this.lodOf ??= new Uint8Array(this.x.length)) : null;
    for (let i = 0; i < this.n; i++) {
      const dx = this.x[i] - cx, dz = this.z[i] - cz, d = dx * dx + dz * dz;
      if (d > d2) { if (lod) lod[i] = 255; continue; }
      const k = d < d0 ? 0 : d < d1 ? 1 : 2;
      if (cull && k >= CULL_FROM) {
        const s = Math.floor(((Math.atan2(dx, dz) / (Math.PI * 2)) + 1) * SECTORS) % SECTORS;
        sec![i] = s; lod![i] = k; per![k][s + 1]++;
        continue;
      }
      if (lod) lod[i] = 255;
      this.list[k][count[k]++] = i;
    }
    if (cull) {
      // counting sort by sector: order[k] lists LOD k's instances sector by sector, secStart[k][s] where sector s begins
      for (let k = CULL_FROM; k < 3; k++) { const st = per![k]; for (let s = 0; s < SECTORS; s++) st[s + 1] += st[s]; }
      const fill = this.secStart.map((a) => a.slice());
      for (let i = 0; i < this.n; i++) { const k = lod![i]; if (k !== 255) this.order[k][fill[k][sec![i]]++] = i; }
      this.seen = '';
    }
    for (let k = 0; k < 3; k++) if (!(cull && k >= CULL_FROM)) this.emit(k, this.list[k], count[k]);
  }
  private secOf: Uint8Array | null = null;
  private lodOf: Uint8Array | null = null;

  /** Fills the far LODs' lists with the sectors from `lo` to `hi` (inclusive, may wrap); nothing if they are already. */
  view(lo: number, hi: number) {
    if (!this.order.length) return;
    const key = `${lo}:${hi}`;
    if (key === this.seen) return;
    this.seen = key;
    for (let k = CULL_FROM; k < 3; k++) {
      const ord = this.order[k], st = this.secStart[k], out = this.list[k];
      let at = 0;
      const n = hi >= lo ? hi - lo + 1 : SECTORS - lo + hi + 1;
      for (let j = 0; j < n && j < SECTORS; j++) {
        const s = (lo + j) % SECTORS;
        for (let q = st[s]; q < st[s + 1]; q++) out[at++] = ord[q];
      }
      this.emit(k, out, at);
    }
  }
}
let tmpBuf = new Int32Array(1024);
const tmpIds = (n: number) => (tmpBuf.length >= n ? tmpBuf : (tmpBuf = new Int32Array(n * 2)));

/** Bearing sectors round the camera for the far LODs, and the first LOD culled that way (the near one stays a full
 * ring: its trees cast the shadows that fall into view from behind you). `?cull=0` turns it off. */
const SECTORS = 32, CULL_FROM = 1;
const CULL = { on: typeof location === 'undefined' || new URLSearchParams(location.search).get('cull') !== '0' };

/** `h`: how tall it stands above the ground (metres); absent: a trunk, as tall as the camera can go. */
export interface Obstacle { x: number; z: number; r: number; h?: number; tag?: string }

/** The conifer species' (height, crown start, spread) by field index, as built in Forest.build: for the camera screens. */
const CONIFER_SHAPE: Record<number, [number, number, number]> = { 0: [23, 0.16, 0.24], 1: [31, 0.22, 0.2], 2: [21, 0.58, 0.3] };

export class Forest {
  group = new THREE.Group();
  private fields: Field[] = [];
  private refreshAt = 0;
  private last = new THREE.Vector2(1e9, 1e9);
  private dirty = 0;
  obstacles = new Map<string, Obstacle[]>();
  glowMats: THREE.MeshBasicMaterial[] = [];
  /** The scanned rocks, wood and undergrowth: left out of the lake's mirrored render (a pixel or two in it each). */
  small: THREE.Object3D[] = [];
  private smallFields: Field[] = [];

  constructor(private terrain: Terrain, private q: Quality, private pack: ModelPack | null = null, private cards: Record<'fir' | 'pine' | 'leaf', THREE.Texture | null> = { fir: null, pine: null, leaf: null }) {}

  /** Story locations kept free of trees and rocks (camp, ridge, crash sites). */
  private reserved: Obstacle[] = [];
  reserve(x: number, z: number, r: number) { this.reserved.push({ x, z, r }); }
  private isReserved(x: number, z: number, pad: number) {
    for (const o of this.reserved) if (Math.hypot(x - o.x, z - o.z) < o.r + pad) return true;
    return false;
  }

  private key(x: number, z: number) { return `${Math.floor(x / 10)},${Math.floor(z / 10)}`; }

  addObstacle(x: number, z: number, r: number, h?: number, tag?: string) {
    const k = this.key(x, z);
    let a = this.obstacles.get(k);
    if (!a) { a = []; this.obstacles.set(k, a); }
    const o: Obstacle = h === undefined ? { x, z, r } : { x, z, r, h };
    if (tag) o.tag = tag;
    a.push(o);
  }
  /** Take away every obstacle added with `tag` (a story build that is rebuilt as it grows, e.g. Episode Three's house). */
  removeTagged(tag: string) {
    for (const [k, a] of this.obstacles) {
      const kept = a.filter((o) => o.tag !== tag);
      if (kept.length !== a.length) { if (kept.length) this.obstacles.set(k, kept); else this.obstacles.delete(k); }
    }
  }

  /** Is a circle of radius r at (x,z) inside an obstacle? (camera collision) `above`: the point's height over the
   * ground; a low obstacle (a camp fire) does not block a camera that is over it. */
  blocks(x: number, z: number, r: number, above = 0): boolean {
    const cx = Math.floor(x / 10), cz = Math.floor(z / 10);
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      const a = this.obstacles.get(`${cx + dx},${cz + dz}`);
      if (a) for (const o of a) if ((o.h === undefined || above < o.h) && Math.hypot(x - o.x, z - o.z) < o.r + r) return true;
    }
    return false;
  }

  /**
   * Foliage the camera must not sit in (fir and sapling crowns whose lowest boughs droop to head height, shrubs): a
   * cone per plant, camera only (nothing walks into it). A camera inside a crown saw a black screen of needles.
   */
  private screens = new Map<string, { x: number; z: number; r: number; y0: number; y1: number; cone: boolean }[]>();
  private addScreen(x: number, z: number, r: number, y0: number, y1: number, cone = true) {
    const k = this.key(x, z);
    let a = this.screens.get(k);
    if (!a) { a = []; this.screens.set(k, a); }
    a.push({ x, z, r, y0, y1, cone });
  }
  /** Solid masses the camera must not sit in that are not round obstacles (level 13's rock shelter and its cliff: the
   *  jump to level 13 opened with the follow camera inside its rock, and level 21's house scene put a scene camera in it):
   *  a bounding circle and an exact test. Camera only: walking is the mass's own business. */
  private solids: { x: number; z: number; r: number; test: (x: number, y: number, z: number) => boolean; tag?: string }[] = [];
  addSolid(x: number, z: number, r: number, test: (x: number, y: number, z: number) => boolean, tag?: string) {
    if (tag) this.solids = this.solids.filter((o) => o.tag !== tag);
    this.solids.push({ x, z, r, test, tag });
  }
  /** Takes away the solid masses put in under `tag`. */
  removeSolid(tag: string) { this.solids = this.solids.filter((o) => o.tag !== tag); }
  /** Is the point inside one of the solid masses (addSolid)? */
  inSolid(x: number, y: number, z: number): boolean {
    for (const o of this.solids) if (Math.abs(x - o.x) < o.r && Math.abs(z - o.z) < o.r && o.test(x, y, z)) return true;
    return false;
  }
  /** Is the point inside a crown or a shrub, or a solid mass? (camera collision; crowns reach up to 6 m out, so the next cells count) */
  inFoliage(x: number, y: number, z: number): boolean {
    if (this.solids.length && this.inSolid(x, y, z)) return true;
    const cx = Math.floor(x / 10), cz = Math.floor(z / 10);
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      const a = this.screens.get(`${cx + dx},${cz + dz}`);
      if (a) for (const o of a) {
        if (y < o.y0 || y > o.y1) continue;
        const r = o.cone ? o.r * (1 - (y - o.y0) / (o.y1 - o.y0)) : o.r;
        if (Math.abs(x - o.x) < r && Math.abs(z - o.z) < r && Math.hypot(x - o.x, z - o.z) < r) return true;
      }
    }
    return false;
  }
  /** The lowest bough over a point that is in a crown (the base of the lowest crown round it at that height), or null
   *  when the point is in no crown (a rock or nothing): where a camera in the boughs can drop to, under them. */
  foliageBase(x: number, y: number, z: number): number | null {
    const cx = Math.floor(x / 10), cz = Math.floor(z / 10);
    let base: number | null = null;
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      const a = this.screens.get(`${cx + dx},${cz + dz}`);
      if (a) for (const o of a) {
        if (y < o.y0 || y > o.y1) continue;
        const r = o.cone ? o.r * (1 - (y - o.y0) / (o.y1 - o.y0)) : o.r;
        if (Math.hypot(x - o.x, z - o.z) < r && (base === null || o.y0 < base)) base = o.y0;
      }
    }
    return base;
  }
  /** A conifer's crown as a cone: base boughs (height * spread + 0.45 long) droop about a third of their length. */
  private screenConifer(x: number, z: number, ground: number, sc: number, sy: number, h: number, start: number, spread: number) {
    const L = h * spread + 0.45;
    this.addScreen(x, z, L * sc * 0.8, ground + (h * start - L * 0.3) * sy, ground + h * sy);
  }

  /** Push a circle of radius pr at (x,z) out of nearby obstacles. */
  collide(p: THREE.Vector3, pr: number) {
    const cx = Math.floor(p.x / 10), cz = Math.floor(p.z / 10);
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      const a = this.obstacles.get(`${cx + dx},${cz + dz}`);
      if (!a) continue;
      for (const o of a) {
        const ex = p.x - o.x, ez = p.z - o.z;
        const d = Math.hypot(ex, ez), min = o.r + pr;
        if (d < min && d > 1e-4) { p.x = o.x + (ex / d) * min; p.z = o.z + (ez / d) * min; }
      }
    }
  }

  /**
   * How much of the segment (ax,az)-(bx,bz) is free of obstacles, 1 = all of it.
   * Used by the camera to stay on the player's side of a trunk.
   */
  clearance(ax: number, az: number, bx: number, bz: number, pad: number, above = 0): number {
    const dx = bx - ax, dz = bz - az, len2 = dx * dx + dz * dz;
    if (len2 < 1e-6) return 1;
    let best = 1;
    const x0 = Math.floor(Math.min(ax, bx) / 10) - 1, x1 = Math.floor(Math.max(ax, bx) / 10) + 1;
    const z0 = Math.floor(Math.min(az, bz) / 10) - 1, z1 = Math.floor(Math.max(az, bz) / 10) + 1;
    for (let cz = z0; cz <= z1; cz++) for (let cx = x0; cx <= x1; cx++) {
      const list = this.obstacles.get(`${cx},${cz}`);
      if (!list) continue;
      for (const o of list) {
        // (the line is `above` the ground or higher all along it: a low obstacle under it is no wall)
        if (o.h !== undefined && above >= o.h) continue;
        const t = ((o.x - ax) * dx + (o.z - az) * dz) / len2;
        if (t <= 0.05 || t >= best) continue;
        const r = o.r + pad, ex = ax + dx * t - o.x, ez = az + dz * t - o.z;
        const miss = ex * ex + ez * ez;
        if (miss < r * r) best = Math.min(best, Math.max(0, t - Math.sqrt(r * r - miss) / Math.sqrt(len2)));
      }
    }
    return best;
  }

  private leafMaterial(tex: THREE.Texture | null, fallback: { map: THREE.Texture; alpha: THREE.Texture } | null, tree = false) {
    const m = new THREE.MeshStandardMaterial({
      map: tex ?? fallback!.map, alphaMap: tex ? null : fallback!.alpha,
      vertexColors: true, alphaTest: 0.42, side: THREE.DoubleSide, roughness: 0.82,
    });
    windify(m, 0.12, 0.05, tree ? ' * (1.0 - aBark)' : '');
    // sunlight through the needles when you look towards it
    chainCompile(m, 'leaf', (sh) => {
      sh.uniforms.uLeafSun = this.leafSun;
      sh.uniforms.uLeafCol = this.leafCol;
      if (tree) sh.vertexShader = 'attribute float aBark; varying float vBark;\n' + sh.vertexShader;
      sh.fragmentShader = 'uniform vec3 uLeafSun, uLeafCol;\n' + sh.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        vec3 lfL = normalize((viewMatrix * vec4(uLeafSun, 0.0)).xyz);
        float lfT = pow(clamp(dot(-normalize(vViewPosition), lfL), 0.0, 1.0), 3.0);
        totalEmissiveRadiance += diffuseColor.rgb * uLeafCol * (0.05 + 0.5 * lfT)${tree ? ' * (1.0 - vBark)' : ''};`);
    });
    return m;
  }

  /**
   * A whole tree in one draw: the leaf cards' material also draws the bark where the geometry says aBark = 1 (the bark
   * photo instead of the card, no alpha cut, its relief from the bark normal map, no flutter, no light through it).
   * Trunk and crown were two instanced draws per species and LOD, in every pass. `depth` is its shadow material: the
   * card's alpha cut for the needles only, so a trunk does not cast the card's holes.
   */
  private treeMaterial(tex: THREE.Texture | null, fallback: { map: THREE.Texture; alpha: THREE.Texture } | null) {
    const m = this.leafMaterial(tex, fallback, true);
    const u = this.barkU;
    chainCompile(m, 'treebark', (sh) => {
      Object.assign(sh.uniforms, u);
      sh.vertexShader = sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n  vBark = aBark;');
      sh.fragmentShader = 'varying float vBark; uniform sampler2D tBark; uniform vec3 uBarkMean; uniform float uBarkOn;\n' + sh.fragmentShader
        .replace('#include <alphamap_fragment>', '')
        .replace('#include <map_fragment>', /* glsl */ `
        if (vBark > 0.5) {
          vec3 tx = uBarkOn > 0.5 ? texture2D(tBark, vMapUv).rgb : uBarkMean;
          diffuseColor.rgb *= mix(vec3(dot(tx, ${LUM}) / max(dot(uBarkMean, ${LUM}), 1e-3)), tx / max(uBarkMean, vec3(1e-3)), 0.9) * 0.95;
        } else {
          #include <map_fragment>
          #include <alphamap_fragment>
        }`)
        .replace('mapN.xy *= normalScale;', 'mapN.xy *= normalScale * vBark;');
    });
    // a flat normal map from the start, so the bark's arriving later swaps a texture instead of building a new program
    m.normalMap = FLAT_NORMAL; m.normalScale.setScalar(1.4);
    this.barkReady.then((n) => { if (n) m.normalMap = n; });
    const depth = new THREE.MeshDepthMaterial();
    depth.onBeforeCompile = treeDepthPatch;
    depth.customProgramCacheKey = () => 'tree-depth';
    depth.userData.tree = true;
    return { mat: m, depth };
  }
  private barkU = { tBark: { value: null as THREE.Texture | null }, uBarkMean: { value: new THREE.Vector3(0.5, 0.5, 0.5) }, uBarkOn: { value: 0 } };
  private barkReady: Promise<THREE.Texture | null> = Promise.resolve(null);

  private leafSun = { value: new THREE.Vector3(0, 1, 0) };
  private leafCol = { value: new THREE.Color(1, 1, 1) };

  /** Sun direction and colour for the light passing through the leaves. */
  setSun(dir: THREE.Vector3, col: THREE.Color) {
    this.leafSun.value.copy(dir);
    this.leafCol.value.copy(col);
  }

  /** Round trunk with a root flare; LODs drop rings. */
  private trunk(h: number, r: number, bend: number, lod: number): THREE.BufferGeometry {
    const [radial, rings] = ([[10, 10], [6, 5], [4, 2]] as const)[lod];
    const g = colorize(bentTrunk(h, r, 0.03, bend, radial, rings), 0x6b5d50, 0.12);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const y = p.getY(i), f = 1 + 0.75 * Math.exp(-y * 1.4 / r * 0.45);
      p.setX(i, p.getX(i) * f); p.setZ(i, p.getZ(i) * f);
    }
    g.computeVertexNormals();
    return g;
  }

  build() {
    const T = this.terrain, Q = this.q;
    const atlas = this.cards.fir && this.cards.leaf ? null : foliageAtlas();
    // the bark photo for the trees' trunks (drawn by the tree material, see treeMaterial)
    this.barkReady = loadSet('bark_fir', ['diff', 'nor'], Q.texSize === '4k' ? '4k' : capSize(Q.texSize, '1k')).then((st) => {
      if (!st.diff) return null;
      const c = meanColor(st.diff);
      this.barkU.uBarkMean.value.set(c.r, c.g, c.b); this.barkU.tBark.value = st.diff; this.barkU.uBarkOn.value = 1;
      return st.nor ?? null;
    }).catch(() => null);
    const firTree = this.treeMaterial(this.cards.fir, atlas);
    const pineTree = this.treeMaterial(this.cards.pine ?? this.cards.fir, atlas);
    const broadTree = this.treeMaterial(this.cards.leaf, atlas);

    // trunk and crown LODs of the ordinary forest
    const treeNear: [number, number] = [Q.lodDistances[0] * 1.3, Q.lodDistances[1] * 1.3];
    const treeFar = Q.name === 'mobile' ? Q.viewDistance : 2000;
    const fd = Q.foliageDetail;
    // trunk and crown in one geometry per LOD, drawn by one material (one draw per species and LOD, not two)
    const one = (a: THREE.BufferGeometry, b: THREE.BufferGeometry) => mergeGeometries([a.index ? a.toNonIndexed() : a, withBark(b.index ? b.toNonIndexed() : b)])!;
    const conifer = (h: number, r: number, bend: number, crownStart: number, spread: number, t: { mat: THREE.Material; depth: THREE.Material }, seed: number): Part[] => [
      { lods: [0, 1, 2].map((l) => one(this.trunk(h, r, bend, l), coniferCrown(h, h * crownStart, CROWN_LODS[l], fd, seed, spread))), mat: t.mat, depth: t.depth, shadow: [true, true, true] },
    ];
    const lobes: [number, number, number, number][] = [[0, 12.5, 0, 4.4]];
    for (let i = 0; i < 5; i++) { const a = i * 1.26 + 0.4; lobes.push([Math.cos(-a) * 4.6, 10 + (i % 3) * 1.3, Math.sin(-a) * 4.6, 3.3]); }
    const broadTrunk = (lod: number) => {
      const parts = [this.trunk(8.5, 0.55, 0.05, lod)];
      for (let i = 0; i < (lod === 2 ? 3 : 5); i++) {
        const a = i * 1.26 + 0.4, b = bentTrunk(7, 0.26, 0.05, 0.26, lod ? 4 : 7, lod ? 3 : 6);
        place(b, 0.2, 5.8, 0, 0, a, -0.25);
        parts.push(colorize(b, 0x6b5d50, 0.12));
      }
      return mergeGeometries(parts.map((g) => g.toNonIndexed()))!;
    };
    // keep CONIFER_SHAPE (camera screens) in step with these numbers
    const species = [
      conifer(23, 0.42, 0.015, 0.16, 0.24, firTree, 11),
      conifer(31, 0.55, -0.012, 0.22, 0.2, firTree, 12),
      conifer(21, 0.4, 0.03, 0.58, 0.3, pineTree, 13),
      [{ lods: [0, 1, 2].map((l) => one(broadTrunk(l), broadCrown(lobes, CROWN_LODS[l], fd, 14))), mat: broadTree.mat, depth: broadTree.depth, shadow: [true, true, true] as [boolean, boolean, boolean] }],
      conifer(4.5, 0.07, 0.01, 0.1, 0.34, firTree, 15), // saplings in the undergrowth
    ];
    const capTrees = Math.ceil(Q.treeCount * 1.3);
    const fields = species.map((p) => new Field(capTrees, p, this.group, treeNear, treeFar, Q.shadowRange, 'tree'));
    this.fields.push(...fields);

    // the alien groves
    const variants = buildVariants();
    const alienSolid = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0.0, side: THREE.DoubleSide });
    windify(alienSolid, 0.12);
    applyBark(alienSolid, Q);
    const glowMat = new THREE.MeshBasicMaterial({ vertexColors: true, color: new THREE.Color(1.2, 1.2, 1.2), toneMapped: true });
    windify(glowMat, 0.12);
    this.glowMats.push(glowMat);
    const alien = variants.map((v) => {
      const parts: Part[] = [{ lods: [v.solid], mat: alienSolid, shadow: [true, true, true] }];
      if (v.glow) parts.push({ lods: [v.glow], mat: glowMat, shadow: [false, false, false] });
      const f = new Field(Math.ceil(Q.treeCount * 0.04) + 1, parts.map((p) => ({ ...p, lods: [p.lods[0], p.lods[0], p.lods[0]] })), this.group, [1e5, 1e6], Math.min(Q.viewDistance, 420), Infinity, 'alien');
      this.fields.push(f);
      return f;
    });

    const rnd = mulberry32(77);
    const n = T.noise;
    const nrm = new THREE.Vector3();
    const q = new THREE.Quaternion(), e = new THREE.Euler(), s = new THREE.Vector3(), pos = new THREE.Vector3();
    const M = new THREE.Matrix4();
    let placed = 0, tries = 0, aliens = 0;
    const forestAt = (x: number, z: number) => n.noise2(x * 0.006 + 40, z * 0.006 - 13) * 0.5 + 0.5;
    while (placed < Q.treeCount && tries < Q.treeCount * 30) {
      tries++;
      const x = (rnd() * 2 - 1) * (HALF - 40), z = (rnd() * 2 - 1) * (HALF - 40);
      const d0 = Math.hypot(x, z);
      if (d0 < 16) continue;
      const dl = Math.hypot(x - LAKE.x, z - LAKE.z);
      if (dl < LAKE.r + 6) continue;
      if (this.isReserved(x, z, 4)) continue;
      const h = T.height(x, z);
      if (h < 1.2 || h > 150) continue;
      T.normal(x, z, nrm);
      if (nrm.y < 0.8) continue;
      const dens = forestAt(x, z);
      const near = smoothstep(260, 40, d0) * 0.25;
      if (rnd() > smoothstep(0.36, 0.54, dens) + near * 0.4) continue;
      // treeline: thinner, then gone
      if (rnd() < smoothstep(95, 150, h)) continue;
      const vSel = n.noise2(x * 0.01 - 3, z * 0.01 + 8);
      // far from the crash site, a rare stand of something that isn't quite a tree
      const grove = d0 > 190 && n.noise2(x * 0.017 + 9, z * 0.017 + 4) > 0.68 && aliens < Q.treeCount * 0.035;
      const sc = 0.7 + rnd() * 0.65;
      e.set((rnd() - 0.5) * 0.06, rnd() * Math.PI * 2, (rnd() - 0.5) * 0.06);
      q.setFromEuler(e); pos.set(x, h - 0.15, z);
      const c = new THREE.Color().setHSL(0, 0, 0.82 + rnd() * 0.3);
      c.multiply(new THREE.Color(0.9 + rnd() * 0.2, 0.92 + rnd() * 0.12, 0.8 + rnd() * 0.2));
      if (grove) {
        const v = vSel < -0.1 ? 2 : vSel < 0.2 ? 0 : 1;
        s.setScalar(sc * 0.9);
        alien[v].add(M.compose(pos, q, s), c);
        this.addObstacle(x, z, variants[v].radius * sc);
        aliens++;
      } else {
        const low = h < 26 && d0 < 330;
        const v = low && vSel < -0.25 ? 3 : vSel > 0.22 ? 2 : rnd() < 0.55 ? 0 : 1;
        const giant = rnd() < 0.03 ? 1.35 : 1;
        s.set(sc * giant, sc * giant * (0.88 + rnd() * 0.28), sc * giant);
        fields[v].add(M.compose(pos, q, s), c);
        this.addObstacle(x, z, (v === 3 ? 0.62 : v === 1 ? 0.6 : 0.46) * sc * giant);
        const cn = CONIFER_SHAPE[v];
        if (cn) this.screenConifer(x, z, h - 0.15, sc * giant, s.y, cn[0], cn[1], cn[2]);
      }
      placed++;
    }
    // saplings
    for (let i = 0, k = 0; i < Q.treeCount * 6 && k < Q.treeCount * 0.25; i++) {
      const x = (rnd() * 2 - 1) * (HALF - 60), z = (rnd() * 2 - 1) * (HALF - 60);
      const h = T.height(x, z);
      if (h < 1.5 || h > 110 || Math.hypot(x, z) < 10 || this.isReserved(x, z, 2) || rnd() > forestAt(x, z) + 0.1) continue;
      T.normal(x, z, nrm); if (nrm.y < 0.82) continue;
      const sc = 0.35 + rnd() * 0.9;
      e.set(0, rnd() * 6.28, 0); q.setFromEuler(e); pos.set(x, h - 0.05, z); s.setScalar(sc);
      fields[4].add(M.compose(pos, q, s), new THREE.Color().setHSL(0, 0, 0.8 + rnd() * 0.3));
      this.screenConifer(x, z, h - 0.05, sc, sc, 4.5, 0.1, 0.34);
      k++;
    }

    if (this.pack) this.scatter(rnd, forestAt);
    if (BATCH.on) this.batch();
    this.small = [...new Set(this.smallFields.flatMap((f) => f.objects()))];
    this.group.updateMatrixWorld();
  }

  /**
   * Every field's parts that share a material go into one InstancedBatch: its geometries (all LODs), and one instance per
   * placed model with its matrix and colour, written once. A batch casts a shadow if any of its LODs does; the lists
   * say which (setShadow).
   */
  private batch() {
    const byMat = new Map<THREE.Material, { f: Field; p: number }[]>();
    for (const f of this.fields) f.parts.forEach((p, pi) => { if (f.n) (byMat.get(p.mat) ?? byMat.set(p.mat, []).get(p.mat)!).push({ f, p: pi }); });
    const M = new THREE.Matrix4(), C = new THREE.Color();
    for (const [mat, uses] of byMat) {
      const lods = uses.flatMap((u) => u.f.parts[u.p].lods);
      const names = (g: THREE.BufferGeometry) => Object.keys(g.attributes).sort().join(',');
      const ok = lods.length <= MAX_GEOMETRIES && lods.every((g) => names(g) === names(lods[0]));
      if (!ok) { for (const u of uses) u.f.instanced(u.p); continue; }
      // one batch is all indexed or all not
      const flat = lods.some((g) => !g.index), conv = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();
      const use = (g: THREE.BufferGeometry) => (flat && g.index ? conv.get(g) ?? conv.set(g, g.toNonIndexed()).get(g)! : g);
      let inst = 0, verts = 0, idx = 0, tree = false;
      for (const u of uses) { inst += u.f.n; tree ||= !!u.f.parts[u.p].depth?.userData.tree; }
      for (const g of lods) { const h = use(g); verts += h.attributes.position.count; idx += h.index ? h.index.count : 0; }
      const b = new InstancedBatch(inst, verts, Math.max(1, idx), mat);
      b.name = `batch:${uses[0].f.name}`;
      b.receiveShadow = true;
      b.customDepthMaterial = batchDepth(tree ? treeDepthPatch : undefined, tree ? 'tree' : '');
      let casts = false;
      for (const u of uses) {
        const part = u.f.parts[u.p], geo = part.lods.map((g) => b.addGeometry(use(g)));
        part.lods.forEach((_, k) => { const on = u.f.shadowK[u.p][k]; b.setShadow(geo[k], on); casts ||= on; });
        const ids = new Int32Array(u.f.n);
        for (let i = 0; i < u.f.n; i++) {
          const id = b.addInstance(geo[0]);
          M.fromArray(u.f.m, i * 16); b.setMatrixAt(id, M);
          C.fromArray(u.f.c, i * 3); b.setColorAt(id, C);
          ids[i] = id;
        }
        u.f.bat[u.p] = { b, geo, ids };
      }
      b.castShadow = casts;
      this.group.add(b);
    }
  }

  /** Scanned rocks, dead wood and undergrowth. */
  private scatter(rnd: () => number, forestAt: (x: number, z: number) => number) {
    const T = this.terrain, Q = this.q, pack = this.pack!;
    const near = Q.lodDistances;
    const byKind = new Map<ModelInfo['kind'], { name: string; info: ModelInfo; field: Field }[]>();
    const counts: Record<ModelInfo['kind'], number> = {
      rock: Q.rockCount * 1.2, outcrop: Math.round(Q.rockCount * 0.22), stump: Q.treeCount * 0.035, log: Q.treeCount * 0.04, roots: Q.treeCount * 0.025,
      branch: Q.plantCount * 0.12, plant: Q.plantCount, shrub: Q.plantCount * 0.22,
    };
    const reach: Record<ModelInfo['kind'], number> = {
      rock: Q.viewDistance * 0.8, outcrop: 2000, stump: 130, log: 180, roots: 130, branch: 70, plant: near[1] * 0.9, shrub: near[1] * 1.3,
    };
    for (const name in pack.lods) {
      const info = pack.info[name];
      const list = byKind.get(info.kind) ?? [];
      byKind.set(info.kind, list);
      const fresh = !modelMats.has(info.set);
      const mat = modelMaterial(info, Q, modelMats);
      if (info.alpha && fresh) windify(mat, 22, 0);
      const lods = pack.lods[name];
      const cap = Math.ceil(counts[info.kind] / 1.5) + 4;
      const big = info.kind === 'outcrop' || info.kind === 'rock';
      const shadow: [boolean, boolean, boolean] = big ? [true, true, true] : info.kind === 'plant' ? [false, false, false] : [true, true, false];
      const f = new Field(cap, [{ lods, mat, shadow }], this.group, big ? [near[0] * 1.2, near[1] * 1.6] : near, reach[info.kind], Q.shadowRange, `scan:${info.kind}`);
      this.fields.push(f);
      if (info.kind !== 'outcrop') this.smallFields.push(f);
      list.push({ name, info, field: f });
    }
    const nrm = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    const q = new THREE.Quaternion(), q2 = new THREE.Quaternion(), s = new THREE.Vector3(), pos = new THREE.Vector3();
    const M = new THREE.Matrix4(), col = new THREE.Color();
    const fill = new Map<Field, number>();
    const put = (kind: ModelInfo['kind'], accept: (x: number, z: number, h: number, ny: number) => number, count = counts[kind], around?: [number, number, number]) => {
      const list = byKind.get(kind);
      if (!list) return;
      let k = 0, tr = 0;
      const want = count;
      while (k < want && tr < want * 40) {
        tr++;
        let x = (rnd() * 2 - 1) * (HALF - 30), z = (rnd() * 2 - 1) * (HALF - 30);
        if (around) { const a = rnd() * 6.283, r = Math.sqrt(rnd()) * around[2]; x = around[0] + Math.cos(a) * r; z = around[1] + Math.sin(a) * r; }
        const h = T.height(x, z);
        T.normal(x, z, nrm);
        const sc = accept(x, z, h, nrm.y);
        if (sc <= 0) continue;
        const it = list[Math.floor(rnd() * list.length)];
        const used = fill.get(it.field) ?? 0;
        if (used >= Math.ceil(counts[kind] / 1.5) + 3) continue;
        fill.set(it.field, used + 1);
        const scale = it.info.height < 0.25 ? sc * 3.2 : sc;   // the small plant scans are shot at 1:1 and sized up here
        q.setFromAxisAngle(up, rnd() * 6.283);
        if (kind === 'rock' || kind === 'outcrop' || kind === 'log' || kind === 'roots' || kind === 'branch') {
          q2.setFromUnitVectors(up, nrm);
          q.premultiply(q2);
        }
        const sink = kind === 'outcrop' ? it.info.height * scale * 0.28 : kind === 'rock' ? it.info.height * scale * 0.2 : kind === 'stump' ? 0.05 : 0.02;
        pos.set(x, h - sink, z);
        s.setScalar(scale);
        col.setHSL(0, 0, 0.78 + rnd() * 0.3);
        if (kind === 'plant' || kind === 'shrub') col.multiply(tmpC.setRGB(0.86 + rnd() * 0.2, 0.92 + rnd() * 0.1, 0.72 + rnd() * 0.2));
        it.field.add(M.compose(pos, q, s), col);
        const r = it.info.radius * scale;
        if ((kind === 'rock' || kind === 'outcrop' || kind === 'stump') && r > 0.55) this.addObstacle(x, z, r * 0.72);
        if (kind === 'shrub') this.addScreen(x, z, r * 0.85, h - 0.1, h + it.info.height * scale * 0.9, false);
        k++;
      }
    };
    const clear = (x: number, z: number, pad: number) => !this.isReserved(x, z, pad) && Math.hypot(x, z) > 7;
    put('outcrop', (x, z, h, ny) => (ny < 0.9 && h > 6 && clear(x, z, 5) ? 1.1 + rnd() * rnd() * 5.5 : 0));
    put('rock', (x, z, h, ny) => (h > -1.2 && h < 160 && clear(x, z, 2) ? 0.2 + rnd() * rnd() * 1.4 : 0));
    // the lake's edge: stones in the shallows and wood washed ashore
    const shore: [number, number, number] = [LAKE.x, LAKE.z, LAKE.r + 40];
    put('rock', (x, z, h) => (h > -0.7 && h < 1.1 && clear(x, z, 1.5) ? 0.12 + rnd() * rnd() * 0.75 : 0), Math.round(Q.rockCount * 0.16), shore);
    put('log', (x, z, h) => (h > -0.2 && h < 1.4 && clear(x, z, 3) ? 0.8 + rnd() * 0.8 : 0), 10, shore);
    put('stump', (x, z, h, ny) => (h > 1.5 && ny > 0.85 && forestAt(x, z) > 0.42 && clear(x, z, 2) ? 0.8 + rnd() * 0.7 : 0));
    put('log', (x, z, h, ny) => (h > 1.5 && ny > 0.86 && forestAt(x, z) > 0.42 && clear(x, z, 3) ? 0.9 + rnd() * 1.1 : 0));
    put('roots', (x, z, h, ny) => (h > 1.5 && ny > 0.85 && forestAt(x, z) > 0.4 && clear(x, z, 2) ? 0.9 + rnd() * 0.8 : 0));
    put('branch', (x, z, h, ny) => (h > 1 && ny > 0.85 && clear(x, z, 1.5) ? 0.8 + rnd() * 0.9 : 0));
    put('shrub', (x, z, h, ny) => (h > 1.4 && h < 110 && ny > 0.83 && clear(x, z, 2) && rnd() < forestAt(x, z) + 0.15 ? 0.45 + rnd() * 0.8 : 0));
    put('plant', (x, z, h, ny) => (h > 0.8 && h < 110 && ny > 0.82 && clear(x, z, 1) && rnd() < forestAt(x, z) * 1.3 ? 0.8 + rnd() * 1.1 : 0));
  }

  /** Rebuilds the instance lists a few at a time; all of them after a long move. With a camera, the far LODs keep only
   * what is in front of it (plus a margin for turning and for the few metres since the last rebuild). */
  update(pos: THREE.Vector3, cam?: THREE.Camera) {
    const moved = this.last.distanceToSquared(tmpV.set(pos.x, pos.z));
    if (moved > 16) { this.last.copy(tmpV); this.dirty = this.fields.length; }
    if (moved > 40 * 40) {
      for (const f of this.fields) f.refresh(pos.x, pos.z);
      this.dirty = 0;
    }
    for (let i = 0; i < 4 && this.dirty > 0; i++) {
      this.fields[this.refreshAt % this.fields.length].refresh(this.last.x, this.last.y);
      this.refreshAt++;
      this.dirty--;
    }
    if (!CULL.on) return;
    let lo = 0, hi = SECTORS - 1;
    const pc = cam as THREE.PerspectiveCamera | undefined;
    if (pc?.isPerspectiveCamera) {
      pc.getWorldDirection(tmpD);
      const flat = Math.hypot(tmpD.x, tmpD.z);
      const hfov = 2 * Math.atan(Math.tan((pc.fov * Math.PI) / 360) * pc.aspect);
      const half = hfov / 2 + 0.42; // 24 degrees of margin
      if (flat > 0.35 && half < Math.PI * 0.95) {
        const yaw = Math.atan2(tmpD.x, tmpD.z), w = (Math.PI * 2) / SECTORS;
        lo = ((Math.floor((yaw - half) / w) % SECTORS) + SECTORS) % SECTORS;
        hi = ((Math.floor((yaw + half) / w) % SECTORS) + SECTORS) % SECTORS;
      }
    }
    for (const f of this.fields) f.view(lo, hi);
  }

  setGlow(k: number) {
    for (const m of this.glowMats) m.color.setScalar(k);
  }
}
const tmpC = new THREE.Color();
/** The trees' shadow: the card's alpha cut for the needles only. */
function treeDepthPatch(sh: THREE.WebGLProgramParametersWithUniforms) {
  sh.vertexShader = 'attribute float aBark; varying float vBark;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n  vBark = aBark;');
  sh.fragmentShader = 'varying float vBark;\n' + sh.fragmentShader.replace('#include <alphatest_fragment>', 'if (vBark < 0.5) {\n#include <alphatest_fragment>\n}');
}
/** A crown's geometry with aBark = 0 (leaves), ready to merge with a trunk's. */
function withBark(g: THREE.BufferGeometry) {
  if (!g.attributes.aBark) g.setAttribute('aBark', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count), 1));
  return g;
}
const FLAT_NORMAL = (() => { const t = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1); t.needsUpdate = true; return t; })();
const tmpV = new THREE.Vector2();
const tmpD = new THREE.Vector3();
