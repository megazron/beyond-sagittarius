import * as THREE from 'three';
import { nearFade } from '../../core/nearfade';
import { twoFaced } from '../../core/textfaces';
import { fitCanvasText } from '../../core/canvastext';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { createCharacter, Character, CrewId, CrewPose, CHAR_BUDGET } from '../../characters/character';
import { releaseCrew } from '../../characters/assets';
import { LINEAGES, townLook, PlayerLook, defaultLook } from '../../characters/custom';
import { loadTexture } from '../../core/assets';
import type { AwayStage, AwayTask } from './stage';
import type { StageBody } from './kit';
import { buildFuture } from './cityfuture';
import { buildMega } from './citymega';
import { buildDense, Facade, laneX, type StandIn } from './citydense';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { mergeChildren, passMaps, watchChanges, atlasCanvases, unifyLooks } from '../../core/merge';
import { BATCH, batchStatic, BatchPool, RunHandle } from '../../core/ibatch';
import { tickCycles } from '../../core/cycle';
import { buildDistricts, inOld, BOUNDS as DIST_BOUNDS, ROADS } from './districts';
import { navGrid } from './navgrid';
import { impostorBaker } from './impostor';
import { FACADE } from './facade';
import { cityProbe } from './probe';
import { carKit } from './cars';
import { dayCycle, skyMaterial, wetify } from './daycycle';
import { Renderer } from '../../core/renderer';
import { buildBoarding, PAD } from './boarding';

/**
 * Zenvora, Taravel, 2189: the last normal afternoon. One long bazaar street from the flat (north-east corner)
 * to the spaceport gate (south). The player's list runs down it, and each step teaches one control.
 *
 * Ground is exact by construction: height changes only across the street (road, kerb ramp, pavement and everything
 * behind it), and the ground mesh has a vertex column at every breakpoint, so the drawn surface is the walkable one.
 * Assets: CC0 from Poly Haven (tools/fetch_city.py, credited in CREDITS.md).
 */

const N = 78, S = -78; // street ends (z)
const FRONT = 9.5; // building line, both sides
/** Where the tram stands on its track (x -2.2), its middle; its door is 3 m north of that, on the pavement side. */
const TRAM_Z = -32;
/** The friends' flat, from the street wall back: room enough for the follow camera (it was 6.5 m). */
const FLAT_D = 11.5; // the flat runs almost the block's whole depth: a hall, a living room, a kitchen, a bedroom and a bathroom
const FLAT_Z0 = 61.4, FLAT_Z1 = 76.6;
/** Across the street: [x, height]. Linear between, the same on both sides. */
const PROFILE: [number, number][] = [[0, 0], [4, 0], [4.35, 0.14], [FRONT, 0.14]];
const hx = (x: number) => {
  const a = Math.abs(x);
  for (let i = 1; i < PROFILE.length; i++) {
    const [x0, y0] = PROFILE[i - 1], [x1, y1] = PROFILE[i];
    if (a <= x1) return y0 + (y1 - y0) * (a - x0) / (x1 - x0);
  }
  return PROFILE[PROFILE.length - 1][1];
};
const FLOOR = 0.14;
/** The flat's dining table's top (dining_table at 0.8 is 0.70 m tall). */
const TABLE_TOP = FLOOR + 0.698;
/** The flat's kitchen counter's top (0.92 m), its front edge (z) and its ends (x). */
const KITCHEN_TOP = FLOOR + 0.92, KITCHEN_FRONT = 62.18;
/** The chai stall's round table's top (round_wooden_table_01, 1.0 m). */
const CHAI_TOP = FLOOR + 1.0;
/** Phones: townsfolk past this many metres from the camera are not drawn. */
const PHONE_CROWD_FAR = 34;
/** ?lenshold=0: the old way (a body in the lens is let go and its card drawn), for an A/B of the bump fix. */
const LENS_HOLD = typeof location === 'undefined' || new URLSearchParams(location.search).get('lenshold') !== '0';
/** ?lensfade=old: bodies on the line from the camera to you are hidden (faded on Web and Ultra) as before, for an A/B. Now
 * they stay drawn (they pass in front of you for a moment); a body is only faded (quickly, all the way) when it is right at
 * the lens itself (character.ts). */
const LENS_OLD = typeof location !== 'undefined' && new URLSearchParams(location.search).get('lensfade') === 'old';
/** ?lensline=1: passers-by on the line from the camera to you are cleared (hidden at once) until they have passed, the
 * old way. Off now: on the GPU that read as people vanishing in front of you (the owner: "pedestrians disappearing,
 * especially up close"). They pass in front of you for a moment, as in most games; walkers step round the camera as they
 * step round you, and the camera keeps out of anyone's body (keepOff), so nobody has to be hidden at the lens. */
const LENS_LINE = LENS_OLD || (typeof location !== 'undefined' && new URLSearchParams(location.search).get('lensline') === '1');
/** Nobody in view and nearer than SWAP_FAR metres changes how they are drawn (a body, a card, nothing) or whose look
 * they wear: the change waits until they are out of the view or that far off. ?swapfree=1: the old way, for an A/B. */
const SWAP_FAR = 27;
/** The painted crowd near the camera is thinned to the bodies there are for it (walkCrowd): within THIN_R metres, at most
 * as many as there are bodies; a card in view coming towards the camera turns back within THIN_TURN. ?thin=0: off. */
const THIN = new URLSearchParams(globalThis.location?.search ?? '').get('thin') !== '0', THIN_R = 32, THIN_TURN = 18;
/** The painted crowd near the camera wears looks the crowd pool has free bodies of (walkCrowd): a card in view is only
 * ever walked by a body of its own look, so with one body a look (phones) a second card of a look held nearby stayed
 * a card all the way up to you. Out of view a card takes a look that has a body to spare. ?looks=0: off. */
const LOOK_SPREAD = new URLSearchParams(globalThis.location?.search ?? '').get('looks') !== '0';
const FOLK_VIEW = new URLSearchParams(globalThis.location?.search ?? '').get('folkview') !== '0';
/** How far aside walkers pass you and the low camera behind you (was 1.7 and 1.2 m; ?berth=1.7 the old). */
const BERTH = Number(new URLSearchParams(globalThis.location?.search ?? '').get('berth') ?? 2.0) || 2.0;
/** Townsfolk out of the (wide) view beyond 12 m are cards, not bodies (?outcard=0: off). */
const OUT_CARD = new URLSearchParams(globalThis.location?.search ?? '').get('outcard') !== '0';
const TURN_CLEAR = new URLSearchParams(globalThis.location?.search ?? '').get('turnclear') !== '0';
const SWAP_FREE = typeof location !== 'undefined' && new URLSearchParams(location.search).get('swapfree') === '1';
/** Whoever is drawn as a body within CONTACT metres of you stays that body, whatever the budget or the ranking does
 * (?contact=0: the old way). Bumping into somebody pulls them out of the nearest-first order, so they used to be let go. */
/** Phones: the story's people without corrective shapes (character.ts mergeParts lite); ?litestory=0 keeps them. And
 * the big painted canvases at half size (halveCanvases); ?canvashalf=0 keeps them whole. */
/** What halveCanvases saved on the last city built, in MB (memory reports). */
export const CANVAS_SAVED = { mb: 0 };
const LITE_STORY = typeof location === 'undefined' || new URLSearchParams(location.search).get('litestory') !== '0';
const CANVAS_HALF = typeof location === 'undefined' || new URLSearchParams(location.search).get('canvashalf') !== '0';
const CONTACT = typeof location !== 'undefined' && new URLSearchParams(location.search).get('contact') === '0' ? 0 : 4.5;
/** ...and is let go only past CONTACT_OUT, so the swap back to a card happens well away from you, not at your elbow. */
const CONTACT_OUT = 8;
/** Other presets: townsfolk past this many metres are drawn as cards (citydense.ts stand-ins). */
const CROWD_FAR = 34; // beyond the 30 m everyone must stay drawn within (tools/crowd_smoke.py), from a camera a few metres behind you
/** Phones: props smaller than SMALL_PROP metres across (as a radius) are not drawn past SMALL_FAR metres. */
const SMALL_PROP = 0.45, SMALL_FAR = 24;
/** Props further than this from the camera (to their stretch of street) are drawn with their light build. */
const PROP_NEAR = 14;
const PROP_HIDE = new THREE.MeshBasicMaterial({ visible: false });
const SHADOW_FAR0 = CHAR_BUDGET.shadowFar, CROWD_LOD0 = CHAR_BUDGET.crowdLodFar;

export interface CityPerson { id: string; fig: Character; pos: THREE.Vector3; yaw: number; pose: CrewPose; phase: number; walk?: { z0: number; z1: number; dir: number; speed: number; pause?: number; home?: number; shop?: { x: number; z: number; t: number; stage: 'in' | 'inside' | 'out' }; nextShop?: number }; met?: boolean; greet?: number }

// ---------- small makers ----------
let seed = 1234567;
const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)];

function canvasTex(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  fitCanvasText(c.getContext('2d')!, draw);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}
/**
 * Phones: every canvas texture of a million pixels or more (the sign, shopfront and awning atlases, the facades) is
 * redrawn at half its width and height, a quarter of the memory, in the page and on the GPU. Nothing redraws these
 * canvases after the city is built. A canvas shared by several textures is halved once. Returns the bytes saved.
 */
function halveCanvases(root: THREE.Object3D, minPx = 1 << 20) {
  const seen = new Set<THREE.Texture>(), made = new Map<HTMLCanvasElement, HTMLCanvasElement>(); let saved = 0;
  root.traverse((o) => {
    const m = (o as THREE.Mesh).material; if (!m) return;
    for (const x of Array.isArray(m) ? m : [m]) for (const v of Object.values(x as unknown as Record<string, unknown>)) {
      const t = v as THREE.Texture; if (!t?.isTexture || seen.has(t)) continue; seen.add(t);
      const c = t.image as HTMLCanvasElement; if (typeof HTMLCanvasElement === 'undefined' || !(c instanceof HTMLCanvasElement) || c.width * c.height < minPx) continue;
      let h = made.get(c);
      if (!h) {
        h = document.createElement('canvas'); h.width = Math.max(1, c.width >> 1); h.height = Math.max(1, c.height >> 1);
        const g = h.getContext('2d')!; g.imageSmoothingQuality = 'high'; g.drawImage(c, 0, 0, h.width, h.height);
        made.set(c, h); saved += (c.width * c.height - h.width * h.height) * 4;
      }
      t.image = h; t.needsUpdate = true;
    }
  });
  for (const c of made.keys()) { c.width = c.height = 1; } // the full-size backing stores go
  return saved;
}
function shade(hex: string, k: number) { const c = new THREE.Color(hex); c.offsetHSL(0, 0, k); return `#${c.getHexString()}`; }
const sign = (text: string, bg: string, fg: string) => canvasTex(1024, 192, (g) => {
  const gr = g.createLinearGradient(0, 0, 0, 192); gr.addColorStop(0, bg); gr.addColorStop(1, shade(bg, -0.2));
  g.fillStyle = gr; g.fillRect(0, 0, 1024, 192);
  g.strokeStyle = fg; g.lineWidth = 8; g.strokeRect(14, 14, 996, 164);
  g.fillStyle = fg; g.font = '700 100px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.shadowColor = fg; g.shadowBlur = 16; g.fillText(text, 512, 100);
});
/** What you see through a shop window: a room, not a poster. A back wall in shadow, shelves of small goods under their own strip lights, hanging lamps, a counter, the floor running out to the glass. */
const shelves = (hue: number) => canvasTex(512, 256, (g) => {
  let sd = 9000 + hue * 31; const rnd = () => { sd = (sd * 16807) % 2147483647; return (sd - 1) / 2147483646; }; // its own dice: the city's stay as they were
  const wall = g.createLinearGradient(0, 0, 0, 256); wall.addColorStop(0, `hsl(${hue},22%,14%)`); wall.addColorStop(1, `hsl(${hue},18%,8%)`);
  g.fillStyle = wall; g.fillRect(0, 0, 512, 256);
  // the side walls and the floor, drawn in to a vanishing point: depth
  g.fillStyle = `hsl(${hue},16%,11%)`; g.beginPath(); g.moveTo(0, 0); g.lineTo(70, 26); g.lineTo(70, 196); g.lineTo(0, 256); g.fill();
  g.beginPath(); g.moveTo(512, 0); g.lineTo(442, 26); g.lineTo(442, 196); g.lineTo(512, 256); g.fill();
  const fl = g.createLinearGradient(0, 196, 0, 256); fl.addColorStop(0, 'rgb(46,38,32)'); fl.addColorStop(1, 'rgb(92,78,64)');
  g.fillStyle = fl; g.beginPath(); g.moveTo(70, 196); g.lineTo(442, 196); g.lineTo(512, 256); g.lineTo(0, 256); g.fill();
  for (let r = 0; r < 3; r++) {
    const y = 58 + r * 44;
    // a strip light under each shelf, and what it lights
    const lg = g.createLinearGradient(0, y - 34, 0, y + 4); lg.addColorStop(0, 'rgba(255,226,180,.34)'); lg.addColorStop(1, 'rgba(255,226,180,0)');
    g.fillStyle = lg; g.fillRect(78, y - 34, 356, 38);
    for (let x = 82; x < 428; ) {
      const w = 5 + rnd() * 11, h = 12 + rnd() * 18;
      g.fillStyle = `hsl(${(hue + rnd() * 90 - 20 + 360) % 360},${28 + rnd() * 30}%,${30 + rnd() * 26}%)`; g.fillRect(x, y - h, w - 1.5, h);
      g.fillStyle = 'rgba(255,255,255,.14)'; g.fillRect(x, y - h, 1.2, h);
      x += w + (rnd() < 0.12 ? 8 : 0);
    }
    g.fillStyle = 'rgb(58,42,30)'; g.fillRect(74, y, 364, 5); g.fillStyle = 'rgba(0,0,0,.5)'; g.fillRect(74, y + 5, 364, 6);
  }
  // the counter, a till, someone's stool
  g.fillStyle = 'rgb(74,52,36)'; g.fillRect(110, 190, 250, 34); g.fillStyle = 'rgb(104,76,52)'; g.fillRect(104, 184, 262, 8);
  g.fillStyle = 'rgb(28,30,36)'; g.fillRect(300, 164, 36, 20); g.fillStyle = `hsl(${(hue + 180) % 360},60%,62%)`; g.fillRect(304, 168, 28, 9);
  // two hanging lamps and their glow
  for (const lx of [176, 336]) {
    g.strokeStyle = 'rgb(20,20,22)'; g.lineWidth = 2; g.beginPath(); g.moveTo(lx, 0); g.lineTo(lx, 30); g.stroke();
    const gl = g.createRadialGradient(lx, 36, 2, lx, 36, 120); gl.addColorStop(0, 'rgba(255,224,170,.85)'); gl.addColorStop(0.12, 'rgba(255,214,150,.35)'); gl.addColorStop(1, 'rgba(255,214,150,0)');
    g.fillStyle = gl; g.fillRect(lx - 130, 0, 260, 200);
    g.fillStyle = 'rgb(255,240,214)'; g.beginPath(); g.ellipse(lx, 36, 9, 6, 0, 0, 7); g.fill();
  }
  const vg = g.createRadialGradient(256, 120, 120, 256, 120, 330); vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,0,.55)');
  g.fillStyle = vg; g.fillRect(0, 0, 512, 256);
});
const stripes = (a: string, b: string) => { const t = canvasTex(256, 64, (g) => { for (let i = 0; i < 8; i++) { g.fillStyle = i % 2 ? a : b; g.fillRect(i * 32, 0, 32, 64); } }); t.wrapS = t.wrapT = THREE.RepeatWrapping; return t; };
/** A box whose uvs are in metres / tile, so a texture keeps one scale on every wall. */
function boxGeo(w: number, h: number, d: number, tile = 3) {
  const g = new THREE.BoxGeometry(w, h, d), uv = g.attributes.uv as THREE.BufferAttribute;
  const dims: [number, number][] = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  for (let f = 0; f < 6; f++) for (let i = 0; i < 4; i++) { const k = f * 4 + i; uv.setXY(k, uv.getX(k) * dims[f][0] / tile, uv.getY(k) * dims[f][1] / tile); }
  return g;
}

/**
 * Canvases of one width stacked into one texture, so the signs, shop windows and awnings that used them are one
 * material (and merge per stretch of street) instead of one each. `tile` points a geometry's uvs at one of them;
 * `flat` puts v at the tile's middle, for patterns that only change across (the stripes).
 */
function stack(cs: HTMLCanvasElement[]) {
  const w = cs[0].width, H = cs.reduce((a, c) => a + c.height, 0);
  const t = canvasTex(w, H, (g) => { let y = 0; for (const c of cs) { g.drawImage(c, 0, y); y += c.height; } });
  const rows: [number, number][] = []; let y = 0;
  // the canvas is flipped on upload: its first rows are the top of the texture
  for (const c of cs) { rows.push([1 - (y + c.height) / H, 1 - y / H]); y += c.height; }
  const tile = <G extends THREE.BufferGeometry>(g: G, i: number, flat = false) => {
    const uv = g.attributes.uv as THREE.BufferAttribute, [v0, v1] = rows[i], us = cs[i].width / w;
    for (let k = 0; k < uv.count; k++) uv.setXY(k, uv.getX(k) * us, flat ? (v0 + v1) / 2 : v0 + uv.getY(k) * (v1 - v0));
    return g;
  };
  return { t, tile };
}
const canvasOf = (t: THREE.Texture) => t.image as HTMLCanvasElement;
/** Mum on a video call: the tablet's screen (painted, no photo): her face, a scarf, the kitchen behind her, the call's bar. */
function mumScreen(label: (k: string) => string) {
  return canvasTex(384, 262, (g) => {
    const bg = g.createLinearGradient(0, 0, 0, 262); bg.addColorStop(0, '#f2d7a8'); bg.addColorStop(1, '#c98f5e'); g.fillStyle = bg; g.fillRect(0, 0, 384, 262);
    g.fillStyle = 'rgba(255,255,255,.35)'; g.fillRect(250, 20, 90, 110); g.fillStyle = 'rgba(90,60,40,.25)'; g.fillRect(30, 150, 80, 60);
    // her: shoulders in a teal kurta, a face, dark hair in a bun, small earrings, a smile
    g.fillStyle = '#1e7a72'; g.beginPath(); g.ellipse(192, 262, 120, 74, 0, Math.PI, 2 * Math.PI); g.fill();
    g.fillStyle = '#b97f55'; g.fillRect(176, 160, 32, 30);
    g.fillStyle = '#c68b60'; g.beginPath(); g.ellipse(192, 122, 46, 56, 0, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#2a1a14'; g.beginPath(); g.ellipse(192, 82, 50, 30, 0, Math.PI, 2 * Math.PI); g.fill(); g.beginPath(); g.arc(192, 52, 20, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#2a1a14'; g.fillRect(170, 112, 14, 4); g.fillRect(200, 112, 14, 4);
    g.strokeStyle = '#7a3b2e'; g.lineWidth = 4; g.beginPath(); g.arc(192, 140, 14, 0.2, Math.PI - 0.2); g.stroke();
    g.fillStyle = '#e8c27a'; g.beginPath(); g.arc(146, 130, 4, 0, 7); g.arc(238, 130, 4, 0, 7); g.fill();
    g.fillStyle = 'rgba(0,0,0,.55)'; g.fillRect(0, 0, 384, 34); g.fillStyle = '#ffffff'; g.font = '600 20px Barlow, "Noto Sans Devanagari", "Noto Nastaliq Urdu", sans-serif'; g.fillText(label('city.call.mum'), 12, 24, 300);
    g.fillStyle = '#ff4d4d'; g.beginPath(); g.arc(362, 17, 7, 0, 7); g.fill();
    g.fillStyle = '#2a2d33'; g.fillRect(300, 196, 70, 54); g.fillStyle = '#9a6b4a'; g.fillRect(318, 206, 34, 40); // his own picture, small, in the corner
  });
}

/** Shops on the bazaar: name, side (-1 west, 1 east), z, sign colours. The names are parodies on purpose. */
export const SHOPS: { id: string; name: string; side: number; z: number; bg: string; fg: string; hue: number }[] = [
  // (z 43.4: at 44 its building, cut short by the side street at 34, ended 3 m past it and shopAt() built no front at all:
  // the phone job stood at a bare wall; 2026-11-26)
  { id: 'capple', name: 'Capple Store', side: 1, z: 43.4, bg: '#f4f4f6', fg: '#202024', hue: 210 },
  { id: 'lamazon', name: 'Lamazon Orbit', side: -1, z: 30, bg: '#232f3e', fg: '#ff9900', hue: 30 },
  { id: 'chai', name: 'Chai Cosmos', side: 1, z: 14, bg: '#7a2e12', fg: '#ffd27a', hue: 20 },
  { id: 'biryani', name: 'Biryani Supernova', side: -1, z: 0, bg: '#1d6b3a', fg: '#fff3c4', hue: 45 },
  { id: 'dawai', name: 'Dawai Dome', side: 1, z: -16, bg: '#e8f6f2', fg: '#0d7a5f', hue: 160 },
  { id: 'mehndi', name: 'Pixel Mehndi', side: -1, z: -30, bg: '#5a1f6e', fg: '#ffb6e6', hue: 300 },
];

const SHOP_ROOM_COUNTER = 4.9; // (SHOP_ROOM.counter: the lists below are read before SHOP_ROOM is)
/** The player's list, top to bottom. `label` keys live in the i18n files under `city.task.*`. */
const TASKS: { id: string; x: number; z: number; r?: number; need?: string[] }[] = [
  // (each at the spot you stand to do it, in front of the thing it is done to: the jobs below. 2026-11-29, the owner: "the
  // tasks in the city are very improper: randomly on a wall the task is being done". The parcel was done at Lamazon's
  // wall, the tram door's and the ring's hands went to where he stood, the paratha's plate was inside the table top)
  { id: 'paratha', x: 10.78, z: 62.44 }, // at the kitchen counter, the plate in front of him, Mum's tablet beside it
  { id: 'pack', x: 12.66, z: 62.44, need: ['paratha'] }, // further along the counter, the jacket and the open bag on it
  { id: 'phone', x: FRONT + SHOP_ROOM_COUNTER + 0.1 - 0.36, z: 43.03, r: 1.6, need: ['pack'] }, // at the counter in the phone shop, facing the clerk (it was at the door, x 8.4)
  { id: 'parcel', x: -(FRONT + 7 - 0.45 - 0.38), z: 30.0, r: 1.6, need: ['phone'] }, // in Lamazon Orbit, at the lockers on its back wall
  { id: 'chai', x: 7.32, z: 12.56, need: ['parcel'] }, // at the chai stall's table, Skyvra across it
  { id: 'tram', x: -3.86, z: -28.9, need: ['chai'] }, // on the kerb at the tram's door (TRAM_Z + 2.9)
  { id: 'ring', x: 0.2, z: -41.33, r: 2.2, need: ['tram'] }, // at the fountain's rim, the ring caught on it
  { id: 'gate', x: 0, z: -72, r: 4, need: ['ring'] },
];

/** The shop you walk into: the phone shop. Its room runs `depth` m back from the building line, `half` m either side
 *  of the shop's middle, `height` m high; the doorway is `door` (m from the middle, along the street); the counter
 *  runs across the room `counter` m in, and the clerk stands behind it. */
const SHOP_ROOM = { id: 'capple', depth: 7, half: 2.9, height: 3.3, door: [0.6, 2.4] as [number, number], counter: SHOP_ROOM_COUNTER };
/** The shops you can walk into (2026-11-29, the owner: "only one shop is where we can go inside"): each a room behind its
 *  own front, dressed for what it sells (shopRoom below). The rest of the six are shut: shutter down, a sign on it. */
export const ROOMS = new Set(['capple', 'lamazon', 'chai', 'dawai', 'biryani']);
const CLOSED = new Set(['mehndi']);
/** Is (x, z) inside one of the shop rooms? */
export const roomOf = (x: number, z: number) => SHOPS.find((s) => ROOMS.has(s.id) && x * s.side > FRONT && x * s.side < FRONT + SHOP_ROOM.depth && Math.abs(z - s.z) < SHOP_ROOM.half) ?? null;
/** Where the five are, and what they're doing when you get there. */
const FRIENDS: { id: CrewId; x: number; z: number; yaw: number; pose: CrewPose }[] = [
  { id: 'strong', x: -6.6, z: 2.5, yaw: Math.PI / 2, pose: 'idle' },
  { id: 'medic', x: 7.4, z: -14, yaw: -Math.PI / 2, pose: 'idle' },
  { id: 'explorer', x: 6.1, z: 13.95, yaw: 2.3, pose: 'write' }, // across the chai stall's table from where you stand to settle up, her ledger out (she stood 5 m up the street, writing at nothing)
  { id: 'builder', x: -4.7, z: -30.6, yaw: Math.PI / 2, pose: 'idle' }, // on the kerb (at x -4.05 he stood in the road: the detector's "walker in a lane") just past the tram's door (you come from the north: he is in front of you, not between you and the camera), out of the walkers' way
  { id: 'social', x: -7.3, z: -41, yaw: 0.3, pose: 'selfie' }, // on the pavement, back from the kerb: at x -5.4 she stood in the walking line south of the tram and filled the corner of the view as you passed
];

/** Townsfolk standing: where, and the one line each gives you (`city.npc.*`). */
const FOLK: { id: string; x: number; z: number; yaw: number; pose: CrewPose; lineage: PlayerLook['lineage'] }[] = [
  { id: 'chaiwala', x: 8.4, z: 11.6, yaw: -Math.PI / 2, pose: 'idle', lineage: 'ortek' },
  { id: 'aunty', x: -7.6, z: -28, yaw: Math.PI / 2, pose: 'idle', lineage: 'sirelle' },
  { id: 'clerk', x: FRONT + SHOP_ROOM_COUNTER + 0.95, z: 43.2, yaw: -Math.PI / 2, pose: 'idle', lineage: 'vael' }, // behind the counter, facing the door (was on the pavement at x 8.9)
  { id: 'driver', x: 4.7, z: 22, yaw: -Math.PI / 2, pose: 'idle', lineage: 'korrath' }, // on the kerb by the taxis, not in the road
  { id: 'kid1', x: -6.2, z: -58.5, yaw: 0.4, pose: 'idle', lineage: 'tarnkin' }, // the two by the gate on the pavements: in the road (x -1, 2) one stood at the edge of the gate's hero view
  { id: 'kid2', x: 6.4, z: -61, yaw: -2.6, pose: 'idle', lineage: 'ulari' },
  { id: 'queue1', x: -6.6, z: 4.2, yaw: Math.PI / 2, pose: 'idle', lineage: 'tarnkin' },
  { id: 'queue2', x: -6.6, z: 5.9, yaw: Math.PI / 2, pose: 'idle', lineage: 'vael' },
  { id: 'pharma', x: FRONT + SHOP_ROOM_COUNTER + 0.95, z: -16.4, yaw: -Math.PI / 2, pose: 'idle', lineage: 'ulari' }, // behind Dawai Dome's counter (was on the pavement outside it)
  { id: 'tourist', x: 5.5, z: -36, yaw: 2.2, pose: 'selfie', lineage: 'sirelle' },
];

/** The bazaar's cars: their lanes (x either side of the middle line), the turning circle at the top of the square
 *  (its middle at z LOOP_S) and the one in front of the flat (LOOP_N), and their radius. South of LOOP_S - LOOP_R - 2
 *  the street is the square: paved over, bollards across, no cars. */
export const CAR_LANE = 1.5, LOOP_S = -16.5, LOOP_N = 70.5, LOOP_R = 2.4, SQUARE_Z = -22; // (a car 4.7 m long round a 2.4 m circle sweeps 4.3 m out: inside the kerbs, short of the bollards) // (SQUARE_Z on the ground's 2 m rows)
/** The loop the cars drive, as points every 0.25 m: down the west lane (x -CAR_LANE, heading -z), out to the circle,
 *  round it under the square's bollards, up the east lane, round in front of the flat. `at(s, out)` puts a car s metres
 *  along it (x, z, yaw: yaw 0 heads +z); `pace(s)` is 1 on the straights, a walking pace round the circles. */
export function carLoop() {
  const pts: [number, number][] = [], shift = 5;
  const ease = (k: number) => k * k * (3 - 2 * k);
  // down the west lane, easing out to the circle's radius over the last `shift` metres
  for (let z = LOOP_N; z > LOOP_S; z -= 0.25) { const k = z < LOOP_S + shift ? ease((LOOP_S + shift - z) / shift) : z > LOOP_N - shift ? ease((z - (LOOP_N - shift)) / shift) : 0; pts.push([-(CAR_LANE + (LOOP_R - CAR_LANE) * k), z]); }
  for (let a = 0; a < Math.PI; a += 0.25 / LOOP_R) pts.push([-LOOP_R * Math.cos(a), LOOP_S - LOOP_R * Math.sin(a)]);
  for (let z = LOOP_S; z < LOOP_N; z += 0.25) { const k = z < LOOP_S + shift ? ease((LOOP_S + shift - z) / shift) : z > LOOP_N - shift ? ease((z - (LOOP_N - shift)) / shift) : 0; pts.push([CAR_LANE + (LOOP_R - CAR_LANE) * k, z]); }
  for (let a = 0; a < Math.PI; a += 0.25 / LOOP_R) pts.push([LOOP_R * Math.cos(a), LOOP_N + LOOP_R * Math.sin(a)]);
  const S: number[] = [0];
  for (let i = 1; i <= pts.length; i++) { const [ax, az] = pts[i - 1], [bx, bz] = pts[i % pts.length]; S.push(S[i - 1] + Math.hypot(bx - ax, bz - az)); }
  const length = S[pts.length];
  const find = (s: number) => { s = ((s % length) + length) % length; let lo = 0, hi = pts.length; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (S[m] <= s) lo = m; else hi = m; } return { i: lo, k: (s - S[lo]) / Math.max(1e-6, S[lo + 1] - S[lo]) }; };
  return {
    length, pts,
    at(s: number, o: { x: number; z: number; yaw: number; v: number }) {
      const { i, k } = find(s), [ax, az] = pts[i], [bx, bz] = pts[(i + 1) % pts.length];
      o.x = ax + (bx - ax) * k; o.z = az + (bz - az) * k;
      // the heading from a little behind to a little ahead, so the body turns smoothly round the circle
      const b = find(s - 1.2), f = find(s + 1.2), [px, pz] = pts[b.i], [nx, nz] = pts[f.i];
      o.yaw = Math.atan2(nx - px, nz - pz); o.v = Math.cos(o.yaw) >= 0 ? 1 : -1;
      return o;
    },
    pace(s: number) { const { i } = find(s), [x, z] = pts[i]; const d = Math.max(z - (LOOP_N - 6), LOOP_S + 6 - z); return d > 0 ? Math.max(0.35, 1 - d / 9) : Math.abs(x) > CAR_LANE + 0.05 ? 0.7 : 1; },
  };
}

const TMP_C = new THREE.Color();
/** `?probe=1`: the reflection probe (probe.ts). Off by default: on the GPU its first rounds white the picture out, and until that is found the sky alone lights the city. */
const NOPROBE = typeof location === 'undefined' || !new URLSearchParams(location.search).has('probe');
const CELL = 26, UP = new THREE.Vector3(0, 1, 0), TMP_M = new THREE.Matrix4(), TMP_V = new THREE.Vector3();
/** A stretch of street on one side: small enough that what is off screen is still culled. */
const cellOf = (x: number, z: number, size = CELL) => `${Math.floor(z / size)}:${x < -4 ? -1 : x > 4 ? 1 : 0}`;

/** Is this part of someone's body (their kit, their name tag)? */
const inBody = (o: THREE.Object3D) => { for (let p: THREE.Object3D | null = o; p; p = p.parent) if (p.userData.isCharacter) return true; return false; };

/**
 * The street is built from hundreds of separate boxes, planes, signs and lights, a draw call each (and another in the
 * shadow pass). Whatever never moves, hides or changes colour (tried by running the city's own animations a few times
 * first: `watchChanges`) is merged per material and shadow flags: on the street itself one mesh per stretch of street
 * and side (12 m, 39 m on phones, where draw calls cost far more than drawing a little off screen), and inside the
 * groups (ships, platforms, holograms) one per group. Materials that look the same are shared first. `keep` is what
 * changes later for other reasons (tasks, the city's own update).
 */
function mergeStatic(scene: THREE.Scene, keep: Set<THREE.Object3D>, cellM: number, animate: (t: number) => void, phone = false) {
  const watch = watchChanges(scene);
  for (const t of [1.3, 4.7, 9.1, 23.5]) animate(t);
  const { moved, recoloured } = watch.changed();
  // every little canvas (shop shelves, signs, posters, banners) on to shared atlases, so their meshes can merge too
  atlasCanvases(scene, (o, m) => !moved.has(o) && !keep.has(o) && !o.userData.keep && !o.name && !recoloured.has(m) && !inBody(o), 4096, phone);
  // groups that never move (a terminal's parts, a shelter, a platform) give their meshes to the old town itself, where
  // they merge with everything else of their material instead of being a draw or three per group
  const still = (o: THREE.Object3D): boolean => !moved.has(o) && !keep.has(o) && !o.userData.keep && !o.userData.isCharacter && !(o as THREE.Light).isLight && o.children.every(still);
  const INV = new THREE.Matrix4(), REL = new THREE.Matrix4();
  for (const root of scene.children.filter((c) => c.userData.cells)) {
    root.updateMatrixWorld(true); INV.copy(root.matrixWorld).invert();
    for (const g of [...root.children]) {
      if (g.type !== 'Group' || !still(g)) continue;
      const list: THREE.Object3D[] = [];
      g.traverse((o) => { if ((o as THREE.Mesh).isMesh || (o as THREE.Line).isLine || (o as THREE.Sprite).isSprite) list.push(o); });
      for (const o of list) { REL.multiplyMatrices(INV, o.matrixWorld); root.add(o); REL.decompose(o.position, o.quaternion, o.scale); o.updateMatrix(); }
      root.remove(g);
    }
  }
  // phones: nothing splits a merge but the material. The shadow is static there (drawn once in a while), so everything
  // solid may cast it; and one stretch holds the whole street
  const classes = new Map<string, THREE.MeshBasicMaterial>();
  if (phone) scene.traverse((o) => {
    const m = o as THREE.Mesh, mat = m.material as THREE.Material | undefined;
    if (!m.isMesh || !mat || Array.isArray(mat) || (m as THREE.InstancedMesh).isInstancedMesh || moved.has(o) || keep.has(o) || o.userData.keep || o.name || inBody(o) || o.userData.ground === true) return;
    m.castShadow = !mat.transparent && mat.type === 'MeshStandardMaterial'; m.receiveShadow = true; m.userData = { ground: false };
    // plain unlit colours (glows, lines, panels of light) and plain glass: whatever their colour and opacity, one
    // material per way of blending, the colour and the opacity per vertex. They were sixty materials, a draw each.
    const b = mat as THREE.MeshBasicMaterial;
    const plain = (mat.type === 'MeshBasicMaterial' || (mat.type === 'MeshStandardMaterial' && mat.transparent)) && !b.map && !b.alphaMap && !recoloured.has(mat)
      && mat.onBeforeCompile === THREE.Material.prototype.onBeforeCompile && !m.geometry.attributes.color && !b.vertexColors && !Object.keys(m.geometry.morphAttributes).length;
    if (!plain) return;
    const key = [mat.blending, mat.transparent, mat.depthWrite, mat.side, mat.polygonOffset ? mat.polygonOffsetFactor : 0, mat.toneMapped, b.fog].join('|');
    let cls = classes.get(key);
    if (!cls) {
      cls = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: mat.transparent, blending: mat.blending, depthWrite: mat.depthWrite, side: mat.side, toneMapped: mat.toneMapped, fog: b.fog,
        polygonOffset: mat.polygonOffset, polygonOffsetFactor: mat.polygonOffsetFactor, polygonOffsetUnits: mat.polygonOffsetUnits });
      classes.set(key, cls);
    }
    let g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
    for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
    if (!g.attributes.normal) g.computeVertexNormals();
    const n = g.attributes.position.count, col = new Float32Array(n * 4), c = b.color, a = mat.transparent ? mat.opacity : 1;
    for (let i = 0; i < n; i++) { col[i * 4] = c.r; col[i * 4 + 1] = c.g; col[i * 4 + 2] = c.b; col[i * 4 + 3] = a; }
    g.setAttribute('color', new THREE.BufferAttribute(col, 4));
    m.geometry = g; m.material = cls; m.castShadow = false;
  });
  const side = (x: number) => (phone ? 0 : x < -4 ? -1 : x > 4 ? 1 : 0);
  const shared = (m: THREE.Material) => !recoloured.has(m);
  const visit = (o: THREE.Object3D) => {
    if ((o as THREE.Bone).isBone || o.userData.isCharacter) return;
    for (const c of [...o.children]) {
      if (moved.has(c) || keep.has(c)) c.userData.keep = true;
      visit(c);
    }
    mergeChildren(o, { shared, tint: true, pbr: true, anyBlend: phone, cell: o === scene || o.userData.cells ? (c) => (phone ? '' : `${Math.floor(c.z / cellM)}:${side(c.x)}`) : undefined });
  };
  visit(scene);
  for (const c of keep) delete c.userData.keep;
  for (const c of moved) delete c.userData.keep;
  // what never moves keeps its local matrix: three.js then skips recomposing it every frame (a tenth of a phone's
  // frame went to matrices). A moving parent still carries them along.
  const freeze = (o: THREE.Object3D) => {
    if ((o as THREE.Bone).isBone || o.userData.isCharacter) return;
    if (!moved.has(o) && !keep.has(o)) { o.updateMatrix(); o.matrixAutoUpdate = false; }
    for (const c of o.children) freeze(c);
  };
  for (const c of scene.children) freeze(c);
  return { moved, recoloured };
}

/**
 * Makes a container refresh only the children that can move (anything not frozen by mergeStatic, and every body);
 * the rest keep the world matrix they were given. The list is rebuilt whenever a child is added or removed, after one
 * full pass. A hidden container refreshes nothing.
 */
function skipStatic(g: THREE.Object3D) {
  const base = THREE.Object3D.prototype.updateMatrixWorld;
  const live = (o: THREE.Object3D): boolean => o.matrixAutoUpdate || !!o.userData.isCharacter || o.children.some(live);
  let n = -1, dyn: THREE.Object3D[] = [];
  g.updateMatrixWorld = function (force?: boolean) {
    if (!g.visible) return;
    if (n !== g.children.length) { base.call(g, true); n = g.children.length; dyn = g.children.filter(live); return; }
    for (const c of dyn) c.updateMatrixWorld(force);
  };
}

/**
 * From inside the flat the street is only seen through its door and its window. While the camera is in there, whatever
 * outside neither opening shows is taken off the camera's layer (it still casts its shadow: the sun's shadow camera
 * sees layer 1 too). The view out of the flat drew most of the street through the walls.
 */
function flatPortals(scene: THREE.Scene, room: THREE.Box3, x: number, openings: [number, number, number, number][], skip: (o: THREE.Object3D) => boolean, count: () => number = () => scene.children.length) {
  let cands: { o: THREE.Object3D; box: THREE.Box3 }[] = [], seenN = -1, hidden = false;
  const collect = () => {
    cands = [];
    const visit = (o: THREE.Object3D) => {
      if (skip(o)) return;
      const m = o as THREE.Mesh;
      if ((m.isMesh || (o as THREE.Sprite).isSprite || (o as THREE.Line).isLine || (o as THREE.Points).isPoints) && m.geometry) {
        const box = new THREE.Box3().setFromObject(o, false);
        if (!box.isEmpty() && !room.intersectsBox(box)) cands.push({ o, box }); // the flat's own walls and floor always draw
      }
      for (const c of o.children) visit(c);
    };
    visit(scene); seenN = count();
  };
  const planes = [0, 1, 2, 3, 4].map(() => new THREE.Plane()), P = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const inside = (b: THREE.Box3) => planes.every((p) => p.distanceToPoint(new THREE.Vector3(p.normal.x > 0 ? b.max.x : b.min.x, p.normal.y > 0 ? b.max.y : b.min.y, p.normal.z > 0 ? b.max.z : b.min.z)) >= 0);
  return (cam: THREE.Camera) => {
    const c = cam.position;
    // a piece a batch draws (core/ibatch.ts) is left out of the batch's camera pass instead of moved to layer 1
    const put = (o: THREE.Object3D, on: boolean) => { const bh = o.userData.batchHide as ((h: boolean) => void) | undefined; if (bh) bh(!on); else o.layers.set(on ? 0 : 1); };
    if (!room.containsPoint(c)) { if (hidden) { for (const k of cands) put(k.o, true); hidden = false; } return; }
    if (seenN !== count()) { if (hidden) for (const k of cands) put(k.o, true); collect(); }
    const show = new Set<THREE.Object3D>();
    for (const [z0, z1, y0, y1] of openings) {
      P[0].set(x, y0, z0); P[1].set(x, y1, z0); P[2].set(x, y1, z1); P[3].set(x, y0, z1);
      for (let i = 0; i < 4; i++) planes[i].setFromCoplanarPoints(c, P[i], P[(i + 1) % 4]);
      planes[4].setFromCoplanarPoints(P[0], P[1], P[2]);
      // a point out in the street on the line through the opening's middle is inside all five: face them towards it
      const Q = new THREE.Vector3(x, (y0 + y1) / 2, (z0 + z1) / 2).multiplyScalar(2).sub(c);
      for (const p of planes) if (p.distanceToPoint(Q) < 0) p.negate();
      for (const k of cands) if (!show.has(k.o) && inside(k.box)) show.add(k.o);
    }
    for (const k of cands) put(k.o, show.has(k.o));
    hidden = true;
  };
}

// ---------- models (CC0, Poly Haven, packed by tools/fetch_city.py) ----------
const gl = new GLTFLoader(); gl.setMeshoptDecoder(MeshoptDecoder);
const modelCache = new Map<string, Promise<THREE.Object3D>>(), modelDone = new Map<string, THREE.Object3D>();
/** Frees what only the props' model cache holds (textures no material under `keep` uses) and empties the cache. */
function releaseModels(keep: THREE.Object3D) {
  const used = new Set<THREE.Texture>();
  const texOf = (m: THREE.Material) => Object.values(m as unknown as Record<string, unknown>).filter((v): v is THREE.Texture => !!(v as THREE.Texture)?.isTexture);
  keep.traverse((o) => { const mt = (o as THREE.Mesh).material; for (const m of Array.isArray(mt) ? mt : mt ? [mt] : []) for (const t of texOf(m)) used.add(t); });
  let n = 0;
  for (const root of modelDone.values()) root.traverse((o) => {
    const mt = (o as THREE.Mesh).material;
    for (const m of Array.isArray(mt) ? mt : mt ? [mt] : []) for (const t of texOf(m)) {
      if (used.has(t)) continue;
      t.dispose(); const im = t.image as { close?: () => void } | null; if (im && typeof im.close === 'function') im.close();
      t.image = null; n++;
    }
  });
  modelCache.clear(); modelDone.clear();
  MODEL_RELEASE.textures += n;
}
export const MODEL_RELEASE = { textures: 0 };
/** What the props' model cache holds (memory reports: __bs.memOwners). */
export const modelCacheNow = () => [...modelDone.values()];
function model(name: string) {
  let p = modelCache.get(name);
  if (!p) {
    p = gl.loadAsync(`${import.meta.env.BASE_URL}models/city/${name}.glb`).then((g) => {
      g.scene.traverse((o) => {
        const m = o as THREE.Mesh; if (!m.isMesh) return;
        m.castShadow = true; m.receiveShadow = true;
        // glass with transmission (the wall clock's face) made three draw the whole opaque scene a second time, into its
        // transmission buffer, every frame it was in view: a third of Ultra's render time in the bazaar. Plain see-through
        // glass instead (it is a few centimetres across)
        const pm = m.material as THREE.MeshPhysicalMaterial;
        if (pm.isMeshPhysicalMaterial && pm.transmission > 0) {
          pm.opacity = Math.min(pm.opacity, 0.25 + 0.5 * (1 - pm.transmission)); pm.transparent = true; pm.depthWrite = false; pm.transmission = 0;
          m.castShadow = false;
        }
      });
      modelDone.set(name, g.scene);
      return g.scene;
    });
    modelCache.set(name, p);
  }
  return p;
}

export function buildCity(label: (k: string) => string, detail = 1): AwayStage & { bind(b: StageBody): void; people: CityPerson[]; mapLayer: import('../../ui/minimap').MapLayer; drawnAs(id: string): string; readonly perfState: Record<string, unknown>; crowdState(): { near: number; bodies: number; lost: number; room?: number }; trafficState(): unknown; pedProbe(): unknown; boardingCheck(): unknown; linerDesign(): string[] | null; takeoffClearance(): unknown; takeoffMap(x: number, z: number, span?: number, G?: number): unknown; blocksAt(x: number, z: number, r?: number): unknown; layout(): unknown; inWall(x: number, y: number, z: number, m?: number): unknown } {
  seed = 1234567; // the same city every time
  const rich = detail >= 1; // phones get fewer props, people and lights
  const scene = new THREE.Scene();
  const HAZE = new THREE.Color(0x4a4468);
  scene.fog = new THREE.Fog(HAZE, 45, 300); // blue-hour haze: the far city fades to violet
  const blocks: THREE.Box3[] = [];
  /** Roofs over where you walk (awnings, canopies, the tram shelter): the follow camera stays under them (ceiling). */
  const covers: THREE.Box3[] = [];
  const cover = (o: THREE.Object3D) => { o.updateWorldMatrix(true, false); covers.push(new THREE.Box3().setFromObject(o)); };
  // what the preset can afford: 0 phones, 1 Web, 2 Ultra and Cinematic
  const qn = Renderer.current?.quality.name ?? (rich ? 'ultra' : 'mobile');
  const tier = !rich ? 0 : qn === 'web' ? 1 : 2;
  // the old town (the bazaar, its side streets, the gate and the spaceport) is one group: it is not drawn, moved or
  // animated when the camera is out in the districts with a block of buildings between
  const oldTown = new THREE.Group(); oldTown.userData.cells = true; scene.add(oldTown);
  const add = <T extends THREE.Object3D>(o: T) => { oldTown.add(o); return o; };
  /** For what is seen from everywhere: the sky, the lights, the districts. */
  const top = <T extends THREE.Object3D>(o: T) => { scene.add(o); return o; };
  const solid = (m: THREE.Object3D) => { m.updateMatrixWorld(true); blocks.push(new THREE.Box3().setFromObject(m)); return m; };
  const box = (w: number, h: number, d: number, m: THREE.Material, x: number, y: number, z: number, tile = 3) => {
    const o = new THREE.Mesh(boxGeo(w, h, d, tile), m); o.position.set(x, y, z); o.castShadow = o.receiveShadow = true; return add(o);
  };
  // props are drawn as instances, one draw per model part per stretch of street: as separate clones the
  // shutters, chairs, crates and lamps cost a draw call each per pass (thousands a frame on a phone)
  const placed = new Map<string, { name: string; at: THREE.Matrix4[] }>();
  // phones: fruit, tea sets, baskets and the like are not drawn from further than SMALL_FAR (a few pixels each)
  type PropDraw = { visible: boolean; castShadow: boolean };
  const propCells: { c: THREE.Vector3; r: number; near: PropDraw[]; far: PropDraw | null; farSmall: PropDraw | null; always: PropDraw[]; lod: number; old: boolean }[] = [];
  let propTick = 0, crowdK = 0;
  const place = (name: string, x: number, y: number, z: number, yaw: number, scale = 1) => {
    const key = tier === 0 ? `${name}|${Math.floor(z / 78)}` : `${name}|${cellOf(x, z, CELL)}`; // phones: longer stretches, both sides of the street as one
    const e = placed.get(key) ?? placed.set(key, { name, at: [] }).get(key)!;
    e.at.push(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(UP, yaw), new THREE.Vector3(scale, scale, scale)));
  };

  // ---- sky: warm horizon to deep blue, the sun, and Taravel's ringed neighbour ----
  // the sky follows the camera (a city 650 m across), and its time of day is daycycle.ts's
  const skyMat = skyMaterial();
  const skyMesh = top(new THREE.Mesh(new THREE.SphereGeometry(1800, 32, 16), skyMat));
  const envSky = new THREE.Mesh(new THREE.SphereGeometry(40, 32, 16), skyMat); // the same sky, small enough for the light probe's camera
  // the renderer turns this sky into image-based light: shade reads as sky-lit, not black
  scene.userData.direct = tier === 0; scene.userData.skyForEnv = envSky; scene.userData.envIntensity = 1.2; scene.userData.ao = rich;
  const planet = top(new THREE.Sprite(new THREE.SpriteMaterial({ fog: false, depthWrite: false, transparent: true, opacity: 0.85, map: canvasTex(512, 512, (g) => {
    g.translate(256, 256); g.rotate(-0.35);
    g.strokeStyle = 'rgba(240,220,200,.45)'; g.lineWidth = 10; g.beginPath(); g.ellipse(0, 0, 230, 60, 0, Math.PI, 2 * Math.PI); g.stroke();
    const b = g.createRadialGradient(-30, -30, 10, 0, 0, 120); b.addColorStop(0, '#f6e8d6'); b.addColorStop(1, '#b7a2c6');
    g.fillStyle = b; g.beginPath(); g.arc(0, 0, 118, 0, Math.PI * 2); g.fill();
    g.strokeStyle = 'rgba(240,220,200,.6)'; g.beginPath(); g.ellipse(0, 0, 230, 60, 0, 0, Math.PI); g.stroke();
  }) })));
  planet.position.set(120, 150, -260); planet.scale.setScalar(150);

  // late afternoon: a low warm sun down the street, cool sky fill
  const hemi = top(new THREE.HemisphereLight(0x8a96d8, 0xb07a58, 1.35)); // the city's own glow: violet sky above, warm street light bouncing below // bounce off warm paving
  const sun = new THREE.DirectionalLight(0xff9a70, 1.4); // the last of the sun, a rim from the spaceport end: the city is the light now
  sun.position.set(-30, 30, -70); sun.castShadow = true;
  sun.shadow.mapSize.set(rich ? 2048 : 1024, rich ? 2048 : 1024); sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.03;
  const SHADOW_R = rich ? 46 : 28, SUN_OFF = new THREE.Vector3(-30, 30, -70), SHV = new THREE.Vector3(), SHC = new THREE.Vector3();
  Object.assign(sun.shadow.camera, { left: -SHADOW_R, right: SHADOW_R, top: SHADOW_R, bottom: -SHADOW_R, near: 1, far: 240 });
  sun.shadow.camera.updateProjectionMatrix();
  top(sun); top(sun.target);
  const stand: import('./citydense').StandIn[] = [];
  // nobody stands in the lens: a body (or card) within arm's reach of the camera, or on the line from the camera to
  // you, is not drawn until it has moved on
  const lens = { cx: 0, cz: 0, px: 0, pz: 0, on: false };
  // the camera's view this frame (set in update before anyone is placed): who may change how they are drawn (SWAP_FAR)
  const VIEW = new THREE.Frustum(), VIEW_M = new THREE.Matrix4(), VS = new THREE.Sphere(new THREE.Vector3(), 2.5), VIEW_C = new THREE.Vector3();
  let viewOn = false, cut = 0; const YOU_C = new THREE.Vector3(NaN, 0, 0);
  // and where it will be after it moves, if it moves as it did last frame (VIEW2): the frustum lagged a frame behind what is
  // drawn, so a body could change into a card at the edge of a turning view (a swap at 17 m in a Web clip)
  const VIEW2 = new THREE.Frustum(), CAM_P = new THREE.Matrix4(), CAM_D = new THREE.Matrix4(), CAM_F = new THREE.Vector3(), CAM_F0 = new THREE.Vector3(NaN, 0, 0);
  const setView = (cam: THREE.Camera) => {
    cam.updateMatrixWorld(); VIEW_M.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse); VIEW.setFromProjectionMatrix(VIEW_M);
    if (viewOn) { CAM_D.copy(CAM_P).invert().premultiply(cam.matrixWorld).multiply(cam.matrixWorld); VIEW_M.copy(CAM_D).invert().premultiply(cam.projectionMatrix); VIEW2.setFromProjectionMatrix(VIEW_M); }
    else VIEW2.copy(VIEW);
    CAM_P.copy(cam.matrixWorld);
    // a cut (a teleport, arriving, the camera jumping to another view): the view is new, so anyone may change how they
    // are drawn for a couple of frames (the player's jump counts too: the follow camera may glide after a teleport, a
    // few metres a frame). The camera pulled in by a wall or a body looks the same way: not a cut (it let a walker in
    // view change between a card and a body)
    const jumped = !!you && Number.isFinite(YOU_C.x) && Math.hypot(you.position.x - YOU_C.x, you.position.z - YOU_C.z) > 3;
    cam.getWorldDirection(CAM_F); const turned = !Number.isFinite(CAM_F0.x) || CAM_F.dot(CAM_F0) < 0.8; CAM_F0.copy(CAM_F);
    cut = !viewOn || jumped || (VIEW_C.distanceTo(cam.position) > 3 && turned) ? 20 : Math.max(0, cut - 1);
    VIEW_C.copy(cam.position); viewOn = true; if (you) YOU_C.copy(you.position);
  };
  /** In the view, with 2.5 m of margin (the frustum is this frame's camera before it moves, the screen is widened for
   * portrait phones at draw time, and a body's arms and hair reach past its middle)? */
  const inView = (x: number, y: number, z: number) => viewOn && (VS.center.set(x, y + 0.9, z), VIEW.intersectsSphere(VS) || VIEW2.intersectsSphere(VS));
  /** May someone here change how they are drawn now: out of the view, or far enough off that nobody can tell. */
  const swapOK = (x: number, y: number, z: number) => SWAP_FREE || !viewOn || cut > 0 || Math.hypot(x - VIEW_C.x, z - VIEW_C.z) > SWAP_FAR || !inView(x, y, z);
  /** Out of the view or past where the far cards thin out (a shop door: someone going in or coming out is never seen to blink). */
  const unseen = (x: number, y: number, z: number) => SWAP_FREE || !viewOn || Math.hypot(x - VIEW_C.x, z - VIEW_C.z) > CARD_FAR * 0.85 || !inView(x, y, z);
  const inLens = (x: number, z: number) => {
    if (!lens.on) return false;
    const ax = x - lens.cx, az = z - lens.cz, d2 = ax * ax + az * az;
    if (d2 < 1.7 * 1.7) return true;
    const bx = lens.px - lens.cx, bz = lens.pz - lens.cz, L2 = bx * bx + bz * bz;
    if (L2 < 0.5) return false;
    const t = (ax * bx + az * bz) / L2;
    if (t <= 0 || t > 0.72) return false;
    const ex = ax - bx * t, ez = az - bz * t;
    return ex * ex + ez * ez < 0.5 * 0.5;
  };
  const obs: number[] = []; // where people are in the old town's street, for the painted crowd to walk round (citydense.ts)
  /** Would a walker stepping to x, z come within half a metre of someone (a townsperson drawn, a card of the painted
   * crowd), nearer than they are now? */
  const stepBlocked = (q: CityPerson, x: number, z: number) => {
    const near = (ox: number, oz: number) => Math.abs(ox - x) < 0.5 && Math.abs(oz - z) < 0.5 && Math.hypot(ox - x, oz - z) < Math.hypot(ox - q.pos.x, oz - q.pos.z) - 1e-4;
    for (const o of people) if (o !== q && o.walk?.shop?.stage !== 'inside' && near(o.pos.x, o.pos.z)) return true; // (a card or a body)
    for (const o of dense.cards) if (near(o.x, o.z)) return true;
    return false;
  };
  /** Would the crowd body walking card ci, stepping across from x0 to x at z, come within half a metre of anyone, nearer than now? */
  const asideBlocked = (ci: number, x0: number, x: number, z: number) => {
    const near = (ox: number, oz: number) => Math.abs(ox - x) < 0.5 && Math.abs(oz - z) < 0.5 && Math.hypot(ox - x, oz - z) < Math.hypot(ox - x0, oz - z) - 1e-4;
    for (const o of people) if (o.walk?.shop?.stage !== 'inside' && near(o.pos.x, o.pos.z)) return true;
    const cs = dense.cards, tk = dense.taken;
    for (let k = 0; k < cs.length; k++) if (k !== ci && !tk[k] && near(cs[k].x, cs[k].z)) return true;
    for (const o of crowdPool) if (o.card >= 0 && o.card !== ci && near(cs[o.card].x + o.dx, cs[o.card].z)) return true;
    return false;
  };
  const wob: number[] = [], wmir: number[] = []; // the same for the walkers (people, then the painted crowd), filled once a frame
  const BLOBS = 80, BM = new THREE.Matrix4();
  const blobs = new THREE.InstancedMesh((() => { const g = new THREE.PlaneGeometry(1.1, 1.1); g.rotateX(-Math.PI / 2); return g; })(), new THREE.MeshBasicMaterial({
    map: canvasTex(64, 64, (g) => { const r = g.createRadialGradient(32, 32, 2, 32, 32, 31); r.addColorStop(0, 'rgba(0,0,0,.55)'); r.addColorStop(0.6, 'rgba(0,0,0,.25)'); r.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = r; g.fillRect(0, 0, 64, 64); }),
    transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6 }), BLOBS);
  blobs.count = 0; blobs.frustumCulled = false; blobs.userData.ground = false; blobs.renderOrder = 1; blobs.matrixAutoUpdate = false; top(blobs);
  // on phones the shadow map (the whole street) is redrawn every third frame: the sun never moves, only people do
  sun.shadow.autoUpdate = false; // redrawn when `due` below says (Ultra and Web every other frame)
  let shadowFrame = 0, shadowStale = true, bodiesLeft = 0, cardsNear = 0;
  /** Real bodies drawn at once, the player aside. */
  const BODY_CAP = [11, 26, 28][tier], OLD_FAR = [50, 80, 130][tier];
  const candK = new Float64Array(256), candI = new Int32Array(256);
  if (tier === 0) CHAR_BUDGET.shadowFar = 0; // phones: no body casts a shadow in the city (contact shadows instead)
  else if (tier === 1) CHAR_BUDGET.shadowFar = 10; // Web: only the bodies close by cast one
  // the crowd's bodies take their near build from 32 m (it was 6 m, in front of you) and change it only off the
  // screen or past SWAP_FAR (character.ts pickLod)
  CHAR_BUDGET.crowdLodFar = tier === 0 ? CROWD_LOD0 : 32; CHAR_BUDGET.lodSwapFar = SWAP_FAR;

  // ---- textures: Poly Haven sets, one tile in metres ----
  // what is still loading: the renderer waits for it before it compiles the city's shaders (Renderer.precompile)
  const loads: Promise<unknown>[] = []; scene.userData.loads = loads;
  const tex = (set: string, mats: THREE.MeshStandardMaterial[], rep: [number, number] = [1, 1], size: '1k' | '512' = rich ? '1k' : '512') => {
    for (const m of mats) m.userData.late = `${set}|${rep}|${size}`; // its maps arrive later: shared only with the same set (mergeStatic)
    loads.push(Promise.all([loadTexture(`city/${set}`, 'diff', size), loadTexture(`city/${set}`, 'nor', size)]).then(([a, n]) => {
      for (const m of mats) {
        const a2 = a.clone(), n2 = n.clone(); a2.repeat.set(...rep); n2.repeat.set(...rep); a2.needsUpdate = n2.needsUpdate = true;
        m.map = a2; m.normalMap = n2; m.needsUpdate = true; passMaps(m);
      }
    }).catch(() => undefined));
  };

  // ---- ground: columns at the profile's breakpoints, rows every 2 m ----
  const xs = [...new Set([-26, -20, -14, ...PROFILE.flatMap(([x]) => [x, -x]), 14, 20, 26])].sort((a, b) => a - b);
  const rows = Math.round((N - S + 8) / 2), z0 = S - 4;
  /** The ground's columns from row ja to row jb (rows every 2 m from z0). */
  const strip = (cols: number[], tile: number, ja = 0, jb = rows) => {
    const pos: number[] = [], uv: number[] = [], idx: number[] = [], W = cols.length, n = jb - ja;
    for (let j = ja; j <= jb; j++) for (const x of cols) { const z = z0 + j * 2; pos.push(x, hx(x), z); uv.push(x / tile, z / tile); }
    for (let j = 0; j < n; j++) for (let i = 0; i < W - 1; i++) { const a = j * W + i, b = a + 1, c = a + W, d = c + 1; idx.push(a, c, b, b, c, d); }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals();
    return g;
  };
  const paving = wetify(new THREE.MeshStandardMaterial({ color: 0xe0d2c0, roughness: 0.9 }), 0.6); tex('pavement', [paving]);
  const ground = add(new THREE.Mesh(strip(xs, 2.5), paving)); ground.receiveShadow = true; ground.userData.ground = true;
  // the road and the kerbs: the same vertices, drawn over in depth instead of lifted, never something to stand on
  const over = (m: THREE.MeshStandardMaterial, k = 2) => Object.assign(m, { polygonOffset: true, polygonOffsetFactor: -k, polygonOffsetUnits: -k });
  const roadM = wetify(over(new THREE.MeshStandardMaterial({ color: 0x7c7779, roughness: 0.74, metalness: 0 }))); tex('road', [roadM], [1, 1]);
  const jSq = Math.round((SQUARE_Z - z0) / 2);
  const road = add(new THREE.Mesh(strip([-4, 4], 4, jSq), roadM)); road.receiveShadow = true; road.userData.ground = false;
  // the square: the old road bed south of the turning circle paved in setts like the pavements, for people only
  const settsM = over(new THREE.MeshStandardMaterial({ color: 0xcdbfae, roughness: 0.85 })); tex('pavement', [settsM], [1, 1]);
  const setts = add(new THREE.Mesh(strip([-4, 4], 1.6, 0, jSq), settsM)); setts.receiveShadow = true; setts.userData.ground = false;
  // the tram's rails, the street's whole length (it stood at its stop on bare paving)
  { const rg: THREE.BufferGeometry[] = []; for (const rx of [-2.92, -1.48]) rg.push(new THREE.BoxGeometry(0.07, 0.012, N - S + 4).translate(rx, 0.006, (N + S) / 2));
    const rails = add(new THREE.Mesh(mergeGeometries(rg)!, over(new THREE.MeshStandardMaterial({ color: 0x8a8d92, roughness: 0.35, metalness: 0.85 }), 3))); rails.receiveShadow = true; rails.userData.ground = false; }
  const kerbM = over(new THREE.MeshStandardMaterial({ color: 0xc8c0b2, roughness: 0.8 }));
  for (const sd of [-1, 1]) { const kb = add(new THREE.Mesh(strip(sd < 0 ? [-4.35, -4] : [4, 4.35], 1), kerbM)); kb.receiveShadow = true; kb.userData.ground = false; }
  const lineM = new THREE.MeshBasicMaterial({ color: 0xf2e6c8, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  for (let z = S; z < N; z += 6) { if (z < SQUARE_Z + 3 || z > LOOP_N - 6) continue; const l = add(new THREE.Mesh(new THREE.PlaneGeometry(0.14, 3), lineM)); l.rotation.x = -Math.PI / 2; l.position.set(0, 0, z); l.userData.ground = false; }
  // bollards across the road where the square begins: the cars turn short of them
  { const bm = new THREE.MeshStandardMaterial({ color: 0x2f3338, roughness: 0.5, metalness: 0.5 }), cap = new THREE.MeshStandardMaterial({ color: 0xe6c36a, roughness: 0.4, metalness: 0.6 });
    for (let bx = -3.6; bx <= 3.61; bx += 1.2) {
      const b = add(new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.12, 0.85, 12), bm)); b.position.set(bx, hx(bx) + 0.425, SQUARE_Z); b.castShadow = true;
      const c = add(new THREE.Mesh(new THREE.CylinderGeometry(0.105, 0.105, 0.06, 12), cap)); c.position.set(bx, hx(bx) + 0.8, SQUARE_Z);
      blocks.push(new THREE.Box3(new THREE.Vector3(bx - 0.13, 0, SQUARE_Z - 0.13), new THREE.Vector3(bx + 0.13, 0.9, SQUARE_Z + 0.13)));
    } }

  // ---- buildings ----
  const facades = [
    { set: 'plaster', tints: [0xf3d9b1, 0xe9b98f, 0xd7e3d0, 0xf1c6c0, 0xcfdcea, 0xf6e7a8] },
    { set: 'brick', tints: [0xffffff, 0xf0d8d0] },
    { set: 'peeling', tints: [0xffffff, 0xe8f0f6, 0xfbe3c4] },
  ];
  const facadeMats = facades.map((f) => f.tints.map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.95 })));
  facades.forEach((f, i) => tex(f.set, facadeMats[i]));
  const parapetM = new THREE.MeshStandardMaterial({ color: 0xd8d0c4, roughness: 0.9 }); tex('parapet', [parapetM], [1, 1], '512');
  const glassM = new THREE.MeshStandardMaterial({ color: 0x1b2430, roughness: 0.08, metalness: 0.6 });
  const litM = new THREE.MeshStandardMaterial({ color: 0x2a1c10, emissive: 0xffc37a, emissiveIntensity: 1.8, roughness: 0.3 });
  const frameM = new THREE.MeshStandardMaterial({ color: 0xece4d6, roughness: 0.7 });
  const tankM = new THREE.MeshStandardMaterial({ color: 0x1c1c1c, roughness: 0.6 });
  const railM = new THREE.MeshStandardMaterial({ color: 0x3b3f44, roughness: 0.5, metalness: 0.6 });
  const ledMats = [0x6ff7ff, 0xff6ec7, 0xffc36b].map((c) => new THREE.MeshBasicMaterial({ color: new THREE.Color(c).multiplyScalar(2.2), toneMapped: false }));
  const podM = new THREE.MeshStandardMaterial({ color: 0x9fc0d6, roughness: 0.08, metalness: 0.5, emissive: 0xffd9a8, emissiveIntensity: 0.35 });
  const awnings: THREE.Texture[] = [stripes('#c0392b', '#f4e6d0'), stripes('#16a085', '#f0f0e0'), stripes('#f39c12', '#fff6e0'), stripes('#2c3e94', '#f2efe6'), stripes('#8e44ad', '#fbe9ff')];
  // the stripes only change across, so the five share one texture, each awning reading one row of it
  const stripeSet = stack(awnings.map(canvasOf));
  const awningM = new THREE.MeshStandardMaterial({ map: stripeSet.t, side: THREE.DoubleSide, roughness: 0.9 });
  const lit = (map: THREE.Texture, k = 0.6) => new THREE.MeshStandardMaterial({ map, emissive: 0xffffff, emissiveMap: map, emissiveIntensity: k, roughness: 0.5 });
  const plane = (w: number, h: number, m: THREE.Material, x: number, y: number, z: number, yaw: number) => { const p = add(new THREE.Mesh(new THREE.PlaneGeometry(w, h), m)); p.position.set(x, y, z); p.rotation.y = yaw; return p; };
  // shop glass seen from the street and from inside (both sides), its frosted band, the OPEN and CLOSED signs, a shutter
  let glassPanes = 0;
  const glassShopM = new THREE.MeshStandardMaterial({ color: 0xa9c4d4, transparent: true, opacity: 0.2, roughness: 0.04, metalness: 0.45, side: THREE.DoubleSide, depthWrite: false });
  const frostM = new THREE.MeshBasicMaterial({ color: 0xeef4f6, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false });
  const openM = lit(canvasTex(256, 96, (g) => { g.fillStyle = '#10241a'; g.fillRect(0, 0, 256, 96); g.strokeStyle = '#6effa0'; g.lineWidth = 6; g.strokeRect(6, 6, 244, 84); g.fillStyle = '#7dffaa'; g.font = '700 54px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.shadowColor = '#6effa0'; g.shadowBlur = 10; g.fillText('OPEN', 128, 50); }), 1.1);
  const closedM = new THREE.MeshStandardMaterial({ roughness: 0.7, map: canvasTex(512, 170, (g) => { g.fillStyle = '#f3ecdc'; g.fillRect(0, 0, 512, 170); g.strokeStyle = '#8a2a1e'; g.lineWidth = 10; g.strokeRect(8, 8, 496, 154); g.fillStyle = '#8a2a1e'; g.font = '700 72px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('CLOSED', 256, 64); g.font = '600 40px Rajdhani, "Noto Sans Devanagari", "Noto Nastaliq Urdu", sans-serif'; g.fillText('बंद  ·  بند  ·  back at 9', 256, 128, 480); }) });
  const shutterM = new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0.55, map: canvasTex(128, 1024, (g) => { for (let y = 0; y < 1024; y += 8) { const gr = g.createLinearGradient(0, y, 0, y + 8); gr.addColorStop(0, '#9aa0a6'); gr.addColorStop(0.5, '#c9cdd1'); gr.addColorStop(1, '#6f747a'); g.fillStyle = gr; g.fillRect(0, y, 128, 8); } g.fillStyle = 'rgba(60,40,30,.25)'; for (let i = 0; i < 40; i++) g.fillRect(Math.random() * 128, Math.random() * 1024, 2 + Math.random() * 10, 1 + Math.random() * 3); }) });

  // ---- pools of light on the paving: under the lamps and in front of every lit shop ----
  const poolTex = canvasTex(128, 128, (g) => { const r = g.createRadialGradient(64, 64, 4, 64, 64, 62); r.addColorStop(0, 'rgba(255,200,130,.9)'); r.addColorStop(1, 'rgba(255,200,130,0)'); g.fillStyle = r; g.fillRect(0, 0, 128, 128); });
  const poolM = new THREE.MeshBasicMaterial({ map: poolTex, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -5, polygonOffsetUnits: -5 });
  const pool = (x: number, z: number, r: number) => { const m = add(new THREE.Mesh(new THREE.PlaneGeometry(r * 2, r * 2), poolM)); m.rotation.x = -Math.PI / 2; m.position.set(x, hx(x) + 0.01, z); m.userData.ground = false; };
  // shared looks for the small shops: six lit interiors, a dozen names (desi trades in three scripts)
  const fronts = stack([20, 45, 160, 210, 300, 340].map((h) => canvasOf(shelves(h)))), frontM = lit(fronts.t, 1.1);
  const shopSignsC = ['Sharma Nano-Tailors', 'Noor Holo-Opticals', 'Nebula Bytes', 'Lunar Lassi', 'Gupta Hover Parts', 'Kaju Orbital Dry Fruits', 'Zaika Zero-G Rolls', 'Raju Neural SIMs', 'शर्मा स्पेस स्वीट्स', 'नूर होलो-मोबाइल', 'کاجو مداری میوے', 'زائقہ زیرو جی رولز']
    .map((n, i) => canvasOf(canvasTex(512, 96, (g) => { const c = ['#ffd36e', '#7fd8ff', '#ff6ec7', '#b6ff6e', '#ffffff', '#ff9f6e'][i % 6]; g.fillStyle = '#16121e'; g.fillRect(0, 0, 512, 96); g.strokeStyle = c; g.lineWidth = 5; g.strokeRect(4, 4, 504, 88); g.fillStyle = c; g.shadowColor = c; g.shadowBlur = 12; g.font = '700 46px Rajdhani, "Noto Sans Devanagari", "Noto Nastaliq Urdu", sans-serif'; g.textAlign = 'center'; g.fillText(n, 256, 64, 480); })));
  const signSet = stack(shopSignsC), signM = lit(signSet.t, 1.2);
  const shopAt = (side: number, z0b: number, z1b: number) => SHOPS.find((s) => s.side === side && s.z > z1b + 3.5 && s.z < z0b - 3.5);
  const FLAT = { side: 1, z0: 61, z1: 77 }; // the friends' flat: its own interior, built below
  // an open shop door shows the warm inside past it; the display ledges are painted wood
  const shopDoors: { side: number; x: number; z: number }[] = []; // open shop doors the walkers go in and out of
  const doorDarkM = new THREE.MeshStandardMaterial({ color: 0x2a1a10, emissive: 0xffb877, emissiveIntensity: 0.55, roughness: 0.9 });
  const ledgeM = new THREE.MeshStandardMaterial({ color: 0x6b4a32, roughness: 0.75 });
  const facadesOut: Facade[] = [];
  const roomAt: { id: string; side: number; z: number; hue: number; top: number }[] = []; // the shop rooms, dressed after the street (shopRoom)
  const greebles: Record<'ledge' | 'pipe' | 'panel', THREE.BufferGeometry[]> = { ledge: [], pipe: [], panel: [] };
  // junctions: the canyon opens to side streets, and the skyline shows down them
  const GAPS: Record<number, [number, number][]> = { 1: [[34, 26]], [-1]: [[-40, -48]] };
  const sideStreets: { side: number; z0: number; z1: number; m: THREE.Material }[] = [];
  const h0 = (_f: typeof FLAT) => 2 * 3.3 + 0.6;
  let k = 0;
  for (const side of [-1, 1]) {
    for (let z = N + 2; z > S + 6; ) {
      let len = 10 + Math.floor(rnd() * 5);
      const inFlat = side === FLAT.side && z > FLAT.z0;
      const gap = (GAPS[side] ?? []).find(([a, b]) => z - len < a && z > b);
      if (gap && !inFlat) {
        if (z > gap[0]) len = z - gap[0]; // build up to the junction
        else { // a side street: built below, once the main street is up (sideStreet)
          sideStreets.push({ side, z0: gap[0], z1: gap[1], m: pick(facadeMats[1]) });
          for (const zz of [gap[0], gap[1]]) blocks.push(new THREE.Box3(new THREE.Vector3(Math.min(side * FRONT, side * (FRONT + 12)), 0, zz - 0.2), new THREE.Vector3(Math.max(side * FRONT, side * (FRONT + 12)), 20, zz + 0.2)));
          z = gap[1]; continue;
        }
      }
      if (inFlat) len = z - FLAT.z0;
      // a shop of the list gets a building with room for its front: 3.6 m of wall either side of its middle. It could fall
      // across two buildings and get no front at all (the phone shop did; 2026-11-29 Lamazon's room was not built and the
      // city stopped there): a building that would end too near one stops short of it, or reaches past it
      if (!inFlat && !gap) for (const s of SHOPS) {
        if (s.side !== side || s.z >= z || s.z <= z - len - 3.6) continue;
        if (s.z + 3.6 > z) continue; // (its own north end is the building before's business: that one stopped short of it)
        if (s.z - 3.6 < z - len) { if (z - (s.z + 3.6) >= 4) len = z - (s.z + 3.6); else len = z - (s.z - 3.6); }
      }
      const zc = z - len / 2, floors = inFlat ? 2 : rnd() < 0.55 ? 3 : 4, h = floors * 3.3 + 0.6, depth = 12;
      if (!inFlat) facadesOut.push({ side, z0: z, z1: z - len, h });
      const fi = k % 3 === 2 ? 2 : k % 5 === 1 ? 1 : 0, wallM = pick(facadeMats[fi]);
      const face = side * FRONT, out = -side; // `out` points from the wall into the street
      // the phone shop is a room you walk into (2026-11-26, the owner: the phone job faces the clerk across a counter):
      // its block is built round the room (behind, both sides and above), not as one solid box
      const roomShop = !inFlat ? shopAt(side, z, z - len) : undefined, room = roomShop && ROOMS.has(roomShop.id) ? roomShop : null;
      if (!inFlat && !room) solid(box(depth, h, len - 0.3, wallM, side * (FRONT + depth / 2), h / 2, zc));
      if (room) {
        const zN = zc + (len - 0.3) / 2, zS = zc - (len - 0.3) / 2, r0 = room.z - SHOP_ROOM.half, r1 = room.z + SHOP_ROOM.half, D = SHOP_ROOM.depth, RT = FLOOR + SHOP_ROOM.height;
        solid(box(depth - D, h, len - 0.3, wallM, side * (FRONT + D + (depth - D) / 2), h / 2, zc));
        if (zN > r1) solid(box(D, h, zN - r1, wallM, side * (FRONT + D / 2), h / 2, (zN + r1) / 2));
        if (r0 > zS) solid(box(D, h, r0 - zS, wallM, side * (FRONT + D / 2), h / 2, (zS + r0) / 2));
        cover(box(D, h - RT, r1 - r0, wallM, side * (FRONT + D / 2), (h + RT) / 2, room.z));
        roomAt.push({ id: room.id, side, z: room.z, hue: room.hue, top: RT });
      }
      box(depth + 0.3, 0.6, len - 0.1, parapetM, side * (FRONT + depth / 2), h + 0.3, zc);
      // stepped back above the street front: upper floors 4 m behind it, so the skyline shows from the pavement
      if (!inFlat && rnd() < 0.75) {
        const up = 1 + Math.floor(rnd() * 4), uh = up * 3.3, ux = side * (FRONT + 4);
        box(8, uh, len - 2, pick(facadeMats[(fi + 1) % 3]), ux + side * 4, h + 0.6 + uh / 2, zc);
        for (let f = 0; f < up; f++) box(0.06, 1.3, len - 3.4, rnd() < 0.35 ? litM : glassM, ux - side * 0.03, h + 2.3 + f * 3.3, zc).castShadow = false;
        add(new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.08, len - 2), ledMats[(k + 2) % ledMats.length])).position.set(ux - side * 0.05, h + 0.6 + uh + 0.05, zc);
      }
      // 2189 on an old street: an LED line along every roof, and smart-glass pods hung off the upper floors
      const led = add(new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.08, len - 0.3), ledMats[k % ledMats.length])); led.position.set(face + out * 0.18, h + 0.62, zc);
      if (floors >= 3 && rnd() < 0.55) {
        const py = (1 + Math.floor(rnd() * (floors - 1))) * 3.3 + 1.6, pz = zc + (rnd() - 0.5) * (len - 6);
        box(1.7, 2.6, 3.2, podM, face + out * 0.85, py, pz).castShadow = true;
        box(1.72, 0.12, 3.22, ledMats[(k + 1) % ledMats.length], face + out * 0.85, py - 1.3, pz).castShadow = false;
      }
      if (rich) for (let t = 0; t < 1 + Math.floor(rnd() * 2); t++) {
        const tk = add(new THREE.Mesh(new THREE.CylinderGeometry(0.75, 0.75, 1.3, 16), tankM)); tk.position.set(side * (FRONT + 3 + rnd() * 6), h + 1.25, zc + (rnd() - 0.5) * (len - 3)); tk.castShadow = true;
      }
      // surface richness: a ledge at every floor, rain pipes, inset panels, slatted vents
      if (!inFlat) {
        for (let f = 1; f <= floors; f++) greebles.ledge.push(new THREE.BoxGeometry(0.28, 0.16, len - 0.4).translate(face + out * 0.14, f * 3.3 + 0.05, zc).toNonIndexed());
        for (const pz of [zc - len / 2 + 0.6, zc + len / 2 - 0.6]) greebles.pipe.push(new THREE.CylinderGeometry(0.07, 0.07, h, 6).translate(face + out * 0.12, h / 2, pz).toNonIndexed());
        for (let f = 1; f < floors; f++) for (let wz = zc - len / 2 + 2.9; wz < zc + len / 2 - 2.6; wz += 2.6) greebles.panel.push(new THREE.BoxGeometry(0.05, 1.1, 0.9).translate(face + out * 0.03, f * 3.3 + 1.4, wz).toNonIndexed());
        if (rnd() < 0.5) for (let v = 0; v < 5; v++) greebles.pipe.push(new THREE.BoxGeometry(0.06, 0.06, 1.2).translate(face + out * 0.08, 3.9 + v * 0.12, zc + len / 2 - 1.6).toNonIndexed());
      }
      // upper floors: framed windows, some lit, AC units, balconies with washing
      for (let f = 1; f < floors; f++) {
        const y = f * 3.3 + 1.5;
        for (let wz = zc - len / 2 + 1.6; wz < zc + len / 2 - 1.2; wz += 2.6) {
          box(0.12, 1.75, 1.3, frameM, face + out * 0.04, y, wz);
          const g = box(0.06, 1.5, 1.05, rnd() < 0.22 ? litM : glassM, face + out * 0.1, y, wz); g.castShadow = false;
          if (rnd() < 0.18) box(0.55, 0.45, 0.8, frameM, face + out * 0.3, y - 1.05, wz + 0.9);
        }
        if (rnd() < 0.45) {
          const bz = zc + (rnd() - 0.5) * (len - 5), bw = 3.4;
          box(1.1, 0.14, bw, parapetM, face + out * 0.55, y - 1.0, bz);
          box(0.05, 0.9, bw, railM, face + out * 1.08, y - 0.5, bz);
          if (rich && rnd() < 0.6) {
            const cloth = add(new THREE.Mesh(new THREE.PlaneGeometry(0.6, 0.8), new THREE.MeshStandardMaterial({ color: pick([0xd64545, 0x3a7bd5, 0xf0c419, 0xffffff, 0x2ecc71]), side: THREE.DoubleSide, roughness: 1 })));
            cloth.position.set(face + out * 1.12, y - 0.55, bz + (rnd() - 0.5) * 2); cloth.rotation.y = Math.PI / 2;
          }
        }
      }
      if (!inFlat) {
        // ground floor: a lit shopfront where the list sends you, roller shutters elsewhere
        const shop = shopAt(side, z, z - len);
        if (shop) {
          for (const dz of [-3.15, 3.15]) box(0.3, 3.4, 0.3, frameM, face + out * 0.15, 1.7 + FLOOR, shop.z + dz);
          const room = ROOMS.has(shop.id), yawF = out > 0 ? Math.PI / 2 : -Math.PI / 2;
          box(0.3, 0.3, 6.6, frameM, face + out * 0.15, 3.25 + FLOOR, shop.z); if (!room) box(0.35, 0.25, 6.6, frameM, face + out * 0.17, 0.12 + FLOOR, shop.z);
          if (CLOSED.has(shop.id)) {
            // shut today: the roller shutter down over the whole front, a sign hung on it
            plane(6, 2.95, shutterM, face + out * 0.2, 1.62 + FLOOR, shop.z, yawF);
            box(0.22, 0.16, 6.1, frameM, face + out * 0.2, 3.12 + FLOOR, shop.z);
            plane(1.5, 0.5, closedM, face + out * 0.23, 1.55 + FLOOR, shop.z + 0.6, yawF);
            blocks.push(new THREE.Box3(new THREE.Vector3(Math.min(face, face + out * 0.3), 0, shop.z - 3), new THREE.Vector3(Math.max(face, face + out * 0.3), 3.2, shop.z + 3)));
          } else if (!room) {
            plane(6, 2.7, lit(shelves(shop.hue), 1.0), face + out * 0.03, 1.6 + FLOOR, shop.z, yawF); // the lit interior, on the wall behind the glass
            plane(6, 2.7, new THREE.MeshStandardMaterial({ color: 0x9fb8c8, transparent: true, opacity: 0.18, roughness: 0.05, metalness: 0.4 }), face + out * 0.33, 1.6 + FLOOR, shop.z, yawF);
          } else {
            // glass either side of an open doorway (the north end: you come down the street from the flat). Glass from both
            // sides (2026-11-29, the owner: "the glass is only visible from outside; from inside it looks like a door": one
            // sided, it was not there at all from the room, an open gap): a pane each side, a frame round each, mullions, a
            // transom, a frosted band at eye height and the shop's name on it, and a real door: frame, header, threshold,
            // and its glass leaf standing open into the shop
            const d0 = shop.z + SHOP_ROOM.door[0], d1 = shop.z + SHOP_ROOM.door[1], e0 = shop.z - SHOP_ROOM.half, e1 = shop.z + SHOP_ROOM.half, gx = face + out * 0.2;
            for (const [a0, a1] of [[e0, d0], [d1, e1]]) {
              plane(a1 - a0, 2.7, glassShopM, gx, 1.6 + FLOOR, (a0 + a1) / 2, yawF); glassPanes++;
              plane(a1 - a0, 0.16, frostM, gx + out * 0.005, 1.2 + FLOOR, (a0 + a1) / 2, yawF);
              blocks.push(new THREE.Box3(new THREE.Vector3(Math.min(face, face + out * 0.3), 0, a0), new THREE.Vector3(Math.max(face, face + out * 0.3), 3.2, a1)));
              box(0.12, 0.12, a1 - a0, frameM, gx, 0.3 + FLOOR, (a0 + a1) / 2); box(0.12, 0.08, a1 - a0, frameM, gx, 2.6 + FLOOR, (a0 + a1) / 2); // sill and transom
              for (let mz = a0 + 1.3; mz < a1 - 0.4; mz += 1.3) box(0.1, 2.7, 0.06, frameM, gx, 1.6 + FLOOR, mz); // mullions
            }
            for (const dz of [d0, d1]) box(0.16, 3.2, 0.16, frameM, face + out * 0.15, 1.6 + FLOOR, dz);
            box(0.2, 0.14, d1 - d0, frameM, face + out * 0.15, 2.35 + FLOOR, (d0 + d1) / 2); // the door's header
            box(0.36, 0.02, d1 - d0, frameM, face + out * 0.1, FLOOR + 0.01, (d0 + d1) / 2).castShadow = false; // its threshold
            // the leaf, hung at the far post, swung 80 degrees into the shop: a glass panel in a frame, a bar handle
            { const hz = d1, w = d1 - d0 - 0.06, a = 1.4, ldx = -out * Math.sin(a), ldz = -Math.cos(a), cx = gx + ldx * w / 2, cz = hz + ldz * w / 2, ry = Math.atan2(ldx, ldz);
              const lf = new THREE.Group(); lf.position.set(cx, FLOOR + 1.12, cz); lf.rotation.y = ry; add(lf);
              const pane = new THREE.Mesh(new THREE.PlaneGeometry(w - 0.1, 2.1), glassShopM); pane.rotation.y = Math.PI / 2; lf.add(pane);
              for (const [fw, fh, fz, fy] of [[0.05, 2.2, -w / 2 + 0.025, 0], [0.05, 2.2, w / 2 - 0.025, 0], [0.05, 0.06, 0, 1.08], [0.05, 0.1, 0, -1.07]] as number[][]) { const f = new THREE.Mesh(new THREE.BoxGeometry(fw, fh, fz === 0 ? w : 0.05), frameM); f.position.set(0, fy, fz); lf.add(f); }
              for (const hx2 of [-0.045, 0.045]) { const hb = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.55, 0.03), railM); hb.position.set(hx2, 0, w / 2 - 0.13); lf.add(hb); }
              const ex = gx + ldx * w, ez = hz + ldz * w; blocks.push(new THREE.Box3(new THREE.Vector3(Math.min(gx, ex) - 0.04, 0, Math.min(hz, ez) - 0.04), new THREE.Vector3(Math.max(gx, ex) + 0.04, 2.2, Math.max(hz, ez) + 0.04))); }
            // OPEN on the glass by the door, read from the street
            plane(0.7, 0.26, openM, gx - out * 0.01, 1.55 + FLOOR, d0 - 0.55, yawF);
          }
          plane(6.2, 1.15, lit(sign(shop.name, shop.bg, shop.fg)), face + out * 0.32, 3.85 + FLOOR, shop.z, out > 0 ? Math.PI / 2 : -Math.PI / 2);
          if (tier === 2) { const pl = top(new THREE.PointLight(0xffc98a, 6, 9, 2)); pl.position.set(face + out * 1.6, 3.0, shop.z); }
        }
        for (let wz = zc - len / 2 + 2.2; wz < zc + len / 2 - 2; wz += 4.2) {
          if (shop && Math.abs(wz - shop.z) < 4.6) continue;
          if (rnd() < 0.72) { // open and lit: a little shop, its goods glowing, its name over the door
            const yaw = out > 0 ? Math.PI / 2 : -Math.PI / 2;
            fronts.tile(plane(3.6, 2.6, frontM, face + out * 0.03, 1.45 + FLOOR, wz, yaw).geometry, Math.floor(rnd() * 6));
            signSet.tile(plane(3.4, 0.6, signM, face + out * 0.06, 3.15 + FLOOR, wz, yaw).geometry, Math.floor(rnd() * shopSignsC.length));
            pool(face + out * 1.4, wz, 2.2);
            // its window: glass in a frame in front of the lit inside (it was the painting alone, flat on the wall), leaving
            // the open door (Web and Ultra) clear; the glass two-sided like the rooms'
            { const hsh = Math.abs(Math.sin(wz * 12.9898 + side * 78.233) * 43758.5453) % 1, dzs = hsh < 0.5 ? -1 : 1, a0 = rich ? (dzs < 0 ? wz - 0.62 : wz - 1.8) : wz - 1.8, a1 = rich ? (dzs < 0 ? wz + 1.8 : wz + 0.62) : wz + 1.8;
              plane(a1 - a0, 2.45, glassShopM, face + out * 0.13, 1.42 + FLOOR, (a0 + a1) / 2, yaw);
              greebles.panel.push(new THREE.BoxGeometry(0.1, 0.08, a1 - a0 + 0.1).translate(face + out * 0.12, 2.68 + FLOOR, (a0 + a1) / 2).toNonIndexed(), new THREE.BoxGeometry(0.12, 0.1, a1 - a0 + 0.1).translate(face + out * 0.12, 0.2 + FLOOR, (a0 + a1) / 2).toNonIndexed());
              for (const ez of [a0, a1]) greebles.panel.push(new THREE.BoxGeometry(0.1, 2.5, 0.08).translate(face + out * 0.12, 1.44 + FLOOR, ez).toNonIndexed()); }
            // open for business: the door at one end of the front stands open into the lit inside, and goods are set
            // out on a display ledge in front of the window (no rnd() here: the street's own sequence stays as it was)
            if (rich) {
              const hsh = Math.abs(Math.sin(wz * 12.9898 + side * 78.233) * 43758.5453) % 1, dzs = hsh < 0.5 ? -1 : 1;
              box(0.14, 2.25, 1.05, doorDarkM, face + out * 0.05, 1.12 + FLOOR, wz + dzs * 1.25).castShadow = false;
              shopDoors.push({ side, x: face + out * 0.15, z: wz + dzs * 1.05 });
              // the leaf swung out on its hinge at the far edge of the opening, 66 degrees open
              const hz = wz + dzs * 1.75, ldx = out * Math.sin(1.15), ldz = -dzs * Math.cos(1.15);
              const leaf = box(0.05, 2.15, 0.95, ledgeM, face + ldx * 0.475, 1.08 + FLOOR, hz + ldz * 0.475); leaf.rotation.y = Math.atan2(ldx, ldz);
              { const ex = face + ldx * 0.95, ez = hz + ldz * 0.95; blocks.push(new THREE.Box3(new THREE.Vector3(Math.min(face, ex) - 0.05, 0, Math.min(hz, ez) - 0.05), new THREE.Vector3(Math.max(face, ex) + 0.05, 2.2, Math.max(hz, ez) + 0.05))); }
              box(0.55, 0.07, 1.9, ledgeM, face + out * 0.42, 0.82 + FLOOR, wz - dzs * 0.6);
              // light scans only (a few thousand triangles each): the heavy baskets and crates put the gate over budget
              const goods = [['brass_pot_01', 0.8], ['food_pomegranate_01', 1], ['wooden_crate_01', 0.5], ['pot_enamel_01', 0.8], ['wicker_basket_02', 0.8], ['food_apple_01', 1]] as [string, number][];
              for (let g = 0; g < (tier === 2 ? 2 : 1); g++) { const [gn, gs] = goods[Math.floor(hsh * 6 + g * 3) % goods.length]; place(gn, face + out * 0.42, FLOOR + 0.86, wz - dzs * (0.15 + g * 0.85), hsh * 6.28, gs); }
            }
          } else {
            const door = rnd() < 0.6;
            place(door ? 'rollershutter_door' : 'rollershutter_window_01', face + out * 0.02, FLOOR, wz, out > 0 ? Math.PI / 2 : -Math.PI / 2);
            // shut: a card hung on the shutter says so (at the model's own middle: its origin is at one end)
            plane(0.9, 0.3, closedM, face + out * 0.34, (door ? 1.45 : 1.2) + FLOOR, wz + (out > 0 ? -1 : 1) * (door ? 1.0 : 1.5), out > 0 ? Math.PI / 2 : -Math.PI / 2);
          }
        }
        // an awning over the pavement: striped cloth, tilted down to the street
        // one material per stripe, shared by every awning in it: the repeat along the street is in the uvs
        const ag = new THREE.PlaneGeometry(1.7, len - 1.4), auv = ag.attributes.uv as THREE.BufferAttribute;
        for (let i = 0; i < auv.count; i++) auv.setY(i, auv.getY(i) * (len - 1.4) / 2);
        const aw = add(new THREE.Mesh(stripeSet.tile(ag, k % awnings.length, true), awningM));
        aw.rotation.set(-Math.PI / 2, out * 0.3, 0, 'XYZ'); aw.position.set(face + out * 0.8, 3.75 + FLOOR, zc); aw.castShadow = true; cover(aw);
      }
      z -= len; k++;
    }
  }
  // ---- the shop rooms' insides: floor, walls, ceiling lights, and what each sells: the phone shop's counter and its
  // shelves of phones, the parcel lockers, the chai counter and its tables, the chemist's shelves, the biryani pots ----
  const jobBits: Record<string, THREE.Object3D> = {}; // the things the jobs are done to, by name (the city's jobs below)
  const COUNTER_H = 0.92; // a shop counter's top above the floor (it was 1.04, a bar's height: the phone job's hand went into it)
  // one set of materials for all the rooms (on phones every material is a draw of the whole street)
  // (lit from inside: a warm glow of their own, or the street's violet sky light turned them lilac; plaster walls, a tiled floor)
  // Still flat and lilac on the GPU (take after3): the street's violet sky light (the hemisphere and the sky map) lit the
  // rooms as it lights the street. In a room its indirect light is a lamp's warm white at the same brightness (the shader
  // below), and each shop has its own walls, floor and a dado band with a rail (phones: the one shared look, no band)
  const warmRoom = <M extends THREE.MeshStandardMaterial>(m: M) => Object.assign(m, {
    onBeforeCompile(this: THREE.Material, sh: THREE.WebGLProgramParametersWithUniforms) {
      sh.fragmentShader = sh.fragmentShader.replace('#include <lights_fragment_maps>', `#include <lights_fragment_maps>
  #if defined( RE_IndirectDiffuse )
  { const vec3 lamp = vec3(1.16, 0.97, 0.76); irradiance = mix(irradiance, dot(irradiance, vec3(0.3, 0.55, 0.15)) * lamp, 0.9); iblIrradiance = mix(iblIrradiance, dot(iblIrradiance, vec3(0.3, 0.55, 0.15)) * lamp, 0.9); }
  #endif`);
      nearFade(this, sh);
    },
  });
  const ROOM_LOOKS: Record<string, { wall: number; floor: number; floorSet: string; rep: [number, number]; dado: number }> = {
    capple: { wall: 0xf4eee4, floor: 0xd9c4a2, floorSet: 'planks', rep: [3, 2.5], dado: 0x2a2e36 }, // white walls, pale oak, a graphite band
    lamazon: { wall: 0xeadcc4, floor: 0xbcb2a4, floorSet: 'pavement', rep: [3, 2.5], dado: 0xe58a12 }, // a depot: concrete, the orange band
    chai: { wall: 0xe8b47c, floor: 0xa8724a, floorSet: 'planks', rep: [3, 2.5], dado: 0x5c3520 }, // ochre, old boards, dark wood below
    dawai: { wall: 0xe2f0e6, floor: 0xf2efe8, floorSet: 'floor', rep: [2.4, 2], dado: 0x2a8a70 }, // the chemist: mint, pale tiles, teal
    biryani: { wall: 0xe8a060, floor: 0xd8b48e, floorSet: 'floor', rep: [2.4, 2], dado: 0x8a2626 }, // saffron, chequered tiles, deep red
  };
  const roomCeilM = warmRoom(new THREE.MeshStandardMaterial({ color: 0xf3ece0, roughness: 0.9, emissive: 0x3a2814, emissiveIntensity: 0.5 }));
  const roomLook = (() => {
    const made = new Map<string, { inM: THREE.MeshStandardMaterial; flM: THREE.MeshStandardMaterial; dadoM: THREE.MeshStandardMaterial | null }>();
    const mk = (wall: number, floor: number, floorSet: string, rep: [number, number], dado: number | null) => {
      const inM = warmRoom(new THREE.MeshStandardMaterial({ color: wall, roughness: 0.85, emissive: 0x3a2814, emissiveIntensity: 0.5 }));
      const flM = warmRoom(new THREE.MeshStandardMaterial({ color: floor, roughness: 0.5, metalness: 0.03, emissive: 0x24180c, emissiveIntensity: 0.45 }));
      tex('plaster', [inM], [2.2, 1.1], '512'); tex(floorSet, [flM], rep, '512');
      return { inM, flM, dadoM: dado === null ? null : warmRoom(new THREE.MeshStandardMaterial({ color: dado, roughness: 0.6, emissive: 0x1c140a, emissiveIntensity: 0.4 })) };
    };
    return (id: string) => {
      const key = rich ? id : 'one';
      if (!made.has(key)) { const L = ROOM_LOOKS[id] ?? ROOM_LOOKS.capple; made.set(key, rich ? mk(L.wall, L.floor, L.floorSet, L.rep, L.dado) : mk(0xefe4d2, 0xc9b9a4, 'pavement', [3, 2.5], null)); }
      return made.get(key)!;
    };
  })();
  const copperM = new THREE.MeshStandardMaterial({ color: 0x6e4526, roughness: 0.35, metalness: 0.85 });
  const counterTopM = new THREE.MeshStandardMaterial({ color: 0xd9cfbe, roughness: 0.35 }), brassM = new THREE.MeshStandardMaterial({ color: 0xc99a3c, roughness: 0.3, metalness: 0.9 });
  const darkM = new THREE.MeshStandardMaterial({ color: 0x23272e, roughness: 0.45, metalness: 0.4 }), boxM = new THREE.MeshStandardMaterial({ color: 0xc89b62, roughness: 0.9 });
  const lamOrangeM = new THREE.MeshStandardMaterial({ color: 0xff9900, roughness: 0.5, metalness: 0.3 });
  for (const r of roomAt) {
    const D = SHOP_ROOM.depth, H2 = SHOP_ROOM.height, sx = (d: number) => r.side * (FRONT + d), out = -r.side, yaw = out > 0 ? Math.PI / 2 : -Math.PI / 2;
    const { inM, flM, dadoM } = roomLook(r.id);
    const fl = add(new THREE.Mesh(new THREE.PlaneGeometry(D, SHOP_ROOM.half * 2), flM)); fl.rotation.x = -Math.PI / 2; fl.position.set(sx(D / 2), FLOOR + 0.006, r.z); fl.receiveShadow = true; fl.userData.ground = true;
    const ce = add(new THREE.Mesh(new THREE.PlaneGeometry(D, SHOP_ROOM.half * 2), roomCeilM)); // (a pale ceiling over every room's own walls) ce.rotation.x = Math.PI / 2; ce.position.set(sx(D / 2), r.top - 0.01, r.z);
    for (const [zz, ry] of [[r.z + SHOP_ROOM.half - 0.01, Math.PI], [r.z - SHOP_ROOM.half + 0.01, 0]] as [number, number][]) {
      plane(D, H2, inM, sx(D / 2), FLOOR + H2 / 2, zz, ry);
      // the band along the side walls, a rail on it (in a centimetre, then two)
      if (dadoM) { const ins = ry === 0 ? 1 : -1; plane(D - 0.1, 0.95, dadoM, sx(D / 2), FLOOR + 0.475, zz + ins * 0.012, ry); box(D - 0.1, 0.05, 0.02, frameM, sx(D / 2), FLOOR + 0.97, zz + ins * 0.016).castShadow = false; }
    }
    // the inside of the street wall over the glass, so the room is closed above the front from in here too
    plane(SHOP_ROOM.half * 2, r.top - FLOOR - 3.0, inM, sx(0.02), (r.top + FLOOR + 3.0) / 2, r.z, -yaw);
    // two light panels in the ceiling, and on bigger screens a real light (the phone shop's, as before: no new lights)
    for (const dx of [D * 0.3, D * 0.72]) { const lp = add(new THREE.Mesh(new THREE.PlaneGeometry(1.2, 2.4), new THREE.MeshBasicMaterial({ color: 0xfff4e6 }))); lp.rotation.x = Math.PI / 2; lp.position.set(sx(dx), r.top - 0.02, r.z); }
    if (r.id === 'capple' && tier >= 1) { const pl = top(new THREE.PointLight(0xfff1dc, tier === 2 ? 9 : 6, 9, 2)); pl.position.set(sx(D * 0.55), r.top - 0.4, r.z); }
    // a counter across the room (the way round it at the far end); its top a shop's height
    const counter = (C: number, m: THREE.Material, topM: THREE.Material) => {
      const cz0 = r.z - SHOP_ROOM.half + 0.6, cz1 = r.z + 1.6;
      box(0.62, COUNTER_H - 0.04, cz1 - cz0, m, sx(C + 0.31), FLOOR + (COUNTER_H - 0.04) / 2, (cz0 + cz1) / 2);
      blocks.push(new THREE.Box3(new THREE.Vector3(Math.min(sx(C + 0.1), sx(C + 0.62)), 0, cz0), new THREE.Vector3(Math.max(sx(C + 0.1), sx(C + 0.62)), 1.0, cz1))); // (its customer side 0.1 m in)
      box(0.66, 0.04, cz1 - cz0 + 0.04, topM, sx(C + 0.31), FLOOR + COUNTER_H - 0.02, (cz0 + cz1) / 2).castShadow = false;
      return { cz0, cz1 };
    };
    const menu = (title: string, items: string[], bg: string, fg: string) => plane(2.2, 1.1, lit(canvasTex(512, 256, (g) => {
      g.fillStyle = bg; g.fillRect(0, 0, 512, 256); g.fillStyle = fg; g.font = '700 46px Rajdhani, sans-serif'; g.textAlign = 'center'; g.fillText(title, 256, 52, 480);
      g.font = '500 30px Rajdhani, "Noto Sans Devanagari", "Noto Nastaliq Urdu", sans-serif'; g.textAlign = 'left'; items.forEach((it, i) => g.fillText(it, 40 + (i % 2) * 240, 106 + Math.floor(i / 2) * 44, 220));
    }), 0.5), sx(D - 0.03), FLOOR + 2.35, r.z, yaw);
    if (r.id === 'capple') {
      // the back wall: lit shelves of goods (the painted room the other shops have, here as the wall it would be)
      plane(SHOP_ROOM.half * 2, 2.7, lit(shelves(r.hue), 0.9), sx(D - 0.02), FLOOR + 1.5, r.z, yaw);
      // the counter, a glass top with phones under it, a till
      const C = SHOP_ROOM.counter, { cz0 } = counter(C, darkM, new THREE.MeshStandardMaterial({ color: 0xbfd8e6, roughness: 0.05, metalness: 0.2, emissive: 0x334455, emissiveIntensity: 0.3 }));
      const scr = new THREE.MeshStandardMaterial({ color: 0x0c0d12, emissive: 0x6fa8ff, emissiveIntensity: 0.55, roughness: 0.2 });
      for (let i = 0; i < 4; i++) { const ph = box(0.16, 0.012, 0.08, scr, sx(C + 0.4 + (i % 2) * 0.1), FLOOR + COUNTER_H + 0.006, cz0 + 0.4 + i * 0.55); ph.castShadow = false; ph.rotation.y = 0.2 * (i - 2); }
      box(0.3, 0.22, 0.36, darkM, sx(C + 0.4), FLOOR + COUNTER_H + 0.11, r.z + 1.15);
      // his phone, mended, on the counter at its front edge where the clerk set it down for you: the phone job takes it
      const mine = box(0.075, 0.01, 0.155, new THREE.MeshStandardMaterial({ color: 0x1a1c22, emissive: 0x9fd0ff, emissiveIntensity: 0.4, roughness: 0.25 }), sx(C + 0.045), FLOOR + COUNTER_H + 0.005, 43.2);
      mine.name = 'myphone'; mine.userData.keep = true; mine.castShadow = false; jobBits.myphone = mine;
      // phones on the side walls' shelves, lit from below
      for (const [zz, dz] of [[r.z + SHOP_ROOM.half - 0.18, -1], [r.z - SHOP_ROOM.half + 0.18, 1]] as [number, number][]) for (let y = 0; y < 3; y++) {
        box(D - 3.2, 0.04, 0.3, ledgeM, sx(1.2 + (D - 3.2) / 2), FLOOR + 1.0 + y * 0.45, zz).castShadow = false;
        if (y === 0) blocks.push(new THREE.Box3(new THREE.Vector3(Math.min(sx(1.2), sx(D - 2)), 0, zz - 0.17), new THREE.Vector3(Math.max(sx(1.2), sx(D - 2)), 2.2, zz + 0.17)));
        for (let i = 0; i < 6; i++) box(0.09, 0.17, 0.012, scr, sx(1.5 + i * 0.6), FLOOR + 1.11 + y * 0.45, zz + dz * 0.06).castShadow = false;
      }
    } else if (r.id === 'lamazon') {
      // the parcel lockers: the whole back wall, eight doors across and five up, a screen in the middle; the one with
      // Nuvexa's parcel in it opens when the code goes in (the parcel job)
      const LD = 0.45, lx = D - LD, mM = railM, dM = lamOrangeM, d2M = darkM;
      // the cabinet: a back slab and a front frame round the parcel's cell (one solid box was the cell too: the parcel sat
      // inside it, hidden behind its face)
      const cz = r.z - 2.4 + 0.3 + 4 * 0.6, cy = FLOOR + 0.12 + 0.22 + 2 * 0.44, C0 = cz - 0.29, C1 = cz + 0.29, Y0 = cy - 0.21, Y1 = cy + 0.21, Z0 = r.z - 2.42, Z1 = r.z + 2.42;
      box(0.05, 2.3, 4.84, mM, sx(lx + 0.425), FLOOR + 1.15, r.z);
      box(0.4, Y0 - FLOOR, 4.84, mM, sx(lx + 0.2), (FLOOR + Y0) / 2, r.z); box(0.4, FLOOR + 2.3 - Y1, 4.84, mM, sx(lx + 0.2), (Y1 + FLOOR + 2.3) / 2, r.z);
      box(0.4, Y1 - Y0, C0 - Z0, mM, sx(lx + 0.2), cy, (Z0 + C0) / 2); box(0.4, Y1 - Y0, Z1 - C1, mM, sx(lx + 0.2), cy, (C1 + Z1) / 2);
      blocks.push(new THREE.Box3(new THREE.Vector3(Math.min(sx(lx), sx(D)), 0, Z0), new THREE.Vector3(Math.max(sx(lx), sx(D)), 2.3, Z1)));
      for (let c = 0; c < 8; c++) for (let w = 0; w < 5; w++) {
        const zc = r.z - 2.4 + 0.3 + c * 0.6, yc = FLOOR + 0.12 + 0.22 + w * 0.44;
        if (c === 3 && (w === 2 || w === 3)) continue; // the screen's place
        if (c === 4 && w === 2) continue; // the parcel's door: its own, on a hinge (below)
        box(0.03, 0.4, 0.56, (c + w) % 3 ? d2M : dM, sx(lx - 0.016), yc, zc).castShadow = false;
      }
      const scrZ = r.z - 2.4 + 0.3 + 3 * 0.6, scrY = FLOOR + 0.12 + 0.22 + 0.44 * 2 + 0.1;
      const screen = box(0.03, 0.62, 0.5, new THREE.MeshStandardMaterial({ color: 0x0a0f18, emissive: 0x7fd0ff, emissiveIntensity: 0.6, roughness: 0.2, map: canvasTex(128, 160, (g) => { g.fillStyle = '#0b1a2a'; g.fillRect(0, 0, 128, 160); g.fillStyle = '#ff9900'; g.font = '700 18px Rajdhani, sans-serif'; g.textAlign = 'center'; g.fillText('LAMAZON', 64, 26); g.fillStyle = '#cfe9ff'; g.font = '500 14px Rajdhani, sans-serif'; g.fillText('ENTER CODE', 64, 48); for (let i = 0; i < 9; i++) { g.strokeStyle = '#7fd0ff'; g.strokeRect(22 + (i % 3) * 30, 60 + Math.floor(i / 3) * 30, 24, 24); g.fillText(String(i + 1), 34 + (i % 3) * 30, 77 + Math.floor(i / 3) * 30); } }) }), sx(lx - 0.016), scrY, scrZ);
      screen.name = 'lockerScreen'; screen.userData.keep = true; jobBits.lockerScreen = screen;
      // the parcel's locker: a dark cell behind its door, the box in it, the door on its hinge (the side nearer the screen)
      box(0.02, 0.4, 0.56, tankM, sx(lx + 0.39), cy, cz).castShadow = false;
      const parcel = box(0.3, 0.2, 0.36, new THREE.MeshStandardMaterial({ color: 0xc89b62, roughness: 0.9, map: canvasTex(128, 96, (g) => { g.fillStyle = '#c89b62'; g.fillRect(0, 0, 128, 96); g.fillStyle = '#8a6233'; g.fillRect(58, 0, 12, 96); g.fillStyle = '#ff9900'; g.font = '700 16px Rajdhani, sans-serif'; g.fillText('NUVEXA', 8, 86); }) }), sx(lx + 0.06 + 0.15) - r.side * 0.0, cy - 0.09, cz);
      parcel.name = 'parcel'; parcel.userData.keep = true; jobBits.parcel = parcel;
      const door = new THREE.Group(); door.position.set(sx(lx - 0.016), cy, cz + 0.28); add(door); door.name = 'lockerDoor'; door.userData.keep = true; jobBits.lockerDoor = door; // hung on its north edge: it opens away from the screen and from you
      { const lf = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.4, 0.56), dM); lf.position.set(0, 0, -0.28); door.add(lf); const hn = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.05, 0.12), railM); hn.position.set(out * 0.025, 0, -0.48); door.add(hn); }
      plane(4.8, 0.36, lit(sign('LAMAZON ORBIT · PARCEL LOCKERS', '#232f3e', '#ff9900'), 0.8), sx(lx - 0.04), FLOOR + 2.55, r.z, yaw);
      // a returns counter and a stack of empty boxes by the south wall
      solid(box(2.4, COUNTER_H, 0.6, d2M, sx(2.8), FLOOR + COUNTER_H / 2, r.z - SHOP_ROOM.half + 0.32));
      for (const [bx, by, bw] of [[1.0, 0.2, 0.5], [1.1, 0.55, 0.42], [1.0, 0.85, 0.34]] as number[][]) box(bw, by > 0.5 ? 0.3 : 0.4, bw, boxM, sx(bx), FLOOR + by, r.z + SHOP_ROOM.half - 0.45);
      blocks.push(new THREE.Box3(new THREE.Vector3(Math.min(sx(0.7), sx(1.35)), 0, r.z + SHOP_ROOM.half - 0.75), new THREE.Vector3(Math.max(sx(0.7), sx(1.35)), 1.2, r.z + SHOP_ROOM.half)));
    } else if (r.id === 'chai') {
      // a chai counter with its urns and glasses, the menu over it, two small tables and their stools by the window
      plane(SHOP_ROOM.half * 2, 2.7, lit(shelves(r.hue), 0.7), sx(D - 0.02), FLOOR + 1.5, r.z, yaw);
      const C = SHOP_ROOM.counter, { cz0, cz1 } = counter(C, ledgeM, counterTopM);
      const brass = brassM, glassG = new THREE.MeshStandardMaterial({ color: 0xd88a3a, roughness: 0.15, transparent: true, opacity: 0.8 });
      for (const zz of [cz0 + 0.5, cz0 + 1.3]) { const u = add(new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.2, 0.5, 20), brass)); u.position.set(sx(C + 0.36), FLOOR + COUNTER_H + 0.25, zz); u.castShadow = true; }
      for (let i = 0; i < 6; i++) { const g = add(new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.025, 0.08, 10), glassG)); g.position.set(sx(C + 0.16 + (i % 2) * 0.08), FLOOR + COUNTER_H + 0.04, cz1 - 0.5 - i * 0.1); }
      menu('CHAI COSMOS', ['Cutting chai 20', 'Masala chai 30', 'Bun maska 40', 'Samosa (2) 30', 'Nebula latte 90', 'Zero-G rusk 15'], '#3a1608', '#ffd27a');
      for (const [tx, tz] of [[1.6, r.z - 1.6], [1.6, r.z + 0.2]] as number[][]) {
        place('round_wooden_table_01', sx(tx), FLOOR, tz, 0, 0.62); place('folding_wooden_stool', sx(tx + 0.75), FLOOR, tz, 0.4); place('folding_wooden_stool', sx(tx), FLOOR, tz - 0.75, 1.1);
        blocks.push(new THREE.Box3(new THREE.Vector3(Math.min(sx(tx - 0.45), sx(tx + 0.45)), 0, tz - 0.45), new THREE.Vector3(Math.max(sx(tx - 0.45), sx(tx + 0.45)), 0.8, tz + 0.45)));
      }
    } else if (r.id === 'dawai') {
      // the chemist: white shelves of boxes on three walls, a counter with a till, the chemist behind it
      const shelfT = canvasTex(512, 256, (g) => {
        g.fillStyle = '#f4f8f7'; g.fillRect(0, 0, 512, 256); let sd = 77; const rr = () => { sd = (sd * 16807) % 2147483647; return (sd - 1) / 2147483646; };
        for (let row = 0; row < 4; row++) { const y = 30 + row * 58; g.fillStyle = '#c9d6d2'; g.fillRect(0, y + 40, 512, 6); for (let x = 6; x < 506;) { const w = 14 + rr() * 26, h = 20 + rr() * 18; g.fillStyle = ['#ffffff', '#e8f6f2', '#0d7a5f', '#7fd8c0', '#f2c4c4', '#c4d8f2'][Math.floor(rr() * 6)]; g.fillRect(x, y + 40 - h, w - 3, h); x += w; } }
      });
      plane(SHOP_ROOM.half * 2, 2.4, lit(shelfT, 0.35), sx(D - 0.02), FLOOR + 1.4, r.z, yaw);
      for (const [zz, ry] of [[r.z + SHOP_ROOM.half - 0.03, Math.PI], [r.z - SHOP_ROOM.half + 0.03, 0]] as [number, number][]) plane(D - 2.6, 2.2, lit(shelfT, 0.3), sx(1.0 + (D - 2.6) / 2), FLOOR + 1.3, zz, ry);
      counter(SHOP_ROOM.counter, frameM, counterTopM);
      box(0.3, 0.22, 0.36, darkM, sx(SHOP_ROOM.counter + 0.4), FLOOR + COUNTER_H + 0.11, r.z + 1.15);
    } else if (r.id === 'biryani') {
      // the biryani house: three big pots on the counter under their lids, the menu, tables for the queue outside
      plane(SHOP_ROOM.half * 2, 2.7, lit(shelves(r.hue), 0.6), sx(D - 0.02), FLOOR + 1.5, r.z, yaw);
      const C = SHOP_ROOM.counter, { cz0 } = counter(C, ledgeM, counterTopM);
      const potM = copperM, lidM = brassM;
      for (let i = 0; i < 3; i++) { const zz = cz0 + 0.45 + i * 0.95, pt = add(new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.24, 0.42, 24), potM)); pt.position.set(sx(C + 0.32), FLOOR + COUNTER_H + 0.21, zz); pt.castShadow = true; const ld = add(new THREE.Mesh(new THREE.SphereGeometry(0.3, 20, 8, 0, Math.PI * 2, 0, 0.5), lidM)); ld.position.set(sx(C + 0.32), FLOOR + COUNTER_H + 0.36, zz); }
      menu('BIRYANI SUPERNOVA', ['Veg biryani 180', 'Egg biryani 190', 'Paneer biryani 220', 'Raita 40', 'Black-hole brownie 90', 'Lassi 60'], '#0e3a20', '#fff3c4');
      for (const [tx, tz] of [[1.5, r.z - 1.7], [3.1, r.z - 1.7], [1.5, r.z + 0.2]] as number[][]) {
        place('round_wooden_table_01', sx(tx), FLOOR, tz, 0, 0.62);
        for (const [cx2, cz2, cy] of [[0.62, 0, -1.57], [-0.62, 0, 1.57]] as number[][]) place('plastic_monobloc_chair_01', sx(tx + cx2), FLOOR, tz + cz2, r.side * cy);
        blocks.push(new THREE.Box3(new THREE.Vector3(Math.min(sx(tx - 0.45), sx(tx + 0.45)), 0, tz - 0.45), new THREE.Vector3(Math.max(sx(tx - 0.45), sx(tx + 0.45)), 0.8, tz + 0.45)));
      }
    }
  }
  for (const [k2, m] of [['ledge', parapetM], ['pipe', railM], ['panel', frameM]] as ['ledge' | 'pipe' | 'panel', THREE.Material][]) {
    if (!greebles[k2].length) continue;
    const g = add(new THREE.Mesh(mergeGeometries(greebles[k2], false)!, m)); g.castShadow = rich; g.receiveShadow = true;
  }
  // ---- side streets: the two junctions open into lanes of their own, SIDE_L metres deep, lined with shops and flats,
  // ending in a little square with a landmark (a light fountain, a statue of the first liner). The bazaar was one
  // street; now it has corners to turn ----
  const SIDE_L = 46, plazas: { x: number; z: number }[] = [];
  for (const st of sideStreets) {
    const { side, z0, z1 } = st, zc = (z0 + z1) / 2, wz = z0 - z1, xA = FRONT + 12, xE = FRONT + SIDE_L;
    const X = (d: number) => side * d; // distance from the street centre line, out along the side street
    // the lane: paving, a strip of road down the middle, lit edges
    const lane = add(new THREE.Mesh(new THREE.PlaneGeometry(SIDE_L + 14, wz + 0.4), paving)); lane.rotation.x = -Math.PI / 2; lane.position.set(X(FRONT + (SIDE_L + 14) / 2), FLOOR - 0.001, zc); lane.receiveShadow = true; lane.userData.ground = false;
    const mid = add(new THREE.Mesh(new THREE.PlaneGeometry(SIDE_L - 14, 3), roadM)); mid.rotation.x = -Math.PI / 2; mid.position.set(X(FRONT + 12 + (SIDE_L - 14) / 2 - 6), FLOOR + 0.002, zc); mid.receiveShadow = true; mid.userData.ground = false;
    // both sides: buildings of three to six floors, their fronts on the lane, a lit shop on the ground floor of each
    for (const dz of [1, -1]) {
      const zf = dz > 0 ? z0 : z1; // the building line on this side of the lane
      for (let x = xA; x < xE - 4; ) {
        const w = 7 + Math.floor(rnd() * 4), floors = 3 + Math.floor(rnd() * 4), h = floors * 3.3 + 0.6, depth = 10, xm = x + w / 2;
        const wall = pick(facadeMats[Math.floor(rnd() * 3)]);
        solid(box(w - 0.2, h, depth, wall, X(xm), h / 2, zf + dz * depth / 2));
        box(w, 0.5, depth + 0.3, parapetM, X(xm), h + 0.25, zf + dz * depth / 2);
        const faceZ = zf - dz * 0.03, yaw = dz > 0 ? Math.PI : 0;
        for (let f = 1; f < floors; f++) for (let wx = x + 1.3; wx < x + w - 1; wx += 2.4) {
          box(1.2, 1.75, 0.12, frameM, X(wx), f * 3.3 + 1.5, faceZ - dz * 0.02);
          box(0.95, 1.5, 0.06, rnd() < 0.3 ? litM : glassM, X(wx), f * 3.3 + 1.5, faceZ - dz * 0.08).castShadow = false;
        }
        fronts.tile(plane(Math.min(3.6, w - 2), 2.6, frontM, X(xm), 1.45 + FLOOR, faceZ - dz * 0.02, yaw).geometry, Math.floor(rnd() * 6));
        signSet.tile(plane(Math.min(3.4, w - 2.2), 0.6, signM, X(xm), 3.15 + FLOOR, faceZ - dz * 0.05, yaw).geometry, Math.floor(rnd() * shopSignsC.length));
        pool(X(xm), zf - dz * 1.4, 2.2);
        add(new THREE.Mesh(new THREE.BoxGeometry(w - 0.3, 0.08, 0.08), ledMats[(k++) % ledMats.length])).position.set(X(xm), h + 0.55, faceZ - dz * 0.1);
        x += w;
      }
    }
    // lamps down the lane, alternating sides, each with its pool of light
    for (let x = FRONT + 8, i = 0; x < FRONT + SIDE_L + 12; x += 9, i++) {
      const lz = i % 2 ? z0 - 0.6 : z1 + 0.6;
      place('street_lamp_02', X(x), FLOOR, lz, i % 2 ? Math.PI : 0);
      pool(X(x), lz + (i % 2 ? -1.4 : 1.4), 3);
    }
    // the square at the end: open on three sides to more buildings, a landmark in the middle
    const px = FRONT + SIDE_L + 8, pz = zc;
    plazas.push({ x: X(px), z: pz });
    const sq = add(new THREE.Mesh(new THREE.PlaneGeometry(18, 22), paving)); sq.rotation.x = -Math.PI / 2; sq.position.set(X(px), FLOOR - 0.001, pz); sq.receiveShadow = true; sq.userData.ground = false;
    for (const [bx, bz, bw, bd] of [[px + 12, pz + 10, 6, 10], [px + 12, pz - 10, 6, 10], [px, pz + 14, 18, 6], [px, pz - 14, 18, 6], [FRONT + SIDE_L - 1, pz + 9.5, 3, 11], [FRONT + SIDE_L - 1, pz - 9.5, 3, 11]] as number[][]) {
      const hh = 8 + Math.floor(rnd() * 3) * 3.3;
      solid(box(bw, hh, bd, rnd() < 0.5 ? st.m : pick(facadeMats[0]), X(bx), hh / 2, bz));
      box(bw + 0.2, 0.5, bd + 0.2, parapetM, X(bx), hh + 0.25, bz);
    }
    if (side > 0) {
      // the light fountain: a basin, a ring of jets, a glowing column
      const basin = add(new THREE.Mesh(new THREE.CylinderGeometry(3.2, 3.4, 0.6, 32), parapetM)); basin.position.set(X(px), 0.3, pz); basin.castShadow = basin.receiveShadow = true;
      const water = add(new THREE.Mesh(new THREE.CircleGeometry(2.9, 32), new THREE.MeshStandardMaterial({ color: 0x1d4c63, roughness: 0.05, metalness: 0.3, emissive: 0x0b3a4a }))); water.rotation.x = -Math.PI / 2; water.position.set(X(px), 0.55, pz);
      const col = add(new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.4, 3.2, 12), ledMats[0])); col.position.set(X(px), 2, pz);
      blocks.push(new THREE.Box3(new THREE.Vector3(X(px) - 3.3, 0, pz - 3.3), new THREE.Vector3(X(px) + 3.3, 0.7, pz + 3.3)));
    } else {
      // the statue: the first liner to leave Taravel, nose up on a plinth
      const plinth = add(new THREE.Mesh(new THREE.BoxGeometry(3, 2, 3), parapetM)); plinth.position.set(X(px), 1, pz); plinth.castShadow = plinth.receiveShadow = true;
      const ship = add(new THREE.Mesh(new THREE.CapsuleGeometry(0.6, 3.6, 6, 16), new THREE.MeshStandardMaterial({ color: 0xd4a94e, metalness: 0.9, roughness: 0.3 }))); ship.position.set(X(px), 4.3, pz); ship.rotation.z = 0.35; ship.castShadow = true;
      blocks.push(new THREE.Box3(new THREE.Vector3(X(px) - 1.6, 0, pz - 1.6), new THREE.Vector3(X(px) + 1.6, 2, pz + 1.6)));
    }
    // shops on the square's three walls, lit like the bazaar's: the square is a place to be, not a dark yard
    for (const [fx, fz, fyaw, n] of [[px + 8.9, pz, side > 0 ? -Math.PI / 2 : Math.PI / 2, 3], [px, pz + 10.9, Math.PI, 3], [px, pz - 10.9, 0, 3]] as number[][]) {
      for (let i = 0; i < n; i++) {
        const off = (i - (n - 1) / 2) * 5, ax = fz === pz ? X(fx) : X(px + off), az = fz === pz ? pz + off : fz;
        const ys = fyaw;
        fronts.tile(plane(3.6, 2.6, frontM, ax, 1.45 + FLOOR, az, ys).geometry, Math.floor(rnd() * 6));
        signSet.tile(plane(3.4, 0.6, signM, ax + (fz === pz ? -side * 0.03 : 0), 3.15 + FLOOR, az + (fz === pz ? 0 : fz > pz ? -0.03 : 0.03), ys).geometry, Math.floor(rnd() * shopSignsC.length));
        pool(fz === pz ? ax - side * 1.6 : ax, fz === pz ? az : az + (fz > pz ? -1.6 : 1.6), 2.6);
      }
    }
    // the square lit like the street: lamps at its corners, pools of light, a warm light over the landmark on bigger screens
    for (const [lx, lz] of [[px - 7, pz - 9], [px - 7, pz + 9], [px + 7, pz - 9], [px + 7, pz + 9]]) { place('street_lamp_01', X(lx), FLOOR, lz, 0); pool(X(lx), lz, 3.4); }
    pool(X(px), pz, 7); pool(X(px - 5), pz, 4); pool(X(px + 4), pz + 5, 4); pool(X(px + 4), pz - 5, 4);
    if (tier === 2) { const pl = top(new THREE.PointLight(side > 0 ? 0x9fe9ff : 0xffd9a0, 22, 20, 1.4)); pl.position.set(X(px), 5, pz); }
    for (const [bx, bz] of [[px - 4, pz + 5], [px - 4, pz - 5]]) place(side > 0 ? 'painted_wooden_bench' : 'modular_street_seating', X(bx), FLOOR, bz, side > 0 ? -Math.PI / 2 : Math.PI / 2);
    // the square's far side opens on to the avenue (districts.ts): the way out of the old town to the rest of the city
  }

  // walls closing both ends of the street, so nobody walks off the map
  // the north end opens through the old town's gate to the ring street and the city beyond; the gate end stays closed
  blocks.push(new THREE.Box3(new THREE.Vector3(-30, -1, S - 12), new THREE.Vector3(30, 20, S - 1.5)));

  // ---- the flat: a lived-in two-room home, a hall, a kitchen along one wall, two windows on the street ----
  {
    const x0 = FRONT, x1 = FRONT + FLAT_D, zA = FLAT_Z0, zB = FLAT_Z1, hgt = 3.0, B = 0; // a 3 m ceiling, a 2.2 m door
    const inM = new THREE.MeshStandardMaterial({ color: 0xf6dfbc, roughness: 0.95 }); tex('plaster', [inM], [1, 1], '512');
    const outM = facadeMats[0][4];
    const floorM = over(new THREE.MeshStandardMaterial({ color: 0xc8956a, roughness: 0.7 }), 1); tex('planks', [floorM], [3, 3], '512');
    const fl = add(new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, zB - zA), floorM)); fl.rotation.x = -Math.PI / 2; fl.position.set((x0 + x1) / 2, FLOOR, (zA + zB) / 2); fl.receiveShadow = true; fl.userData.ground = false;
    // the rest of the block is solid: the neighbours' flats
    solid(box(12, h0(FLAT), zA - FLAT.z0, outM, FRONT + 6, h0(FLAT) / 2, (FLAT.z0 + zA) / 2));
    solid(box(12, h0(FLAT), FLAT.z1 - zB, outM, FRONT + 6, h0(FLAT) / 2, (zB + FLAT.z1) / 2));
    solid(box(12 - (x1 - x0), h0(FLAT), zB - zA, outM, x1 + (12 - (x1 - x0)) / 2, h0(FLAT) / 2, (zA + zB) / 2));
    box(x1 - x0, h0(FLAT) - hgt, zB - zA, outM, (x0 + x1) / 2, hgt + FLOOR + (h0(FLAT) - hgt - FLOOR) / 2, (zA + zB) / 2);
    const wall = (w: number, hh: number, d: number, x: number, y: number, z: number, m: THREE.Material) => solid(box(w, hh, d, m, x, y, z));
    // street wall: the door at z 64.6 to 66.2, the living room's windows at z 68 to 70.4 and 73.2 to 75.6
    wall(0.3, hgt, 64.6 - zA, x0, hgt / 2 + FLOOR, (zA + 64.6) / 2, outM);
    wall(0.3, hgt, 1.8, x0, hgt / 2 + FLOOR, 67.1, outM); wall(0.3, hgt, 2.8, x0, hgt / 2 + FLOOR, 71.8, outM); wall(0.3, hgt, zB - 75.6, x0, hgt / 2 + FLOOR, (75.6 + zB) / 2, outM);
    box(0.3, hgt - 2.2, 1.6, outM, x0, 2.2 + (hgt - 2.2) / 2 + FLOOR, 65.4);
    const glassM = new THREE.MeshStandardMaterial({ color: 0xbfd7e6, transparent: true, opacity: 0.15, roughness: 0.05 });
    for (const wz of [69.2, 74.4]) {
      wall(0.3, 1.0, 2.4, x0, 0.5 + FLOOR, wz, outM); box(0.3, hgt - 2.3, 2.4, outM, x0, 2.3 + (hgt - 2.3) / 2 + FLOOR, wz);
      box(0.08, 1.3, 2.4, glassM, x0, 1.65 + FLOOR, wz);
    }
    // inside: the hall and the kitchen to the left of the door, the living room under the windows; at the back a
    // bedroom and a bathroom behind a wall with two doorways
    const XB = x0 + 7.0; // the back wall of the living room
    wall(0.12, hgt, 64.8 - zA, XB, hgt / 2 + FLOOR, (zA + 64.8) / 2, inM); wall(0.12, hgt, 69.0 - 65.8, XB, hgt / 2 + FLOOR, (65.8 + 69.0) / 2, inM); // the bathroom's doorway is z 64.8 to 65.8
    for (const [dz0, dz1] of [[64.8, 65.8], [69.0, 71.2]]) box(0.12, hgt - 2.15, dz1 - dz0, inM, XB, 2.15 + (hgt - 2.15) / 2 + FLOOR, (dz0 + dz1) / 2); // lintels
    wall(0.12, hgt, zB - 71.2, XB, hgt / 2 + FLOOR, (71.2 + zB) / 2, inM); // living room | bedroom; the doorway is z 69 to 71.2
    wall(x1 - XB, hgt, 0.12, (XB + x1) / 2, hgt / 2 + FLOOR, 66.4, inM); // bathroom | bedroom
    // the kitchen: a counter along the wall by the door, a hob, a sink, a tall fridge, open shelves over them
    const ctrM = new THREE.MeshStandardMaterial({ color: 0x3a4a52, roughness: 0.6 }), topM = new THREE.MeshStandardMaterial({ color: 0xd8d0c4, roughness: 0.35 });
    box(4.2, 0.88, 0.62, ctrM, x0 + 3.0, 0.44 + FLOOR, zA + 0.47); blocks.push(new THREE.Box3(new THREE.Vector3(x0 + 0.9, 0, zA + 0.16), new THREE.Vector3(x0 + 5.1, 1.0, zA + 0.68))); // (its front 0.1 m in: you stand right at a counter) box(4.24, 0.04, 0.66, topM, x0 + 3.0, 0.9 + FLOOR, zA + 0.47);
    box(0.56, 0.02, 0.5, new THREE.MeshStandardMaterial({ color: 0x111214, roughness: 0.3, metalness: 0.4 }), x0 + 3.9, 0.93 + FLOOR, zA + 0.47);
    box(0.5, 0.06, 0.4, new THREE.MeshStandardMaterial({ color: 0xb8bcc0, roughness: 0.2, metalness: 0.9 }), x0 + 2.2, 0.9 + FLOOR, zA + 0.47);
    solid(box(0.7, 1.9, 0.66, new THREE.MeshStandardMaterial({ color: 0xe8e6e0, roughness: 0.3, metalness: 0.2 }), x0 + 5.5, 0.95 + FLOOR, zA + 0.45));
    for (const sy of [1.55, 1.95]) box(2.6, 0.04, 0.3, topM, x0 + 2.6, sy + FLOOR, zA + 0.2);
    wall(0.3, hgt, zB - zA, x1, hgt / 2 + FLOOR, (zA + zB) / 2, inM); wall(x1 - x0, hgt, 0.3, (x0 + x1) / 2, hgt / 2 + FLOOR, zA, inM); wall(x1 - x0, hgt, 0.3, (x0 + x1) / 2, hgt / 2 + FLOOR, zB, inM);
    const ceil = add(new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, zB - zA), inM)); ceil.rotation.x = Math.PI / 2; ceil.position.set((x0 + x1) / 2, hgt + FLOOR, (zA + zB) / 2);
    const lamp = top(new THREE.PointLight(0xffd9a0, rich ? 8 : 6, 9, 1.5)); lamp.position.set(x0 + 3.5, 2.7, 69.5);
    const fairy = add(new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.04, zB - zA - 0.6), ledMats[2])); fairy.position.set(x1 - 0.2, 2.8, (zA + zB) / 2);
    plane(1.6, 0.4, lit(canvasTex(512, 128, (g) => { g.fillStyle = '#20324a'; g.fillRect(0, 0, 512, 128); g.fillStyle = '#f2ead8'; g.font = '600 64px Rajdhani, sans-serif'; g.textAlign = 'center'; g.fillText('FLAT 4B', 256, 86); }), 0.3), x0 - 0.17, 2.55 + FLOOR, 65.4, -Math.PI / 2);
    // the morning's clutter: a small table, a sofa under the window, a bed in the corner, shelves, a kettle
    for (const [n, x, y, z, yaw, sc] of [
      ['dining_table', 13.2, FLOOR, 66.4, Math.PI / 2, 0.8], ['dining_chair_02', 13.2, FLOOR, 67.66, Math.PI, 1], ['sofa_02', 10.2, FLOOR, 71.8, Math.PI / 2, 0.9],
      ['old_bed_frame', 19.6, FLOOR, 73.6, Math.PI / 2, 0.9], ['wooden_bookshelf_worn', 16.2, FLOOR, 75.9, Math.PI, 0.85], ['drawer_cabinet', 20.6, FLOOR, 69.2, -Math.PI / 2, 0.85],
      ['vintage_electric_kettle', 13.5, TABLE_TOP, 67.0, 0.4, 1], ['wall_clock', x1 - 0.2, 2.2, 68.6, -Math.PI / 2, 1], ['potted_plant_02', 10.4, FLOOR, 76.0, 0, 0.8],
      ['ceiling_fan', x0 + 3.5, hgt + FLOOR - 0.05, 71.5, 0, 0.8], ['cardboard_box_01', 11.0, FLOOR, 64.7, 0.3, 0.8], ['wicker_basket_01', 18.0, FLOOR, 75.8, 0, 1],
    ] as [string, number, number, number, number, number][]) place(n, x, y, z, yaw, sc);
    // the ceiling fan as a roof for the follow camera (the Godot trial's take of main c4a1460d: leaving the flat the lens
    // passed through its blades): the camera stays under its sweep
    covers.push(new THREE.Box3(new THREE.Vector3(x0 + 3.5 - 0.8, hgt + FLOOR - 0.55, 71.5 - 0.8), new THREE.Vector3(x0 + 3.5 + 0.8, hgt + FLOOR, 71.5 + 0.8)));
    for (const b of [[13.215, 66.4, 0.56, 0.9], [13.2, 67.7, 0.23, 0.3], [10.2, 71.8, 0.5, 1.0], [19.6, 73.6, 0.9, 1.1], [16.2, 75.9, 1.0, 0.3], [20.6, 69.2, 0.4, 0.6]]) blocks.push(new THREE.Box3(new THREE.Vector3(b[0] - b[2], 0, b[1] - b[3]), new THREE.Vector3(b[0] + b[2], 1, b[1] + b[3])));
    // (the table, dining_table at 0.8, stands 0.70 m: its plate, kettle, mug and notebook were set at 0.63, inside the top)
    // on the kitchen counter, at its front edge ("Paratha is on the counter"): at the table's 0.70 m the hand could not reach
    // it standing, and the plate had been set at 0.63, inside the table top
    const plate = add(new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.11, 0.02, 24), new THREE.MeshStandardMaterial({ color: 0xf4f1ea, roughness: 0.4 }))); plate.position.set(10.95, KITCHEN_TOP + 0.01, KITCHEN_FRONT - 0.13); plate.name = 'plate'; plate.userData.keep = true;
    const para = add(new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.012, 24), new THREE.MeshStandardMaterial({ color: 0xd9a35a, roughness: 0.8 }))); para.position.set(10.95, KITCHEN_TOP + 0.026, KITCHEN_FRONT - 0.13); para.name = 'paratha'; para.userData.keep = true; jobBits.paratha = para;
    // Mum is on a video call from the tablet propped against the kettle (she was a voice from nowhere: the owner, 2026-11-29,
    // "out of nowhere Ammi is there"): its screen wakes and rings as you sit down to eat, her face on it while she talks
    { const tab = new THREE.Group(); tab.position.set(10.58, KITCHEN_TOP, 61.78); tab.rotation.y = 0.35; add(tab); tab.name = 'mumTablet'; tab.userData.keep = true;
      const body = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.17, 0.012), new THREE.MeshStandardMaterial({ color: 0x1b1d22, roughness: 0.35, metalness: 0.4 })); body.position.set(0, 0.085, 0); body.rotation.x = -0.28; tab.add(body);
      const scr = new THREE.Mesh(new THREE.PlaneGeometry(0.22, 0.15), new THREE.MeshBasicMaterial({ map: mumScreen(label), color: 0x0c0c0c, toneMapped: false })); scr.position.set(0, 0.085, 0.007); scr.rotation.x = -0.28; scr.name = 'mumScreen'; tab.add(scr); jobBits.mumScreen = scr;
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.16, 0.008), body.material); leg.position.set(0, 0.075, -0.05); leg.rotation.x = 0.4; tab.add(leg); }
    // and her note by the plate, in her hand
    { const note = plane(0.15, 0.11, new THREE.MeshStandardMaterial({ roughness: 0.9, map: canvasTex(256, 188, (g) => { g.fillStyle = '#fbf3d9'; g.fillRect(0, 0, 256, 188); g.fillStyle = '#2a3a8a'; g.font = 'italic 600 21px Barlow, "Noto Sans Devanagari", "Noto Nastaliq Urdu", sans-serif'; label('city.note.mum').split('|').forEach((l, i) => g.fillText(l, 14, 34 + i * 30, 228)); }) }), 11.28, KITCHEN_TOP + 0.003, 62.0, 0);
      note.rotation.set(-Math.PI / 2, 0, 0.15); note.name = 'mumNote'; note.userData.keep = true; }
    // the bag open on the counter, the jacket folded beside it (where her note says); the jacket on his left, the bag on his
    // right: the right hand works out from his middle towards the job's shot (it crossed his front to a bag on his left)
    const bag = box(0.44, 0.36, 0.28, new THREE.MeshStandardMaterial({ color: 0x2c4a6a, roughness: 0.8 }), 12.88, KITCHEN_TOP + 0.18, KITCHEN_FRONT - 0.2); bag.name = 'bag'; bag.userData.keep = true; jobBits.bag = bag;
    const jacket = box(0.36, 0.06, 0.3, new THREE.MeshStandardMaterial({ color: 0x7a3b2e, roughness: 0.95 }), 12.42, KITCHEN_TOP + 0.03, KITCHEN_FRONT - 0.16); jacket.rotation.y = 0.15; jacket.name = 'jacket'; jacket.userData.keep = true; jobBits.jacket = jacket;
    const rug = add(new THREE.Mesh(new THREE.PlaneGeometry(2.2, 1.6), over(new THREE.MeshStandardMaterial({ roughness: 1, map: canvasTex(512, 352, (g) => {
      g.fillStyle = '#8e2b2b'; g.fillRect(0, 0, 512, 352); g.strokeStyle = '#e8c27a'; g.lineWidth = 14; g.strokeRect(20, 20, 472, 312);
      g.fillStyle = '#e8c27a'; g.beginPath(); g.moveTo(256, 110); g.lineTo(330, 176); g.lineTo(256, 242); g.lineTo(182, 176); g.closePath(); g.fill();
    }) }), 3))); rug.rotation.x = -Math.PI / 2; rug.position.set(12.4, FLOOR, 68.8); rug.userData.ground = false;
    const poster = (title: string, bg: string, fg: string, x: number, z: number, yaw: number) => plane(0.8, 1.1, new THREE.MeshStandardMaterial({ roughness: 0.6, map: canvasTex(256, 360, (g) => {
      g.fillStyle = bg; g.fillRect(0, 0, 256, 360); g.fillStyle = fg; g.font = '700 34px Rajdhani, sans-serif'; g.textAlign = 'center';
      title.split('|').forEach((l, i) => g.fillText(l, 128, 70 + i * 40, 232));
      for (let i = 0; i < 6; i++) { g.beginPath(); g.arc(40 + i * 35, 260, 14, 0, Math.PI * 2); g.fill(); g.fillRect(28 + i * 35, 276, 24, 40); }
    }) }), x, 1.9 + FLOOR, z, yaw);
    poster('TARAVEL|TITANS|CUP FINAL', '#0d3b66', '#f4d35e', 12.0, zB - 0.17, Math.PI); poster('SIX|LINEAGES|ONE BRAIN CELL', '#ff5d8f', '#ffffff', x0 + 6.9, 74.0, -Math.PI / 2);
    // lived in: the bed made (badly), a wardrobe, the telly on a low bench facing the sofa, cushions, shoes by the door,
    // pans and a jug in the kitchen, and a bathroom with a toilet, a basin under a mirror, a shower and a towel
    const white = new THREE.MeshStandardMaterial({ color: 0xf2f0ea, roughness: 0.25 }), chrome = new THREE.MeshStandardMaterial({ color: 0xc8ccd0, roughness: 0.15, metalness: 0.9 });
    const woodM = new THREE.MeshStandardMaterial({ color: 0x5a3e2b, roughness: 0.7 });
    // the bed (its frame is 0.9 by 2 m, along the back wall): mattress, a rumpled duvet, a pillow
    box(1.75, 0.18, 0.8, new THREE.MeshStandardMaterial({ color: 0xe9e4da, roughness: 0.9 }), 19.65, FLOOR + 0.36, 73.6);
    const duvet = box(1.25, 0.1, 0.86, new THREE.MeshStandardMaterial({ color: 0x3f6f8f, roughness: 0.95 }), 19.35, FLOOR + 0.48, 73.62); duvet.rotation.z = 0.03; duvet.rotation.y = 0.04;
    box(0.36, 0.12, 0.62, white, 20.35, FLOOR + 0.5, 73.6);
    // the wardrobe against the bedroom's street-end wall, a rug by the bed
    place('painted_wooden_cabinet', 17.6, FLOOR, zB - 0.62, Math.PI, 1.35);
    blocks.push(new THREE.Box3(new THREE.Vector3(16.8, 0, zB - 1.1), new THREE.Vector3(18.4, 2, zB)));
    const mat2 = add(new THREE.Mesh(new THREE.PlaneGeometry(1.4, 0.8), over(new THREE.MeshStandardMaterial({ color: 0x9a8f7a, roughness: 1 }), 3))); mat2.rotation.x = -Math.PI / 2; mat2.position.set(19.5, FLOOR, 72.6); mat2.userData.ground = false;
    // the living room: a low bench with the telly, facing the sofa; cushions on the sofa
    solid(box(0.42, 0.42, 1.2, woodM, 16.15, FLOOR + 0.21, 71.85));
    place('television_02', 16.1, FLOOR + 0.42, 71.85, -Math.PI / 2, 1.3);
    if (rich) place('throw_pillows_01', 9.95, FLOOR + 0.36, 71.8, Math.PI / 2, 0.75);
    // shoes by the door, a coat hook with a scarf
    for (const [sx, sz, c] of [[9.85, 63.6, 0x2a2a2e], [9.85, 63.95, 0x2a2a2e], [10.25, 63.7, 0xc94f3a], [10.25, 64.02, 0xc94f3a]] as [number, number, number][]) box(0.26, 0.09, 0.11, new THREE.MeshStandardMaterial({ color: c, roughness: 0.8 }), sx, FLOOR + 0.045, sz);
    box(0.05, 0.75, 0.32, new THREE.MeshStandardMaterial({ color: 0xd9b44a, roughness: 0.95 }), x0 + 0.2, FLOOR + 1.3, 63.0);
    // the kitchen counter: a jug, a bowl, the pan on the hob; a vase on the shelf; a notebook and a mug on the table
    if (rich) {
      place('jug_01', 14.4, FLOOR + 0.92, zA + 0.42, 0.6, 0.9); place('wooden_bowl_01', 14.0, FLOOR + 0.92, zA + 0.4, 0, 0.8);
      place('brass_pan_01', 13.4, FLOOR + 0.94, zA + 0.47, 1.4, 1); place('ceramic_vase_01', 11.2, FLOOR + 1.57, zA + 0.2, 0, 0.6);
      place('binder_notebook', 13.45, TABLE_TOP, 66.35, 0.3, 0.9); place('desk_lamp_arm_01', 20.6, FLOOR + 1.6, 68.85, -Math.PI / 2, 0.6);
      place('book_encyclopedia_set_01', 20.55, FLOOR + 1.6, 69.15, -Math.PI / 2, 1);
    }
    const mug = add(new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.04, 0.1, 16), new THREE.MeshStandardMaterial({ color: 0xc23b2e, roughness: 0.5 }))); mug.position.set(13.58, TABLE_TOP + 0.05, 66.7);
    // the bathroom (x 16.5 to 21, z 61.4 to 66.4): toilet in the far corner, basin and mirror on the back wall, a shower
    // tray with a glass screen by the bedroom wall, a towel on a rail, a bath mat, a cleaner by the toilet
    const bowl = add(new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.16, 0.4, 20), white)); bowl.position.set(20.45, FLOOR + 0.2, 62.3); bowl.castShadow = true;
    box(0.2, 0.42, 0.44, white, 20.78, FLOOR + 0.55, 62.3); box(0.42, 0.03, 0.4, white, 20.42, FLOOR + 0.415, 62.3);
    const ped = add(new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.12, 0.78, 16), white)); ped.position.set(18.4, FLOOR + 0.39, zA + 0.32);
    box(0.56, 0.14, 0.42, white, 18.4, FLOOR + 0.84, zA + 0.36); box(0.03, 0.12, 0.03, chrome, 18.4, FLOOR + 0.96, zA + 0.2);
    place('ornate_mirror_01', 18.4, FLOOR + 1.55, zA + 0.16, 0, 1);
    box(0.9, 0.06, 0.9, white, 20.5, FLOOR + 0.03, 65.85);
    box(0.02, 1.9, 0.9, new THREE.MeshStandardMaterial({ color: 0xcfe4ec, transparent: true, opacity: 0.18, roughness: 0.05 }), 20.03, FLOOR + 1.0, 65.85);
    box(0.04, 0.04, 0.3, chrome, 20.9, FLOOR + 2.05, 65.85); box(0.14, 0.03, 0.14, chrome, 20.8, FLOOR + 2.0, 65.85);
    box(0.6, 0.02, 0.02, chrome, 17.3, FLOOR + 1.2, zA + 0.18); box(0.5, 0.55, 0.03, new THREE.MeshStandardMaterial({ color: 0xd2694a, roughness: 1 }), 17.3, FLOOR + 0.95, zA + 0.2);
    const bm = add(new THREE.Mesh(new THREE.PlaneGeometry(0.7, 0.45), over(new THREE.MeshStandardMaterial({ color: 0x6f9a8f, roughness: 1 }), 3))); bm.rotation.x = -Math.PI / 2; bm.position.set(18.4, FLOOR, zA + 1.0); bm.userData.ground = false;
    if (rich) place('multi_cleaner_bottle', 20.0, FLOOR, 61.8, 0.5, 1);
    for (const b of [[20.5, 62.3, 0.4, 0.3], [18.4, zA + 0.35, 0.3, 0.25], [16.15, 71.85, 0.25, 0.65]]) blocks.push(new THREE.Box3(new THREE.Vector3(b[0] - b[2], 0, b[1] - b[3]), new THREE.Vector3(b[0] + b[2], 1, b[1] + b[3])));
  }

  for (const sh of SHOPS) pool(sh.side * (FRONT - 1.6), sh.z, 3.6);

  // ---- street life: lamps, stalls, the chai stall, furniture ----
  for (let z = S + 10; z < N - 4; z += 14) for (const sd of [-1, 1]) {
    const lz = z + (sd > 0 ? 7 : 0);
    place(rnd() < 0.5 ? 'street_lamp_01' : 'street_lamp_02', sd * 4.8, FLOOR, lz, sd > 0 ? -Math.PI / 2 : Math.PI / 2);
    pool(sd * 4.6, lz, 2.6);
    const head = add(new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(0xffd9a0).multiplyScalar(3), toneMapped: false }))); head.position.set(sd * 4.2, 4.5, lz);
    blocks.push(new THREE.Box3(new THREE.Vector3(sd * 4.8 - 0.2, 0, lz - 0.2), new THREE.Vector3(sd * 4.8 + 0.2, 5, lz + 0.2)));
  }
  // the chai stall: a brass pot on a table, the tea set, plastic chairs that have seen things
  for (const [n, x, y, z, yaw] of [
    ['round_wooden_table_01', 6.4, FLOOR, 12.6, 0], ['brass_pot_01', 6.4, FLOOR + 0.75, 12.6, 0], ['pot_enamel_01', 6.6, FLOOR + 0.75, 12.2, 0], ['tea_set_01', 7.6, FLOOR, 10.6, 0],
    ['plastic_monobloc_chair_01', 5.3, FLOOR, 12.0, 1.2], ['plastic_monobloc_chair_01', 5.5, FLOOR, 13.6, 2.1], ['plastic_monobloc_chair_01', 6.9, FLOOR, 10.4, -0.4],
    ['folding_wooden_stool', 7.2, FLOOR, 14.2, 0.3], ['caged_hanging_light', 8.9, 2.75, 13.4, 0.6], ['caged_hanging_light', 7.8, 2.9, 12.8, 0],
  ] as [string, number, number, number, number][]) place(n, x, y, z, yaw);
  blocks.push(new THREE.Box3(new THREE.Vector3(5.85, 0, 12.05), new THREE.Vector3(6.95, 1, 13.15))); // (round_wooden_table_01: a 0.7 m top over its legs; you stand at its edge)
  // fruit stalls in the middle stretch, under striped canopies
  const canopyM = new THREE.MeshStandardMaterial({ map: stripeSet.t, side: THREE.DoubleSide });
  for (const [x, z] of [[-6.4, 18], [6.4, 26], [-6.4, -20], [6.4, -26]] as [number, number][]) {
    for (const [n, dx, dy, dz, yaw] of [['wooden_crate_01', 0, 0, 0, 0.2], ['wooden_crate_01', 0, 0, 1, -0.1], ['wicker_basket_01', 0, 0.55, 0, 0], ['wicker_basket_02', 0, 0.55, 1, 0]] as [string, number, number, number, number][]) place(n, x + dx, FLOOR + dy, z + dz, yaw);
    for (const f of ['food_apple_01', 'food_pomegranate_01', 'food_lime_01', 'food_pears_asian_01']) place(f, x + (rnd() - 0.5) * 0.3, FLOOR + 0.72, z + rnd() * 1.0, rnd() * 6);
    const canopy = add(new THREE.Mesh(stripeSet.tile(new THREE.PlaneGeometry(2.2, 2.8), (x > 0 ? 1 : 0) + (z > 0 ? 2 : 0), true), canopyM));
    canopy.rotation.set(-Math.PI / 2 + 0.12, 0, 0); canopy.position.set(x, 2.4, z + 0.5); canopy.castShadow = true; cover(canopy);
    for (const dz of [-0.8, 1.8]) for (const dx of [-0.95, 0.95]) box(0.05, 2.3, 0.05, railM, x + dx, 1.2, z + dz);
    blocks.push(new THREE.Box3(new THREE.Vector3(x - 0.95, 0, z - 0.8), new THREE.Vector3(x + 0.95, 2, z + 1.8)));
  }
  if (rich) for (const [n, x, y, z, yaw] of [
    ['metal_trash_can', 5, FLOOR, 36, 0], ['metal_trash_can', -5, FLOOR, -12, 0], ['utility_box_01', -9, FLOOR, 22, Math.PI / 2], ['power_box_01', 9.3, 2.2, 3, -Math.PI / 2],
    ['fire_hydrant', 4.8, FLOOR, -2, 0], ['modular_street_seating', -6.5, FLOOR, -48, Math.PI / 2], ['painted_wooden_bench', 6.5, FLOOR, -52, -Math.PI / 2],
    ['planter_box_01', -6.2, FLOOR, 50, 0], ['potted_plant_02', 8.6, FLOOR, 47.8, 0], ['potted_plant_02', 8.6, FLOOR, 40.2, 0], ['plastic_crate_01', -8.6, FLOOR, 27, 0.3],
    ['plastic_crate_02', -8.6, FLOOR, 27.6, -0.2], ['cardboard_box_01', -8.3, FLOOR, 32.6, 0.5], ['cardboard_box_01', -8.6, FLOOR, 33.2, 1.1], ['trashbag', 5.2, FLOOR, 36.7, 0],
    ['security_light', -9.3, 3.0, 30, Math.PI / 2],
  ] as [string, number, number, number, number][]) place(n, x, y, z, yaw);

  // cars parked along the kerbs (drawn with the traffic below: the same saloon, cars.ts)
  // No cars parked in the bazaar's road any more: with two lanes, the sky-rail's pylons on the middle line and the stalls'
  // mats at the kerbs, an 8 m street has no room for them (at x 3.2 with the lanes at 1.7 every passing car drove 0.4 m
  // through every parked one; the owner, 2026-11-29: cars through the fountain)
  const parkedAt: [number, number, number][] = [];
  for (const [x, z] of parkedAt) blocks.push(new THREE.Box3(new THREE.Vector3(x - 0.95, 0, z - 2.4), new THREE.Vector3(x + 0.95, 1.5, z + 2.4)));
  // stalls spilling onto the road: mats of goods at the kerb
  const kerbMatM = over(new THREE.MeshStandardMaterial({ map: stripeSet.t, roughness: 1 }), 3);
  for (const [x, z] of (rich ? [[3.3, 30], [-3.3, 10], [3.3, -32], [-3.3, -1], [3.3, 48]] : [[3.3, 30], [-3.3, -1]]) as [number, number][]) {
    const mat = add(new THREE.Mesh(stripeSet.tile(new THREE.PlaneGeometry(1.3, 2.4), Math.abs(Math.round(z)) % awnings.length, true), kerbMatM)); mat.rotation.x = -Math.PI / 2; mat.position.set(x, 0, z); mat.userData.ground = false;
    for (const [n, dx, dz] of [['wicker_basket_01', 0, -0.6], ['plastic_crate_01', 0, 0.5], ['food_apple_01', 0.1, -0.6]] as [string, number, number][]) place(n, x + dx, n.startsWith('food') ? 0.3 : 0, z + dz, rnd() * 6);
    place('plastic_monobloc_chair_01', x + Math.sign(x) * 0.2, 0, z + 1.6, Math.sign(x) > 0 ? -Math.PI / 2 : Math.PI / 2);
    blocks.push(new THREE.Box3(new THREE.Vector3(x - 0.65, 0, z - 1.2), new THREE.Vector3(x + 0.65, 0.9, z + 2.1)));
  }
  // hanging signs at every height, sticking out over the pavement
  {
    const names = ['Sharma Nano-Tailors', 'Noor Holo-Opticals', 'Nebula Bytes', 'Lunar Lassi', 'Qmail Repairs', 'Gupta Hover Parts', 'Meera Laser Mehndi', 'Kaju Orbital Dry Fruits', 'Zaika Zero-G Rolls', 'Raju Neural SIMs', 'Pyaar Holo-Photos', 'Saturn Sweets'];
    const cols = ['#ffd36e', '#7fd8ff', '#ff6ec7', '#b6ff6e', '#ffffff', '#ff9f6e'];
    // one material for all of them: their canvases are stacked once the loop has drawn them
    // two faces back to back, each read from its own side (a two-sided material showed the name mirrored from behind)
    const hangM = new THREE.MeshStandardMaterial({ emissive: 0xffffff, emissiveIntensity: 0.9 }), hangG = twoFaced(new THREE.PlaneGeometry(1.6, 0.6));
    const hung: [THREE.Mesh, HTMLCanvasElement][] = [];
    for (let i = 0, n = rich ? 22 : 10; i < n; i++) {
      const side = i % 2 ? 1 : -1, z = N - 6 - (i / n) * (N - S - 14) + (rnd() - 0.5) * 3, y = 3.0 + rnd() * 4.5;
      const t = canvasTex(256, 96, (g) => { const c = cols[i % cols.length]; g.fillStyle = '#1b1b24'; g.fillRect(0, 0, 256, 96); g.strokeStyle = c; g.lineWidth = 5; g.strokeRect(4, 4, 248, 88); g.fillStyle = c; g.font = '700 30px Rajdhani, sans-serif'; g.textAlign = 'center'; g.fillText(names[i % names.length], 128, 58, 236); });
      const sg = add(new THREE.Mesh(hangG.clone(), hangM)); hung.push([sg, canvasOf(t)]);
      sg.position.set(side * (FRONT - 0.9), y, z); sg.userData.ground = false;
      box(0.9, 0.04, 0.04, railM, side * (FRONT - 0.45), y + 0.32, z).castShadow = false;
    }
    const hs = stack(hung.map(([, c]) => c)); hangM.map = hangM.emissiveMap = hs.t;
    hung.forEach(([m], i) => hs.tile(m.geometry, i));
  }

  // overhead: cables sagging across the street, and bunting on every other one
  if (rich) {
    // every cable one line set, and all the bunting one instanced mesh (they were a draw and a material per cable)
    const cableM = new THREE.LineBasicMaterial({ color: 0x222222 });
    const seg: THREE.Vector3[] = [], flagAt: THREE.Matrix4[] = [], flagCol: THREE.Color[] = [];
    let c = 0;
    for (let z = S + 12; z < N - 6; z += 7, c++) {
      const pts: THREE.Vector3[] = []; const y0 = 6.5 + rnd() * 1.5;
      for (let i = 0; i <= 16; i++) { const t = i / 16; pts.push(new THREE.Vector3(-FRONT + t * 2 * FRONT, y0 - Math.sin(t * Math.PI) * 0.9, z)); }
      for (let i = 0; i < 16; i++) seg.push(pts[i], pts[i + 1]);
      if (c % 2 === 0) for (let i = 1; i < 16; i++) {
        const p = pts[i];
        flagAt.push(new THREE.Matrix4().compose(new THREE.Vector3(p.x, p.y - 0.28, p.z), new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.PI, 0, 0)), new THREE.Vector3(1, 1, 0.15)));
        flagCol.push(new THREE.Color(pick([0xe74c3c, 0xf1c40f, 0x2ecc71, 0x3498db, 0xe67e22, 0x9b59b6])));
      }
    }
    add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(seg), cableM));
    const flags = new THREE.InstancedMesh(new THREE.ConeGeometry(0.22, 0.45, 3), new THREE.MeshStandardMaterial({ roughness: 0.9, side: THREE.DoubleSide }), Math.max(1, flagAt.length));
    flagAt.forEach((m, i) => { flags.setMatrixAt(i, m); flags.setColorAt(i, flagCol[i]); });
    flags.count = flagAt.length; add(flags);
  }

  // ---- traffic: taxis and cars down both lanes of the bazaar; they wait for you if you are in the way. Three
  // instanced draws (bodies, glass, lamps) for all of them and the parked ones ----
  // The cars drive a loop: down the west lane, round a turning circle at the top of the square, up the east lane and
  // round again in front of the flat. The square south of it is for people (2026-11-29, the owner: "the fountain is in
  // the middle of the road lol, cars are passing through it"): the cars ran the street's whole length and wrapped, through
  // the fountain, the tram at its stop and the ring-light job, and through the parked cars beside their lanes.
  const LOOP = carLoop();
  const traffic: { x: number; z: number; v: number; yaw: number; s: number; speed: number; col: THREE.Color }[] = [];
  const NCAR = rich ? 10 : 5, CK = carKit();
  const carMeshes = [new THREE.InstancedMesh(CK.bodyG, CK.carBodyM, NCAR + parkedAt.length), new THREE.InstancedMesh(CK.glassG, CK.carGlassM, NCAR + parkedAt.length), new THREE.InstancedMesh(CK.lightG, CK.carLightM, NCAR + parkedAt.length)];
  const cars = carMeshes[0];
  const carCols = [0xf4f4f6, 0xffb347, 0x2c3e94, 0xc0392b, 0x16a085, 0x1b1b1f, 0xf2d64b];
  for (let i = 0; i < NCAR; i++) {
    const c = { x: 0, z: 0, v: 1, yaw: 0, s: (i + rnd() * 0.5) * LOOP.length / NCAR, speed: 6 + rnd() * 4, col: new THREE.Color(carCols[i % carCols.length]) };
    LOOP.at(c.s, c); traffic.push(c);
    cars.setColorAt(i, traffic[i].col);
  }
  for (const m of carMeshes) { m.castShadow = tier > 0 && m !== carMeshes[2]; m.frustumCulled = false; m.matrixAutoUpdate = false; add(m); }
  parkedAt.forEach(([x, z, c], i) => {
    const M0 = new THREE.Matrix4().compose(new THREE.Vector3(x, 0.02, z), new THREE.Quaternion().setFromAxisAngle(UP, x < 0 ? Math.PI : 0), new THREE.Vector3(1, 1, 1));
    for (const m of carMeshes) m.setMatrixAt(NCAR + i, M0); cars.setColorAt(NCAR + i, new THREE.Color(c));
  });
  const CM = new THREE.Matrix4(), CQ = new THREE.Quaternion(), CP = new THREE.Vector3(), C1 = new THREE.Vector3(1, 1, 1), YAX = new THREE.Vector3(0, 1, 0);
  const PT = { x: 0, z: 0, yaw: 0, v: 0 };
  const drive = (dt: number, _time: number) => {
    traffic.forEach((c, i) => {
      // slow for you, or for the car ahead on the loop
      let gap = 99;
      // (only someone past its front bumper, 2.4 m from its middle and a body's width more: one beside the body is not in
      // its way. Counted from its middle, a car stopped for you with you at its front wheel and waited there for good while
      // its side kept you from crossing: the P9 take, stuck behind it at (-0.4, -49) for five minutes)
      const FRONT = 2.7, fx = Math.sin(c.yaw), fz = Math.cos(c.yaw);
      const inWay = (x: number, z: number, side: number) => { const dx = x - c.x, dz = z - c.z, al = dx * fx + dz * fz; return Math.abs(dx * fz - dz * fx) < side ? al : -1; };
      if (you) {
        const ux = you.position.x, uz = you.position.z, ahead = inWay(ux, uz, 1.6); if (ahead > FRONT) gap = Math.min(gap, ahead - 4.0);
        // and along its own way ahead, not only straight on: round a turning circle its heading points off the curve, so
        // a car rounding it came on at speed and passed a hand's breadth from you in the road (GPU take after3). It stops
        // with its nose a metre and more short of where its path comes nearest you, and passes no nearer than 1.9 m from
        // its middle to you (round the circles 2.5: its nose swings out)
        if ((ux - c.x) ** 2 + (uz - c.z) ** 2 < 17 * 17) for (let a = 1; a <= 15; a += 0.5) {
          LOOP.at(c.s + a, PT); const r = PT.z < LOOP_S + 0.5 || PT.z > LOOP_N - 0.5 || Math.abs(PT.x) > CAR_LANE + 0.05 ? 2.5 : 1.9;
          if ((ux - PT.x) ** 2 + (uz - PT.z) ** 2 < r * r) { gap = Math.min(gap, a - 3.4); break; }
        }
      }
      for (const o of traffic) if (o !== c) { const ahead = (o.s - c.s + LOOP.length) % LOOP.length; if (ahead > 0) gap = Math.min(gap, ahead - 6.5); }
      // and for anyone in its way: a card of the crowd, a body walking one, a townsperson (cars never pass through people)
      for (const q of dense.cards) { const ahead = inWay(q.x, q.z, 1.5); if (ahead > FRONT && ahead < 16) gap = Math.min(gap, ahead - 4.2); }
      for (const q of people) if (q.fig.root.visible) { const ahead = inWay(q.pos.x, q.pos.z, 1.5); if (ahead > FRONT && ahead < 16) gap = Math.min(gap, ahead - 4.2); }
      // round the turning circles at a walking pace
      const want = gap < 1 ? 0 : Math.min(c.speed * LOOP.pace(c.s), gap * 0.9);
      c.s = (c.s + want * dt) % LOOP.length;
      LOOP.at(c.s, c);
      CP.set(c.x, 0.02, c.z); CQ.setFromAxisAngle(YAX, c.yaw); CM.compose(CP, CQ, C1);
      for (const m of carMeshes) m.setMatrixAt(i, CM);
    });
    for (const m of carMeshes) m.instanceMatrix.needsUpdate = true;
  };

  // ---- the tram at its stop, and the shelter ----
  {
    const stopM = lit(sign('Tram 7: Spaceport', '#0f7d74', '#ffffff'), 0.4);
    const tram = add(new THREE.Group());
    // A tram, not a white capsule (the owner's v4 clips: its white side and nose filled the view like a slab): a teal
    // lower body with a gold stripe, cream upper panels between six windows a side, panel seams, two doors on the
    // pavement side, a raked windscreen, headlights and the destination board at each end, a grey roof with its
    // equipment and pantograph, dark skirts over the bogies. Each material's parts are merged into one mesh.
    const tramM = {
      liv: new THREE.MeshStandardMaterial({ color: 0x0f7d74, roughness: 0.45, metalness: 0.3 }),
      cream: new THREE.MeshStandardMaterial({ color: 0xe9dfc6, roughness: 0.55, metalness: 0.1 }),
      // dark glass with a faint warm inside (at 0.32 the Web clips read them as beige panels). Still beige at 0.1 on Web:
      // a sharp, metal-like pane mirrored the hazy bright horizon of the sky map, the same flat colour in every window.
      // Now it mirrors a quarter as much, so the dark of the car shows and the street's lights still glint
      glass: Object.assign(new THREE.MeshStandardMaterial({ color: 0x0a1218, emissive: 0xffd9a0, emissiveIntensity: 0.06, roughness: 0.12, metalness: 0.35 }), {
        // (envMapIntensity is overridden by the scene's environmentIntensity: the sky map's light is scaled in the shader)
        onBeforeCompile(this: THREE.Material, sh: THREE.WebGLProgramParametersWithUniforms) { sh.fragmentShader = sh.fragmentShader.replace('#include <lights_fragment_maps>', '#include <lights_fragment_maps>\n  radiance *= 0.25; iblIrradiance *= 0.25;'); nearFade(this, sh); },
      }),
      trim: new THREE.MeshStandardMaterial({ color: 0x2b3036, roughness: 0.6, metalness: 0.4 }),
      roof: new THREE.MeshStandardMaterial({ color: 0x8e979f, roughness: 0.5, metalness: 0.5 }),
      gold: new THREE.MeshStandardMaterial({ color: 0xd9a441, roughness: 0.35, metalness: 0.7 }),
      lamp: new THREE.MeshBasicMaterial({ color: new THREE.Color(0xfff2d0).multiplyScalar(2.2), toneMapped: false }),
    };
    const tg: Record<keyof typeof tramM, THREE.BufferGeometry[]> = { liv: [], cream: [], glass: [], trim: [], roof: [], gold: [], lamp: [] };
    const bx = (k: keyof typeof tramM, w: number, h: number, d: number, x: number, y: number, z: number, rx = 0) => {
      const g = new THREE.BoxGeometry(w, h, d); if (rx) g.rotateX(rx); g.translate(x, y, z); tg[k].push(g);
    };
    const W = 2.5, L = 12.2, hw = W / 2;
    bx('trim', W - 0.2, 0.42, L - 1.2, 0, 0.36, 0); // skirts over the bogies
    bx('liv', W, 1.0, L, 0, 1.05, 0); // lower body
    bx('cream', W, 1.55, L, 0, 2.32, 0); // upper body
    bx('gold', W + 0.02, 0.07, L + 0.02, 0, 1.56, 0); // the stripe
    bx('trim', W + 0.02, 0.05, L + 0.02, 0, 0.56, 0); // the rubbing strip
    bx('roof', W - 0.12, 0.16, L - 0.2, 0, 3.17, 0);
    bx('roof', 1.3, 0.32, 2.6, 0, 3.4, -2.6); bx('roof', 1.1, 0.26, 1.8, 0, 3.38, 3.2); // roof equipment
    // the pantograph: two arms in a diamond, the bow across the top
    bx('trim', 0.06, 0.06, 1.3, 0.35, 3.75, -0.4, 0.55); bx('trim', 0.06, 0.06, 1.3, -0.35, 3.75, -0.4, 0.55);
    bx('trim', 0.06, 0.06, 1.3, 0.35, 4.2, -0.4, -0.55); bx('trim', 0.06, 0.06, 1.3, -0.35, 4.2, -0.4, -0.55);
    bx('trim', 1.5, 0.05, 0.08, 0, 4.48, -0.4);
    for (const sd of [-1, 1]) {
      const xs = sd * (hw + 0.005);
      // six windows a side with cream pillars between; the pavement side (-x) has its two doors in the 2nd and 5th bays
      for (let i = 0; i < 6; i++) {
        const z = -L / 2 + 1.25 + i * ((L - 2.5) / 5);
        if (sd < 0 && (i === 1 || i === 4)) {
          bx('glass', 0.02, 2.0, 1.22, xs, 1.55, z); // the door's two glazed leaves
          bx('trim', 0.03, 2.08, 0.05, xs, 1.55, z); bx('liv', 0.03, 0.06, 1.34, xs, 2.6, z); bx('liv', 0.03, 2.1, 0.06, xs, 1.55, z - 0.64); bx('liv', 0.03, 2.1, 0.06, xs, 1.55, z + 0.64);
        } else bx('glass', 0.02, 0.95, 1.55, xs, 2.25, z);
        // panel seams on the lower body
        bx('trim', 0.02, 0.9, 0.025, sd * (hw + 0.008), 1.03, z + (L - 2.5) / 10);
      }
      bx('trim', 0.02, 0.04, L - 0.4, sd * (hw + 0.008), 2.95, 0); // the seam under the roof
    }
    // the ends: a raked windscreen, the board over it (the stop's own sign texture), two headlights
    for (const e of [-1, 1]) {
      const ze = e * (L / 2);
      bx('cream', W - 0.1, 1.5, 0.5, 0, 2.3, ze + e * 0.15, e * 0.12); // raked upper nose
      bx('liv', W - 0.04, 1.0, 0.5, 0, 1.05, ze + e * 0.15);
      bx('glass', W - 0.5, 1.05, 0.04, 0, 2.2, ze + e * 0.42, e * 0.12);
      bx('trim', W - 0.3, 0.08, 0.06, 0, 1.62, ze + e * 0.41); // bumper line
      for (const lx of [-0.8, 0.8]) bx('lamp', 0.32, 0.14, 0.04, lx, 1.05, ze + e * 0.42);
      bx('trim', W - 0.2, 0.32, 0.3, 0, 0.4, ze + e * 0.25); // the coupler fairing
    }
    for (const k of Object.keys(tg) as (keyof typeof tramM)[]) {
      const m = new THREE.Mesh(mergeGeometries(tg[k]), tramM[k]); for (const g of tg[k]) g.dispose();
      m.castShadow = k !== 'lamp' && k !== 'glass'; m.receiveShadow = k === 'liv' || k === 'cream'; tram.add(m);
    }
    // the destination boards, both ends (the stop's sign texture, no new canvas)
    for (const e of [-1, 1]) { const b = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 0.28), stopM); b.position.set(0, 2.92, e * (L / 2 + 0.43)); b.rotation.y = e > 0 ? 0 : Math.PI; tram.add(b); }
    // the cyan glow under it, as before
    { const o = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.08, 10), new THREE.MeshBasicMaterial({ color: new THREE.Color(0x6ff7ff).multiplyScalar(2.5), toneMapped: false })); o.position.set(0, 0.12, 0); tram.add(o); }
    // at the bottom of the bazaar, on its track, short of the junction: from the crowd (-5.5, 0) it is 25 m off, not
    // beside the camera; the stall at z -20 and the lamps are clear of it, so the pavement beside it stays open (at z -17
    // it closed the way south between the stall, the friend and the shelter, and walkers stuck there). No roofed shelter
    // any more: its roof held the follow camera down and filled the top of the view. A stop pole at the kerb instead,
    // in the lamps' line, out of the walkers' way
    tram.position.set(-2.2, 0, TRAM_Z);
    blocks.push(new THREE.Box3(new THREE.Vector3(-3.5, 0, TRAM_Z - 6.5), new THREE.Vector3(-0.9, 3.5, TRAM_Z + 6.5)));
    const shelter = add(new THREE.Group()); shelter.position.set(-4.8, FLOOR, TRAM_Z - 3.2);
    { const p = new THREE.Mesh(new THREE.BoxGeometry(0.09, 2.7, 0.09), railM); p.position.set(0, 1.35, 0); shelter.add(p); }
    blocks.push(new THREE.Box3(new THREE.Vector3(-5.0, 0, TRAM_Z - 3.4), new THREE.Vector3(-4.6, 3, TRAM_Z - 3.0)));
    // a board each way (one double-sided plane read backwards from the south: the v5 clip)
    for (const ry of [Math.PI / 2, -Math.PI / 2]) { const stop = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 0.45), stopM); stop.position.set(ry > 0 ? 0.01 : -0.01, 2.55, 0); stop.rotation.y = ry; shelter.add(stop); }
  }

  // ---- the square, the fountain, the gate and the liner ----
  // in the square, where the street is for people now (the cars turn at the bollards); its collision round, not the
  // 5.2 m square box it was (you stood half a metre off its rim on the diagonal)
  const fountain = add(new THREE.Mesh(new THREE.CylinderGeometry(2.4, 2.45, 0.7, 40), parapetM)); fountain.position.set(0, 0.35, -44); fountain.castShadow = fountain.receiveShadow = true;
  for (const [hx2, hz2] of [[1.73, 1.73], [2.4, 0.95], [0.95, 2.3]]) blocks.push(new THREE.Box3(new THREE.Vector3(-hx2, 0, -44 - hz2), new THREE.Vector3(hx2, 0.7, -44 + hz2)));
  // the square dressed as a place to sit: benches facing the fountain either side, planters down the old road bed
  for (const [bx, bz, by] of [[-3.3, -47.5, Math.PI / 2], [3.3, -47.5, -Math.PI / 2]] as number[][]) { place('painted_wooden_bench', bx, 0, bz, by); blocks.push(new THREE.Box3(new THREE.Vector3(bx - 0.45, 0, bz - 0.95), new THREE.Vector3(bx + 0.45, 0.9, bz + 0.95))); }
  for (const [px, pz] of [[-3.2, -26], [3.2, -24.5], [3.2, -36], [-3.2, -54], [3.2, -54], [-3.2, -62], [3.2, -62]] as number[][]) { if (px < 0 && pz > -39 && pz < -25) continue; place('planter_box_01', px, 0, pz, 0); blocks.push(new THREE.Box3(new THREE.Vector3(px - 0.55, 0, pz - 0.55), new THREE.Vector3(px + 0.55, 0.8, pz + 0.55))); }
  // a brass spout on the rim, the ring light caught on it (at the water it was out of a standing reach)
  { const sp = add(new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.07, 0.42, 12), new THREE.MeshStandardMaterial({ color: 0xc99a3c, roughness: 0.3, metalness: 0.9 }))); sp.position.set(0.36, 0.91, -41.72); sp.castShadow = true;
    const lip = add(new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.22, 10), sp.material)); lip.rotation.x = Math.PI / 2 - 0.4; lip.position.set(0.36, 1.1, -41.64); }
  const water = add(new THREE.Mesh(new THREE.CircleGeometry(2.25, 32), new THREE.MeshStandardMaterial({ color: 0x4a9fc4, roughness: 0.05, metalness: 0.3, transparent: true, opacity: 0.85 })));
  water.rotation.x = -Math.PI / 2; water.position.set(0, 0.62, -44);
  const ringLight = add(new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.03, 8, 24), new THREE.MeshBasicMaterial({ color: 0xffffff }))); ringLight.position.set(0.36, 1.08, -41.62); ringLight.rotation.x = -0.2; ringLight.name = 'ringlight'; jobBits.ringLight = ringLight; // caught on the rim, half over the water
  // the boarding gateway: two pylons with light running up them, a floating ring of panels, the departures board
  const gateM = new THREE.MeshStandardMaterial({ color: 0xe8edf2, metalness: 0.4, roughness: 0.25 });
  const cyan = new THREE.MeshBasicMaterial({ color: new THREE.Color(0x6ff7ff).multiplyScalar(2.4), toneMapped: false });
  for (const sx of [-1, 1]) {
    solid(box(1.6, 11, 2.2, gateM, sx * 6.2, 5.5, S + 1));
    box(0.1, 10, 0.12, cyan, sx * 6.2 - sx * 0.82, 5.5, S + 1).castShadow = false;
    box(0.1, 10, 0.12, cyan, sx * 6.2 - sx * 0.82, 5.5, S + 1.8).castShadow = false;
  }
  const ring = add(new THREE.Group()); ring.position.set(0, 13.5, S + 1);
  for (let i = 0; i < 16; i++) { const a = (i / 16) * Math.PI * 2, pnl = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.4, 0.3), i % 2 ? gateM : cyan); pnl.position.set(Math.cos(a) * 5, Math.sin(a) * 2.2, 0); pnl.rotation.z = a + Math.PI / 2; ring.add(pnl); }
  const board = canvasTex(1024, 256, (g) => {
    g.fillStyle = '#0a1426'; g.fillRect(0, 0, 1024, 256); g.fillStyle = '#9fd8ff'; g.font = '700 64px Rajdhani, sans-serif'; g.fillText('DEPARTURES', 40, 76);
    g.font = '500 44px Rajdhani, sans-serif';
    [['SAGITTARIUS CORRIDOR', 'GATE 7', 'BOARDING', '#7fff9a'], ['EUROPA', 'GATE 2', '19:40', '#ffffff'], ['CERES SHIPYARDS', 'GATE 4', 'DELAYED', '#ffb347']].forEach(([a, b2, c, col], i) => {
      g.fillStyle = '#ffffff'; g.fillText(a, 40, 140 + i * 48); g.fillText(b2, 640, 140 + i * 48); g.fillStyle = col; g.fillText(c, 820, 140 + i * 48);
    });
  });
  plane(10, 2.5, new THREE.MeshBasicMaterial({ map: board, color: new THREE.Color(1.4, 1.4, 1.4), toneMapped: false }), 0, 9.2, S + 1.2, 0);

  let linerG: THREE.Group | null = null, boardingKit: ReturnType<typeof buildBoarding> | null = null;
  // ---- the spaceport: the apron, pads with light rings, the terminal's long canopy, the liner docked with its bridge ----
  {
    const apronM = over(new THREE.MeshStandardMaterial({ color: 0xc9ccd0, roughness: 0.8 }), 1); tex('road', [apronM], [30, 24]);
    const apron = add(new THREE.Mesh(new THREE.PlaneGeometry(156, 160), apronM)); apron.rotation.x = -Math.PI / 2; apron.position.set(0, 0, S - 80); apron.receiveShadow = true; apron.userData.ground = false;
    const hull = new THREE.MeshStandardMaterial({ color: 0xf6f7fa, metalness: 0.35, roughness: 0.3 });
    const pad = (x: number, z: number, r: number) => {
      const ringP = add(new THREE.Mesh(new THREE.RingGeometry(r - 0.4, r, 64), new THREE.MeshBasicMaterial({ color: new THREE.Color(0x6ff7ff).multiplyScalar(2), toneMapped: false, polygonOffset: true, polygonOffsetFactor: -3 })));
      ringP.rotation.x = -Math.PI / 2; ringP.position.set(x, 0.02, z);
      const disc = add(new THREE.Mesh(new THREE.CircleGeometry(r - 0.4, 64), over(new THREE.MeshStandardMaterial({ color: 0x5c6670, roughness: 0.6 }), 2))); disc.rotation.x = -Math.PI / 2; disc.position.set(x, 0.01, z);
    };
    pad(PAD.x, PAD.z, 20); pad(16, S - 66, 14); pad(44, S - 104, 14);
    // the terminal: a long glass hall under a curved canopy, warm inside, with people-sized detail at the front
    const canopy = add(new THREE.Mesh(new THREE.CylinderGeometry(14, 14, 60, 32, 1, true, -Math.PI / 2, Math.PI), hull));
    canopy.rotation.z = Math.PI / 2; canopy.position.set(-38, 2, S - 26); canopy.castShadow = true;
    box(60, 9, 0.2, new THREE.MeshStandardMaterial({ color: 0x9fbfd6, roughness: 0.05, metalness: 0.5, emissive: 0xffd6a0, emissiveIntensity: 0.45, transparent: true, opacity: 0.85 }), -38, 4.5, S - 13);
    for (let i = 0; i < 9; i++) box(0.4, 10, 0.4, gateM, -66 + i * 7, 5, S - 12.8);
    plane(14, 2, lit(sign('TERMINAL 2 · TARAVEL', '#10233d', '#9fd8ff'), 0.9), -38, 11.5, S - 12.6, 0);
    // the liner on its pad: the films' ship (cinematic/ship.ts), standing on its tail on its legs, its hatch open towards
    // the terminal, the boarding gantry up to it (boarding.ts, which also plays the boarding and the take-off). The pad
    // is out on the apron where nothing stands above it, so it lifts straight up through nothing
    boardingKit = buildBoarding({ add, gateM, glowM: cyan, scene, hide: [] });
    linerG = boardingKit.liner;
    // light masts and a few ground vehicles
    for (const [mx, mz] of [[-20, -30], [36, -40], [-10, -110], [60, -80]]) {
      box(0.5, 18, 0.5, gateM, mx, 9, S + mz);
      const head = add(new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.6, 0.8), new THREE.MeshBasicMaterial({ color: new THREE.Color(0xfff2d8).multiplyScalar(2), toneMapped: false }))); head.position.set(mx, 18, S + mz);
    }
    for (const [vx, vz, c] of [[0, -46, 0xffb347], [26, -52, 0xf4f4f6], [-14, -60, 0xffb347]] as [number, number, number][]) {
      box(2.2, 1.2, 4, new THREE.MeshStandardMaterial({ color: c, roughness: 0.5 }), vx, 0.9, S + vz);
      box(1.8, 0.06, 3.6, cyan, vx, 0.25, S + vz).castShadow = false;
    }
  }
  // ---- people ----
  const people: CityPerson[] = [];
  // who is talking to the player right now, and the way they faced before
  let talking: { q: CityPerson; until: number; at: THREE.Vector3; rest: number } | null = null, clock = 0;
  const eye = new THREE.Vector3();
  let you: THREE.Object3D | null = null; // the player's body, from bind()
  const person = (id: string, fig: Character, x: number, z: number, yaw: number, pose: CrewPose, walk?: CityPerson['walk']) => {
    fig.root.position.set(x, hx(x), z); fig.root.rotation.y = yaw;
    fig.setGround((px) => hx(px));
    add(fig.root);
    people.push({ id, fig, pos: fig.root.position, yaw, pose, phase: rnd() * 10, walk });
  };
  for (const f of FRIENDS) { const c = createCharacter(f.id, detail); c.mergeParts(tier === 0 && LITE_STORY); person(f.id, c, f.x, f.z, f.yaw, f.pose); }
  // the townsfolk, the walkers and the people stood in groups are a crowd (CHAR_BUDGET): no corrective shapes, the light
  // build and no shadow from closer in
  const crowd = new Set<Character>();
  // Eight townsfolk looks, each kept by everyone who wears it: a far card is baked from a body of that look (impostor.ts)
  // and the body that takes over a card near the camera wears the same look, so nobody turns into someone else when
  // they come close or walk away.
  // Twelve on desktops (eight on phones), each its own outfit, hair and lineage, the same every visit; none in the white
  // lab coat, which is yours.
  const NLOOK = tier === 0 ? 8 : 12, LOOKS: PlayerLook[] = [], lookOf = new Map<Character, number>();
  { let ls = 777; const lr = () => { ls = (ls * 16807) % 2147483647; return (ls - 1) / 2147483646; }; // their own seed: the city's own sequence is untouched
    for (let v = 0; v < NLOOK; v++) LOOKS.push(townLook(v, lr)); }
  const someone = (_lineage: PlayerLook['lineage'], i: number) => {
    const v = ((i % NLOOK) + NLOOK) % NLOOK;
    const c = createCharacter('scientist', detail * 0.8, LOOKS[v]);
    c.setCrowd(true); crowd.add(c); lookOf.set(c, v); return c;
  };
  // (phones: the queue is one, not two, p29: it stands on the way from the flat, where the six of the story use most bodies)
  FOLK.forEach((f, i) => { if (tier === 0 && f.id === 'queue2') return; person(f.id, someone(f.lineage, i), f.x, f.z, f.yaw, f.pose); });
  // Mir: a chai stall regular in a three-piece, the same man as the suit skin and the Drexon cameo
  { const c = createCharacter('strong', detail, undefined, 'suit'); c.mergeParts(tier === 0 && LITE_STORY); person('mir', c, 5.0, 15.4, Math.PI / 2 + 0.5, 'idle'); }
  // walkers: up and down the pavements' outer edge, clear of the stalls
  const lineages = Object.keys(LINEAGES) as PlayerLook['lineage'][];
  for (let i = 0, n = rich ? 5 : 2; i < n; i++) { // (14 and 6 before p29, 10 and 4 before 2026-11-26: the owner's "so much crowd" round the jobs)
    const sd = i % 2 ? 1 : -1, x = sd * (4.9 + rnd() * 0.5), za = S + 12 + rnd() * 30, zb = Math.min(za + 40 + rnd() * 50, N - 12);
    person(`walker${i}`, someone(lineages[i % lineages.length], i + 3), x, za + rnd() * (zb - za), 0, 'idle', { z0: za, z1: zb, dir: rnd() < 0.5 ? 1 : -1, speed: 1.1 + rnd() * 0.5 });
  }

  // the side streets: people at the shopfronts, window shopping and talking
  sideStreets.forEach((st, si) => {
    const poses: CrewPose[] = ['idle', 'idle', 'write', 'idle', 'idle', 'write'];
    for (let j = 0; j < (rich ? 6 : 3); j++) { // (phones: three, p29)
      const d = FRONT + 14 + j * 5.2, dz = j % 2 ? 1 : -1, z = (dz > 0 ? st.z0 : st.z1) - dz * 1.3;
      person(`group_ss${si}_${j}`, someone(lineages[(si * 2 + j) % lineages.length], 100 + si * 7 + j), st.side * d, z, dz > 0 ? 0 : Math.PI, poses[j]);
    }
  });
  // the squares: a pair talking by the landmark, someone sat on a bench, a couple taking a photo
  plazas.forEach((pz, pi) => {
    const sd = Math.sign(pz.x), poses: [number, number, number, CrewPose][] = [[-2.2, 4.2, 0, 'idle'], [-2.2, 5.6, Math.PI, 'idle'], [-4, 5, sd > 0 ? -Math.PI / 2 : Math.PI / 2, 'sit'], [3, -5, 0.8, 'selfie'], [3.8, -5.6, 0.6, 'idle']];
    poses.forEach(([dx, dz, yaw, pose], j) => person(`group_sq${pi}_${j}`, someone(lineages[(pi * 3 + j) % lineages.length], 80 + pi * 5 + j), pz.x - sd * dx, pz.z + dz, yaw, pose));
  });

  // ---- props. Each model has two builds (tools/lod_city.py): the scan, and a light one of about an eighth of its
  // triangles. Per stretch of street, the light builds of every model there are baked into ONE mesh on a shared
  // texture atlas (one draw for a whole stretch's lamps, shutters, crates, chairs and fruit); within PROP_NEAR metres
  // that mesh gives way to the scans (instanced, a draw per model part). Phones only ever draw the merged meshes.
  // As separate instanced models they were 600 draws looking down the street.
  // with InstancedBatch (BATCH.on) a prop kind's parts are drawn by one batch per material for the whole zone, each
  // stretch its own run (core/ibatch.ts BatchPool): Ultra's bazaar drew ~260 prop draws a frame plus ~220 in the shadow pass
  const instanced = (src: THREE.Object3D, at: THREE.Matrix4[], host: THREE.Object3D, pool: BatchPool | null): PropDraw[] => {
    src.updateMatrixWorld(true);
    const out: PropDraw[] = [];
    src.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      if (pool && !Array.isArray(m.material)) { out.push(pool.add(m.geometry, m.material, at.map((w) => new THREE.Matrix4().multiplyMatrices(w, m.matrixWorld)))); return; }
      const im = new THREE.InstancedMesh(m.geometry, m.material, at.length);
      at.forEach((w, i) => im.setMatrixAt(i, TMP_M.multiplyMatrices(w, m.matrixWorld)));
      im.castShadow = im.receiveShadow = true; im.userData.ground = false; im.userData.prop = true; im.matrixAutoUpdate = false;
      im.computeBoundingSphere(); host.add(im); out.push(im);
    });
    return out;
  };
  /** What a handle draws, as a sphere (for the stretch's bounds). */
  const drawSphere = (o: PropDraw): THREE.Sphere => (o instanceof RunHandle ? o.sphere : (o as THREE.InstancedMesh).isInstancedMesh ? (o as THREE.InstancedMesh).boundingSphere! : (o as THREE.Mesh).geometry.boundingSphere!);
  const buildProps = (placed: Map<string, { name: string; at: THREE.Matrix4[] }>, host: THREE.Object3D, old: boolean) => {
    const names = [...new Set([...placed.values()].map((e) => e.name))];
    type Loaded = [string, THREE.Object3D | null, THREE.Object3D | null];
    const load = (n: string): Promise<Loaded> => model(`${n}.lod1`).catch(() => null).then((far): Loaded | Promise<Loaded> => (tier === 0 && far ? [n, null, far] : model(n).then((near): Loaded => [n, near, far])));
    return Promise.all(names.map((n) => load(n).catch((): Loaded | null => null))).then((list) => {
      const TILE = tier === 0 ? 128 : 512, COLS = 8; // phones: 128 px tiles (a 1024 px atlas, a quarter of the 2048 one): the light builds are seen from a few metres on
      const cv = document.createElement('canvas'); cv.width = cv.height = TILE * COLS;
      const g2 = cv.getContext('2d')!; g2.fillStyle = '#ffffff'; g2.fillRect(0, 0, TILE, TILE);
      const tileOf = new Map<unknown, number>(); let nTiles = 1;
      type Part = { geo: THREE.BufferGeometry; base: THREE.Matrix4; tile: number; uvm: THREE.Matrix3 | null; col: THREE.Color };
      const farParts = new Map<string, Part[]>(), nearOf = new Map<string, THREE.Object3D>(), small = new Map<string, boolean>();
      const V2 = new THREE.Vector2();
      for (const e of list) {
        if (!e) continue;
        const [n, near, far] = e;
        if (near) nearOf.set(n, near);
        let r = 0; (near ?? far)!.updateMatrixWorld(true);
        (near ?? far)!.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { if (!m.geometry.boundingSphere) m.geometry.computeBoundingSphere(); r = Math.max(r, m.geometry.boundingSphere!.radius * m.matrixWorld.getMaxScaleOnAxis()); } });
        small.set(n, r < SMALL_PROP);
        if (!far) continue;
        far.updateMatrixWorld(true);
        const parts: Part[] = []; let ok = true;
        far.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh || !ok) return;
          const mat = m.material as THREE.MeshStandardMaterial, map = mat.map, img = map?.image as CanvasImageSource | undefined;
          let tile = 0, uvm: THREE.Matrix3 | null = null;
          if (map && img) {
            map.updateMatrix(); uvm = map.matrix.clone();
            // only textures used once across (no tiling) can live in an atlas
            const uv = m.geometry.attributes.uv as THREE.BufferAttribute | undefined;
            if (!uv) { ok = false; return; }
            for (let i = 0; i < uv.count; i += 7) { V2.fromBufferAttribute(uv, i).applyMatrix3(uvm); if (V2.x < -0.02 || V2.x > 1.02 || V2.y < -0.02 || V2.y > 1.02) { ok = false; return; } }
            const key = (map.source as unknown) ?? map;
            let t = tileOf.get(key);
            if (t === undefined) {
              if (nTiles >= COLS * COLS) { ok = false; return; }
              t = nTiles++; tileOf.set(key, t);
              try { g2.drawImage(img, (t % COLS) * TILE, Math.floor(t / COLS) * TILE, TILE, TILE); } catch { ok = false; return; }
            }
            tile = t;
          }
          parts.push({ geo: m.geometry, base: m.matrixWorld.clone(), tile, uvm, col: mat.color.clone() });
        });
        if (ok && parts.length) farParts.set(n, parts);
      }
      const atlas = new THREE.CanvasTexture(cv); atlas.colorSpace = THREE.SRGBColorSpace; atlas.flipY = false; atlas.anisotropy = tier === 0 ? 2 : 8; atlas.generateMipmaps = true;
      const atlasM = new THREE.MeshStandardMaterial({ map: atlas, vertexColors: true, roughness: 0.82, metalness: 0.05, alphaTest: 0.5 });
      // one merged mesh per stretch (and, on phones, one more for its small things, shown only close by)
      const byCell = new Map<string, { name: string; at: THREE.Matrix4[] }[]>();
      for (const [key, e] of placed) { const c = key.slice(key.indexOf('|') + 1); (byCell.get(c) ?? byCell.set(c, []).get(c)!).push(e); }
      const P = new THREE.Vector3(), Nn = new THREE.Vector3(), M = new THREE.Matrix4(), inset = 0.5 / TILE;
      const pool = BATCH.on ? new BatchPool() : null, bakePool = BATCH.on ? new BatchPool() : null;
      const bake = (entries: { name: string; at: THREE.Matrix4[] }[]) => {
        let nv = 0, ni = 0;
        for (const e of entries) for (const pt of farParts.get(e.name)!) { nv += pt.geo.attributes.position.count * e.at.length; ni += (pt.geo.index ? pt.geo.index.count : pt.geo.attributes.position.count) * e.at.length; }
        if (!nv) return null;
        const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), uvs = new Float32Array(nv * 2), col = new Float32Array(nv * 3), idx = new Uint32Array(ni);
        let v = 0, k = 0;
        for (const e of entries) for (const pt of farParts.get(e.name)!) {
          const gp = pt.geo.attributes.position as THREE.BufferAttribute, gn = pt.geo.attributes.normal as THREE.BufferAttribute | undefined, gu = pt.geo.attributes.uv as THREE.BufferAttribute | undefined, gi = pt.geo.index;
          const tx = pt.tile % COLS, ty = Math.floor(pt.tile / COLS);
          for (const w of e.at) {
            M.multiplyMatrices(w, pt.base);
            const v0 = v;
            for (let i = 0; i < gp.count; i++, v++) {
              P.fromBufferAttribute(gp, i).applyMatrix4(M); pos[v * 3] = P.x; pos[v * 3 + 1] = P.y; pos[v * 3 + 2] = P.z;
              if (gn) Nn.fromBufferAttribute(gn, i).transformDirection(M); else Nn.set(0, 1, 0);
              nor[v * 3] = Nn.x; nor[v * 3 + 1] = Nn.y; nor[v * 3 + 2] = Nn.z;
              if (gu && pt.uvm) V2.fromBufferAttribute(gu, i).applyMatrix3(pt.uvm); else V2.set(0.5, 0.5);
              uvs[v * 2] = (tx + inset + Math.min(1, Math.max(0, V2.x)) * (1 - 2 * inset)) / COLS; uvs[v * 2 + 1] = (ty + inset + Math.min(1, Math.max(0, V2.y)) * (1 - 2 * inset)) / COLS;
              col[v * 3] = pt.col.r; col[v * 3 + 1] = pt.col.g; col[v * 3 + 2] = pt.col.b;
            }
            if (gi) for (let i = 0; i < gi.count; i++) idx[k++] = v0 + gi.getX(i); else for (let i = 0; i < gp.count; i++) idx[k++] = v0 + i;
          }
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(nor, 3)); g.setAttribute('uv', new THREE.BufferAttribute(uvs, 2)); g.setAttribute('color', new THREE.BufferAttribute(col, 3));
        g.setIndex(new THREE.BufferAttribute(idx, 1)); g.computeBoundingSphere(); g.computeBoundingBox();
        if (bakePool) { const h = bakePool.add(g, atlasM, [new THREE.Matrix4()]); h.castShadow = tier === 2; return h; }
        const mesh = new THREE.Mesh(g, atlasM); mesh.castShadow = tier === 2; mesh.receiveShadow = true; mesh.userData.ground = false; mesh.userData.prop = true; mesh.matrixAutoUpdate = false;
        mesh.userData.bakeOf = [...new Set(entries.map((e) => e.name))].join(',');
        host.add(mesh); return mesh;
      };
      for (const entries of byCell.values()) {
        const mergeable = entries.filter((e) => farParts.has(e.name)), rest = entries.filter((e) => !farParts.has(e.name) && nearOf.has(e.name));
        const far = bake(tier === 0 ? mergeable.filter((e) => !small.get(e.name)) : mergeable);
        const farSmall = tier === 0 ? bake(mergeable.filter((e) => small.get(e.name))) : null;
        const near = tier === 0 ? [] : mergeable.flatMap((e) => instanced(nearOf.get(e.name)!, e.at, host, pool));
        const always = rest.flatMap((e) => instanced(nearOf.get(e.name)!, e.at, host, pool));
        for (const im of near) im.visible = false;
        const box = new THREE.Box3();
        for (const o of [far, farSmall, ...near, ...always]) if (o) { const sp = drawSphere(o); box.expandByPoint(TMP_V.copy(sp.center).addScalar(sp.radius)); box.expandByPoint(TMP_V.copy(sp.center).addScalar(-sp.radius)); }
        const sph = box.getBoundingSphere(new THREE.Sphere());
        propCells.push({ c: sph.center, r: sph.radius * 0.6, near, far, farSmall, always, lod: 1, old });
      }
      if (pool && bakePool) {
        // the flat's portals hide what its door and window do not show: each run gets a stand-in they can find
        const runs: RunHandle[] = [];
        for (const pc of propCells) for (const o of [pc.far, pc.farSmall, ...pc.near, ...pc.always]) if (o instanceof RunHandle) runs.push(o);
        pool.build(host, tier === 2, 'props'); bakePool.build(host, tier === 2, 'propBake');
        if (old) {
          const held = new THREE.Group(); held.name = 'propRuns'; held.visible = false; held.matrixAutoUpdate = false;
          for (const h of runs) {
            const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute([h.box.min.x, h.box.min.y, h.box.min.z, h.box.max.x, h.box.max.y, h.box.max.z], 3));
            const st = new THREE.Mesh(g, PROP_HIDE); st.matrixAutoUpdate = false; st.layers.mask = 0; st.frustumCulled = false;
            st.userData.batchHide = (on: boolean) => h.mainHide(on); held.add(st);
          }
          host.add(held); held.updateMatrixWorld(true);
        }
      }
    }).catch((e) => console.warn('[city] props', e));
  };
  const propsBuilt: Promise<unknown>[] = [buildProps(placed, oldTown, true)];
  const future = buildFuture(oldTown as unknown as THREE.Scene, { rich, N, S, FRONT, FLOOR, shops: SHOPS });
  boardingKit?.hideDuring(future.hero);
  blocks.push(...future.solids);
  const mega = buildMega(scene, { rich, N, S, FRONT, haze: HAZE });
  const dense = buildDense(oldTown as unknown as THREE.Scene, { top: scene, rich, FRONT, S, N, facades: facadesOut });
  // ---- the crowd crowdPool: real bodies that take over the painted crowd near the camera. A card closer than TAKE metres
  // is walked by a body from the crowd pool (the nearest first) and hidden; the body goes back when the card is far again.
  // Before this, the cards simply vanished within 9 m and the street emptied as you walked into it.
  // (phones 16, two bodies of each of the 8 looks, p30: with one per look a card in view whose look's body was out
  // stayed a card with bodies free, the tram square in p29i; the phone total, BODY_CAP + 2, still holds what is drawn)
  // (Web 24, p31: with 20 the tram square's cards stayed cards with the pool full, want 20 held 19-20; 24 bodies are
  // built either way, ceil(20/12)*12)
  const POOL = [16, 24, 20][tier], TAKE = 36; // bodies are given out from 36 m, so whoever walks into the view is one before SWAP_FAR
  // Web, Ultra: the painted crowd's own bodies whatever the townsfolk use (it was 8: with the townsfolk near the flat and
  // in the bazaar using 20 to 24 of 26, the crowd had its 8 held and every card that came into the view after them at
  // 27 m stayed a card up to you, the most of the detector's flat cards close by; the pool has 24)
  const CROWD_MIN = 10; // (12 put the Web gate at 1.36 M triangles, over perf_gate's 1.3 M)
  // a body of every look (two of each on Ultra): card i is only ever walked by a body of look i mod NLOOK
  const crowdPool: { fig: Character; card: number; last: number; phase: number; dx: number; yaw: number; lastX: number; look: number }[] = [];
  for (let i = 0; i < Math.ceil(POOL / NLOOK) * NLOOK; i++) { // every look, twice where the pool is bigger than the looks
    const fig = someone(lineages[(i + 2) % lineages.length], i);
    fig.root.visible = false; fig.setGround((px) => hx(px)); add(fig.root);
    crowdPool.push({ fig, card: -1, last: -1, phase: rnd() * 10, dx: 0, yaw: 0, lastX: NaN, look: i % NLOOK });
  }
  const byCard = new Map<number, (typeof crowdPool)[number]>(), near: [number, number][] = [], elbow: [number, number][] = [];
  const thinK: [number, number][] = [], thinF = new THREE.Vector3(); let thinSeen = new Uint8Array(0);
  const lookN = new Int32Array(NLOOK), lookQ: [number, number][] = [], perLook = new Int32Array(NLOOK); let lookSeen = new Uint8Array(0); const lookF = new THREE.Vector3(); for (const b of crowdPool) perLook[b.look]++;
  // a card is moved only from and to where no camera swing could show it: 6 m of margin, not inView's 2.5
  const VSW = new THREE.Sphere(new THREE.Vector3(), 6);
  const inViewWide = (x: number, z: number) => (VSW.center.set(x, FLOOR + 0.9, z), VIEW.intersectsSphere(VSW) || VIEW2.intersectsSphere(VSW));
  let lastCam: THREE.Vector3 | null = null, lineLog = false, crowdPinned = 0, pedPinned = 0, wantLog: number[] = [], usedLog = 0;
  const walkCrowd = (dt: number, time: number, cam: THREE.Camera, budget: number) => {
    lastCam = cam.position;
    const cards = dense.cards, taken = dense.taken, c = cam.position;
    near.length = 0;
    // never more of the painted crowd within THIN_R of the camera than there are bodies for them (the owner: flat cards
    // up close when more people were in view than bodies): whoever is over that and out of view goes on further off,
    // out of view; a card nobody walks coming towards the camera in view within THIN_TURN turns back
    if (THIN && viewOn && cut <= 0) {
      const nB = Math.max(0, Math.min(tier > 0 ? Math.max(CROWD_MIN, Math.min(POOL, budget)) : Math.min(POOL, budget), outroT >= 0 || tier > 0 ? 99 : BODY_CAP + 2 - usedLog));
      thinK.length = 0; if (thinSeen.length !== cards.length) thinSeen = new Uint8Array(cards.length).fill(1);
      for (let i = 0; i < cards.length; i++) {
        const q = cards[i], d = Math.hypot(q.x - c.x, q.z - c.z); if (d > THIN_R) { thinSeen[i] = 1; continue; } // (out there: as if seen, so a card coming within THIN_R waits a frame)
        // (seen this frame or the last: the camera swung 37 deg in a frame in the bazaar, and a card on the screen the
        // frame before was moved 12 m, p29)
        const now = inViewWide(q.x, q.z), seen = now || thinSeen[i] === 1; thinSeen[i] = now ? 1 : 0;
        thinK.push([(taken[i] ? -1000 : 0) + (seen ? 0 : 100) + d, i]);
      }
      if (thinK.length > nB) {
        thinK.sort((a, b) => a[0] - b[0]);
        cam.getWorldDirection(thinF); const back = thinF.z > 0 ? -1 : 1;
        for (let j = nB; j < thinK.length; j++) {
          const i = thinK[j][1], q = cards[i]; if (taken[i]) continue;
          const d = thinK[j][0] % 100;
          if (thinK[j][0] < 100) { // in view: a card coming towards the camera turns back near it
            // (only with the way back clear: turned into whoever walked behind them, two cards met head on and passed
            // through each other, too close to step aside in time)
            if (d < THIN_TURN && Math.sign(q.v) === Math.sign(c.z - q.z) && Math.abs(q.v) > 0.05 && (!TURN_CLEAR || !cards.some((o, k) => k !== i && Math.abs(o.x - q.x) < 1.0 && (o.z - q.z) * -Math.sign(q.v) > -0.6 && (o.z - q.z) * -Math.sign(q.v) < 4.5))) q.v = -q.v;
            continue;
          }
          if (q.gate) continue; // the plaza is too small to walk them out of sight
          const [z0, z1] = dense.stretch(i);
          for (const sg of [back, -back]) {
            let done = false;
            for (const dz of [THIN_R + 8, THIN_R + 16, THIN_R + 26, THIN_R + 40]) {
              const z = c.z + sg * dz; if (z < z0 || z > z1 || inViewWide(q.x, z) || Math.hypot(q.x - c.x, z - c.z) < THIN_R + 4) continue;
              if (cards.some((o, k) => k !== i && Math.abs(o.z - z) < 1.2 && Math.abs(o.x - q.x) < 0.8)) continue;
              q.z = z; done = true; break;
            }
            if (done) break;
          }
        }
      }
    }
    // looks: within TAKE + 10 m of the camera, the cards that hold a body or may be seen keep their look; the others,
    // nearest first, keep theirs while the pool has a body of it to spare, else take the look with the most to spare
    if (LOOK_SPREAD && viewOn) {
      cam.getWorldDirection(lookF); lookN.fill(0); lookQ.length = 0; if (lookSeen.length !== cards.length) lookSeen = new Uint8Array(cards.length).fill(1);
      for (let i = 0; i < cards.length; i++) {
        const q = cards[i], d = Math.hypot(q.x - c.x, q.z - c.z); if (d > TAKE + 10) { lookSeen[i] = 1; continue; }
        // (seen this frame or the last: a card that left the view this frame was still on the screen the frame before)
        // (and only behind the camera: in front of it, beyond the view's edge, the detector still caught a few in view)
        const seen = inViewWide(q.x, q.z) || (q.x - c.x) * lookF.x + (q.z - c.z) * lookF.z > -2, was = lookSeen[i]; lookSeen[i] = seen ? 1 : 0;
        if (taken[i] || seen || was) lookN[q.who % NLOOK]++; else lookQ.push([d, i]);
      }
      lookQ.sort((a, b) => a[0] - b[0]);
      for (const [, i] of lookQ) {
        const q = cards[i], L = q.who % NLOOK;
        if (lookN[L] < perLook[L]) { lookN[L]++; continue; }
        let best = L; for (let k = 0; k < NLOOK; k++) if (perLook[k] - lookN[k] > perLook[best] - lookN[best]) best = k;
        q.who = best; lookN[best]++;
      }
    }
    // a card in the lens (on the line from the camera to you) would be hidden as a body too: the body goes to the next one
    // someone already walking as a body keeps it in the lens too (the body fades or hides there itself): letting go
    // there gave the body back to the pool and drew the painted card in its place, so a passer-by you bumped into turned
    // into a flat picture of somebody, and back into a body once past (the owner: "the pedestrians suddenly change")
    // the order is nearest the camera first, but whoever already walks as a body holds on (2 m of slack), and whoever is
    // a body within CONTACT of you is pinned: the camera swings and the budget moves as you push past, and either used
    // to hand their body to someone else in the middle of the bump
    const ux = you ? you.position.x : c.x, uz = you ? you.position.z : c.z;
    cardsNear = 0; crowdPinned = 0;
    for (let i = 0; i < cards.length; i++) {
      const d = Math.hypot(cards[i].x - c.x, cards[i].z - c.z), mine = byCard.has(i);
      // someone in view and near keeps what they are: a body stays a body (whatever the budget), a card a card
      const frozen = !swapOK(cards[i].x + (mine ? byCard.get(i)!.dx : 0), FLOOR, cards[i].z);
      if (frozen && mine) { near.push([-3000 + d, i]); crowdPinned++; continue; }
      if (frozen) continue;
      if (!(d < TAKE * (taken[i] ? 1.15 : 1) && ((LENS_HOLD && mine) || !LENS_LINE || !inLens(cards[i].x, cards[i].z)))) continue;
      if (d < 10) cardsNear++;
      const du = Math.hypot(cards[i].x - ux, cards[i].z - uz), pin = mine && CONTACT > 0 && du < CONTACT_OUT && crowdPinned < POOL + 2;
      if (pin) crowdPinned++;
      // within reach of you, a walker is a body even when the budget is spent (the story's people near the flat use all
      // of it): the two nearest to you, so nobody you walk into is a flat card (two over the cap at most, as townsfolk)
      else if (CONTACT > 0 && du < CONTACT) { const e = elbow; if (e.length < 2 || du < e[e.length - 1][0]) { e.push([du, i]); e.sort((a, b) => a[0] - b[0]); if (e.length > 2) e.pop(); } }
      // nearest first: all round within 8 m (the camera turns), then those in the view (they must be bodies before they
      // come within SWAP_FAR), then the rest
      // (a holder keeps its place out of view too: letting it go 10 m later than one in view churned bodies at the view's
      // edge, and the detector saw a few change look there, p28c)
      const dk = d < 8 || mine || inViewWide(cards[i].x, cards[i].z) ? d : d + 30; // (the wide view, 6 m of margin: a turning camera finds them bodies already, p29c's bazaar about-turn)
      near.push([dk - (mine && CONTACT > 0 ? 2 : 0) - (pin ? 1000 : 0), i]);
    }
    near.sort((a, b) => a[0] - b[0]);
    // phones: never more than BODY_CAP + 2 bodies in all (the townsfolk drawn last frame count first): the pinned, then
    // the budget, then whoever is within reach. In the bazaar the story's people use all of it, so there a passer-by at
    // your elbow can still be a card on a phone (perf_gate's phone budget). Web and Ultra: the held and the two within
    // reach always (their own cap is POOL + 2)
    const room = outroT >= 0 || tier > 0 ? 99 : BODY_CAP + 2 - usedLog;
    const want = new Set<number>(); { const n = tier > 0 ? Math.max(CROWD_MIN, Math.min(POOL, budget)) : Math.min(POOL, budget); /* Web, Ultra: at least eight for the painted crowd, whatever the townsfolk use (soak's bump test: they used 24 of 26 and a card reached your elbow) */ for (const [k, i] of near) { if (k < -2500) { want.add(i); continue; } if ((want.size >= n && k > -500) || want.size >= room) break; want.add(i); } }
    for (const [, i] of elbow) if (want.size < Math.min(room, POOL + 2)) want.add(i);
    elbow.length = 0;
    wantLog = [...want];
    for (const b of crowdPool) if (b.card >= 0 && !want.has(b.card)) { cards[b.card].x += b.dx; /* the card goes on where the body was, not 1.7 m to the side */ taken[b.card] = 0; byCard.delete(b.card); b.card = -1; b.fig.root.visible = false; }
    for (const i of want) if (!byCard.has(i)) {
      // a body of the card's own look; out of the view, any free body, and the card takes its look (nobody sees it change)
      const q = cards[i];
      // the body that walked them last, if it is free (taken again after a cut, they are the same body), else one of their look
      let b = crowdPool.find((x) => x.card < 0 && x.last === i && x.look === q.who % NLOOK) ?? crowdPool.find((x) => x.card < 0 && x.look === q.who % NLOOK); // (the last one only if the card still wears its look: LOOK_SPREAD may have changed it since)
      if (!b && !inView(q.x, FLOOR, q.z)) { b = crowdPool.find((x) => x.card < 0); if (b) q.who = b.look; }
      if (!b) continue;
      b.card = i; b.last = i; b.dx = 0; b.lastX = NaN; b.yaw = q.v > 0 ? 0 : Math.PI; byCard.set(i, b); taken[i] = 1; b.fig.root.visible = true;
    }
    for (const b of crowdPool) {
      if (b.card < 0) continue;
      const q = cards[b.card], sp = q.wait || q.holdT ? 0 : Math.abs(q.v), yaw = q.v > 0 ? 0 : Math.PI; // (waiting for someone ahead: they stand, not walk on the spot)
      // nobody walks through you: a body about to reach you steps round (a card has no idea where you are)
      // A wider berth than before (the v4 Web clip lost you in a knot of bodies at the kerb): from 3.4 m ahead to 1 m
      // past, anyone within 1.5 m of your line steps 1.7 m aside, away from you, unless that puts them in the road or the
      // shopfronts (then the other way); and two bodies closer than 0.8 m ease apart
      let want = 0;
      if (you) {
        const ahead = (you.position.z - q.z) * Math.sign(q.v || 1), ax = you.position.x - (q.x + b.dx);
        // (2 m, p29: a phone hides a body within 1.7 m of the camera, which follows behind you, and one passing you at
        // 1.7 m came by the camera inside that, drawn big at the bottom of the view for a frame and then gone)
        if (ahead > -1.0 && ahead < 5.0 && Math.abs(ax) < BERTH) {
          let sg = -Math.sign(ax || 1);
          const ok = (x: number) => Math.abs(x) > 4.6 && Math.abs(x) < 9.1;
          if (!ok(q.x + sg * BERTH) && ok(q.x - sg * BERTH)) sg = -sg;
          want = sg * BERTH;
        }
      }
      // and round the camera (a low camera on the pavement behind you): nobody walks into the lens
      if (!want) {
        const ahead = (c.z - q.z) * Math.sign(q.v || 1), ax = c.x - (q.x + b.dx);
        if (c.y < 2.4 && ahead > -0.8 && ahead < 4.0 && Math.abs(ax) < BERTH) { let sg = -Math.sign(ax || 1); const ok = (x: number) => Math.abs(x) > 4.6 && Math.abs(x) < 9.1; if (!ok(q.x + sg * BERTH) && ok(q.x - sg * BERTH)) sg = -sg; want = sg * BERTH; }
      }
      for (const o of crowdPool) {
        if (o === b || o.card < 0) continue;
        const oq = cards[o.card], ddx = q.x + b.dx - (oq.x + o.dx), ddz = q.z - oq.z;
        if (Math.abs(ddz) < 0.8 && Math.abs(ddx) < 0.8) want += (ddx >= 0 ? 1 : -1) * (0.8 - Math.abs(ddx));
      }
      // the step aside is walked, not slid: at most 1.1 m/s across, and the body turns into the way it goes (it used to
      // ease 1.7 m sideways in a few tenths of a second facing straight on, feet walking forwards)
      // (p29: the limit is on the body's own speed across, the card's lane easing included: the card eased aside at up
      // to 0.45 m/s under a body stepping aside at 0.5, and a body stood waiting, facing ahead, slid 0.8 m/s sideways:
      // the detector's slides of the painted crowd's bodies. Stood waiting: 0.35 m/s, facing ahead)
      const latV = q.wait || q.holdT || sp < 0.3 ? 0.35 : Math.max(0.35, Math.min(0.7, sp * 0.55)); // (0.75 x pace, up to 0.9, still slid at 0.66 m/s in p29c Web while the body turned into it) // (the gate's slow ones, under 0.3 m/s, never turned into it: 0.35 too)
      const bx0 = Number.isFinite(b.lastX) ? b.lastX : q.x + b.dx;
      let bx = bx0 + THREE.MathUtils.clamp((q.x + want - bx0) * (1 - Math.exp(-dt * 3)), -latV * dt, latV * dt);
      // (and never into someone: a step aside within half a metre of a townsperson, a card or another body, nearer than
      // they are now, is not taken; the detector's overlaps of a body with a three or a card, p28)
      if (bx !== bx0 && asideBlocked(b.card, bx0, bx, q.z)) bx = bx0;
      b.dx = bx - q.x;
      const vx = Number.isFinite(b.lastX) ? (bx - b.lastX) / Math.max(dt, 1e-3) : 0; b.lastX = bx;
      // (turned into the way they go only while walking: the head came from the card's speed even while it stood)
      const head = Math.atan2(vx, (q.v >= 0 ? 1 : -1) * Math.max(sp, 1e-3)), turn = Math.atan2(Math.sin(head - b.yaw), Math.cos(head - b.yaw));
      b.yaw += sp > 0.3 ? turn * (1 - Math.exp(-dt * 16)) : Math.atan2(Math.sin(yaw - b.yaw), Math.cos(yaw - b.yaw)) * (1 - Math.exp(-dt * 4)); // facing the way they go, the slow ones at the gate too
      b.fig.root.position.set(bx, hx(bx), q.z); b.fig.root.rotation.y = b.yaw;
      const hide = LENS_LINE && inLens(bx, q.z); if (!b.fig.setLensFade(hide ? 0 : 1) && b.fig.root.visible === hide) b.fig.root.visible = !hide; // Web, Ultra: a fade
      b.phase += dt * sp * 2.2;
      b.fig.animate(sp > 0.3 ? 'walk' : 'idle', b.phase, Math.min(1.1, sp / 3), time, dt);
    }
  };

  const { moved, recoloured } = mergeStatic(scene, new Set<THREE.Object3D>([ground, skyMesh, ringLight, sun, sun.target, ...(linerG ? [linerG] : []), ...(boardingKit ? [boardingKit.gantry] : [])]), tier === 2 ? 39 : tier === 1 ? 117 : 400, (t) => { future.update(0.05, t); mega.update(0.05, t); dense.update(0.05, t, null); }, tier === 0);
  // ---- the rest of Zenvora: districts, traffic and people round the old town (districts.ts) ----
  const placedD = new Map<string, { name: string; at: THREE.Matrix4[] }>(), DCELL = tier === 0 ? 104 : 52;
  const placeD = (name: string, x: number, y: number, z: number, yaw: number, scale = 1) => {
    const key = `${name}|d${Math.floor(x / DCELL)}:${Math.floor(z / DCELL)}`;
    const e = placedD.get(key) ?? placedD.set(key, { name, at: [] }).get(key)!;
    e.at.push(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(UP, yaw), new THREE.Vector3(scale, scale, scale)));
  };
  const dist = buildDistricts(scene, { rich, tier, place: placeD, paving, road: roadM, kerb: kerbM, label });
  blocks.push(...dist.solids);
  propsBuilt.push(buildProps(placedD, scene, false));
  // phones: the props' models were only read to paint the far bakes' atlas; their textures (decoded images, ~230 MB on
  // the Mobile preset) are let go once both are built, and the cache with them (a later visit loads them again)
  if (tier === 0) void Promise.all(propsBuilt).then(() => releaseModels(scene)).catch(() => undefined);
  const day = dayCycle({ sky: skyMat, sun, hemi, fog: scene.fog as THREE.Fog, rich, scene });
  // the sky's image light: the whole render target is kept and freed with it (only its texture was freed, so every
  // refresh of the sky, about twice a minute, left a render target on the GPU for as long as you stayed in the city)
  let envRT: THREE.WebGLRenderTarget | null = null;
  const envTex = { dispose() { envRT?.dispose(); envRT = null; } };
  const refreshEnv = () => {
    const r = Renderer.current?.renderer; if (!r) return;
    const env = new THREE.Scene(); env.add(envSky);
    const pm = new THREE.PMREMGenerator(r), rt = pm.fromScene(env, 0.02, 0.1, 200); pm.dispose();
    envTex.dispose(); envRT = rt; scene.environment = rt.texture;
  };
  // the grade by quarter: the bazaar warm, downtown cool, the bay a little teal
  const TINT = new THREE.Vector3(1, 1, 1), TW = new THREE.Vector3();
  const H = (x: number, z: number) => (inOld(x, z) ? hx(x) : dist.height(x, z));
  const nav = navGrid([DIST_BOUNDS[0], DIST_BOUNDS[1], DIST_BOUNDS[2], DIST_BOUNDS[3]], blocks, (x, z) => (H(x, z) < 0.07 ? 0.6 : 0));
  // the district's walkers drawn as real bodies near the camera (a pool), as cards further off
  const DPOOL = [6, 12, 14][tier], DNEAR = 36, CARD_FAR = [110, 170, 200][tier];
  dense.setFar(CARD_FAR);
  const dpool: { fig: Character; ped: number; last: number; phase: number; look: number }[] = [];
  for (let i = 0; i < Math.ceil(DPOOL / NLOOK) * NLOOK; i++) {
    const fig = someone(lineages[(i + 4) % lineages.length], i);
    fig.root.visible = false; fig.setGround((px, pz) => H(px, pz ?? 0)); top(fig.root);
    dpool.push({ fig, ped: -1, last: -1, phase: rnd() * 10, look: i % NLOOK });
  }
  // and the body caches (assets.ts releaseCrew): the textures of looks no body here wears leave the GPU, and the loaded
  // builds are forgotten once every body of the city is made (509 MB of decoded body textures and 118 MB of builds sat
  // outside the stage on the Mobile preset)
  // every pooled body's textures (maps and the skeleton's bone texture) go to the GPU once it has loaded, not the first
  // time it is shown: with the bigger pools a body first shown later uploaded then (a hitch in view, and soak_smoke saw
  // the texture count climb lap after lap towards the pool's size)
  void Promise.all([...people.map((q) => q.fig.whenReady), ...crowdPool.map((b) => b.fig.whenReady), ...dpool.map((b) => b.fig.whenReady)]).then(() => {
    const r = Renderer.current?.renderer; if (!r) return;
    for (const f of [...people.map((q) => q.fig), ...crowdPool.map((b) => b.fig), ...dpool.map((b) => b.fig)]) f.root.traverse((o) => {
      const m = o as THREE.SkinnedMesh;
      if (m.isSkinnedMesh && m.skeleton) { if (!m.skeleton.boneTexture) m.skeleton.computeBoneTexture(); if (m.skeleton.boneTexture) r.initTexture(m.skeleton.boneTexture); }
      const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
      const up = (v: unknown) => { if ((v as THREE.Texture)?.isTexture && (v as THREE.Texture).image) r.initTexture(v as THREE.Texture); };
      for (const mt of mats) {
        for (const v of Object.values(mt as unknown as Record<string, unknown>)) up(v);
        for (const u of [(mt as THREE.ShaderMaterial).uniforms, (mt.userData as { u?: Record<string, { value?: unknown }> }).u]) if (u) for (const k in u) up(u[k]?.value);
      }
    });
  }).catch(() => undefined);
  if (tier === 0) void Promise.all([...propsBuilt, ...people.map((q) => q.fig.whenReady), ...crowdPool.map((b) => b.fig.whenReady), ...dpool.map((b) => b.fig.whenReady)]).then(() => releaseCrew(scene)).catch(() => undefined);
  const dnear: [number, number][] = [], pk: [number, number][] = [];
  /** Each district walker's look (their card's and their body's): look i mod NLOOK until a body of another look walks them out of view. */
  const pedLook = Int8Array.from(dist.peds, (_q, i) => i % NLOOK);
  // a walker's ground height, looked up again only once they have gone half a metre (it was a height lookup per card a frame)
  const pedAt = new Float32Array(4096 * 3).fill(1e9);
  const pedH = (i: number, x: number, z: number) => {
    if (i >= 4096) return H(x, z);
    const k = i * 3, dx = x - pedAt[k], dz = z - pedAt[k + 1];
    if (dx * dx + dz * dz > 0.25) { pedAt[k] = x; pedAt[k + 1] = z; pedAt[k + 2] = H(x, z); }
    return pedAt[k + 2];
  };
  const pedsAt = new THREE.Vector3(1e9, 0, 0); // where the camera was when the walkers were last drawn (crowdState)
  const drawPeds = (dt: number, time: number, cam: THREE.Camera, budget: number) => {
    const c = cam.position, ps = dist.peds;
    pedsAt.copy(c);
    dnear.length = 0;
    const F2 = CARD_FAR * CARD_FAR;
    for (let i = 0; i < ps.length; i++) { const dx = ps[i].x - c.x, dz = ps[i].z - c.z, d2 = dx * dx + dz * dz; if (d2 < F2) dnear.push([Math.sqrt(d2), i]); }
    dnear.sort((a, b) => a[0] - b[0]);
    const want = new Set<number>();
    const dcap = Math.min(DPOOL, budget);
    // nearest first with slack for whoever is a body already, and pinned within CONTACT of you (as walkCrowd)
    pedPinned = 0; pk.length = 0;
    const ux = you ? you.position.x : c.x, uz = you ? you.position.z : c.z;
    for (const [d, i] of dnear) {
      const held = dpool.some((b) => b.ped === i), mine = CONTACT > 0 && held;
      // in view and near: a body stays a body, a card a card (SWAP_FAR)
      if (!swapOK(ps[i].x, 0, ps[i].z)) { if (held) { pk.push([-3000 + d, i]); pedPinned++; } continue; }
      if (d > DNEAR * (mine ? 1.2 : 1)) { if (d > DNEAR * 1.2) break; continue; }
      const du = CONTACT > 0 ? Math.hypot(ps[i].x - ux, ps[i].z - uz) : 99, pin = mine && du < CONTACT_OUT && pedPinned < DPOOL + 2;
      if (pin) pedPinned++;
      // (in view, or within 8 m, before the rest, as walkCrowd: by distance alone the bodies went to walkers behind the
      // camera, and one coming into the view at 30 m stayed a card up to you: the Web detector's district cards, p28)
      const dk = d < 8 || mine || inViewWide(ps[i].x, ps[i].z) ? d : d + 30;
      pk.push([dk - (mine ? 3 : 0) - (pin ? 1000 : 0) - (du < CONTACT ? 500 : 0), i]); // within reach: before the budget (as walkCrowd)
    }
    pk.sort((a, b) => a[0] - b[0]);
    const room = outroT >= 0 || tier > 0 ? 99 : BODY_CAP + 2 - usedLog - crowdPool.reduce((n, b) => n + (b.card >= 0 ? 1 : 0), 0);
    for (const [k, i] of pk) { if (k < -2500) { want.add(i); continue; } if ((want.size >= dcap && k > -500 && !(k < -400 && want.size < dcap + 2)) || want.size >= room) break; want.add(i); }
    for (const b of dpool) if (b.ped >= 0 && !want.has(b.ped)) { b.ped = -1; b.fig.root.visible = false; }
    for (const i of want) if (!dpool.some((b) => b.ped === i)) {
      // a body of their own look; out of the view any free body, and they take its look (nobody sees it change)
      let b = dpool.find((x) => x.ped < 0 && x.last === i) ?? dpool.find((x) => x.ped < 0 && x.look === pedLook[i]);
      if (!b && !inView(ps[i].x, 0, ps[i].z)) { b = dpool.find((x) => x.ped < 0); if (b) pedLook[i] = b.look; }
      if (b) { b.ped = i; b.last = i; b.fig.root.visible = true; }
    }
    const held = new Set(dpool.map((b) => b.ped));
    for (const b of dpool) {
      if (b.ped < 0) continue;
      const q = ps[b.ped], walking = q.mode === 'walk' || q.mode === 'cross';
      b.fig.root.position.set(q.x, H(q.x, q.z), q.z); b.fig.root.rotation.y = q.yaw;
      { const hide = LENS_LINE && inLens(q.x, q.z); if (!b.fig.setLensFade(hide ? 0 : 1) && b.fig.root.visible === hide) b.fig.root.visible = !hide; }
      // they notice you: within a few metres they look at you (and a walker steps round you, districts.ts)
      if (you && Math.hypot(you.position.x - q.x, you.position.z - q.z) < 4.5) b.fig.setLookTarget(eye.set(you.position.x, you.position.y + 1.6, you.position.z)); else b.fig.setLookTarget(null);
      b.phase += dt * (walking ? q.v * 2.2 : 1);
      b.fig.animate(walking ? 'walk' : q.mode === 'wait' ? 'idle' : (q.pose as CrewPose), b.phase, walking ? Math.min(1.1, q.v / 3) : 0, time, dt);
    }
    for (const [d, i] of dnear) { if (held.has(i)) continue; const q = ps[i]; if (LENS_LINE && d < 9 && inLens(q.x, q.z)) continue; stand.push({ x: q.x, y: pedH(i, q.x, q.z) + (q.pose === 'sit' ? -0.45 : 0), z: q.z, h: q.pose === 'sit' ? 1.3 : 1.72, k: 1e6 + i, v: pedLook[i] /* the look of the body that walks them near; without it the card showed look (1e6 + i) mod 12 on Web and Ultra, someone else */, yaw: q.yaw, walk: q.mode === 'walk' || q.mode === 'cross' }); }
  };

  // far people are pictures of real bodies (impostor.ts): eight townsfolk baked into one atlas while you are in the flat
  const bakeBodies = dpool.slice(0, NLOOK).map((b) => b.fig); // variant v of the atlas is look v
  // a row a frame in play (half a row on phones), so the bake never shows in the frame time; but normally it is all done
  // under the title card, before you arrive (prebake, called by Renderer.precompile)
  const makeBaker = () => impostorBaker(Renderer.current!.renderer, bakeBodies, tier === 0 ? [72, 128] : [124, 224], () => scene.environment, tier === 0 ? 4 : 8, tier === 0 ? 2 : 8, tier === 0 ? 14 : 7);
  // every pooled body (and the story people) drawn once, both builds and both hairs, as soon as all are in place: their
  // meshes go to the GPU then, not the first time each is shown on a later lap (soak_smoke: geometries 1003 -> 1104
  // after two more laps on Web with the bigger pools). Under the title card when they are in time (prebake)
  const allFigs = () => [...people.map((q) => q.fig), ...crowdPool.map((b) => b.fig), ...dpool.map((b) => b.fig)];
  let poolDrawn: Promise<void> | null = null;
  // what is still on its way (pending(), for perf_gate's settle): bodies whose light and full builds have not both loaded, props
  let poolDone = false, figsLeft = 0, propsLeft = propsBuilt.length;
  for (const f of allFigs()) { figsLeft++; void f.whenFull.then(() => { figsLeft--; }, () => { figsLeft--; }); }
  for (const pb of propsBuilt) void pb.then(() => { propsLeft--; }, () => { propsLeft--; });
  const drawPools = (cam: THREE.Camera) => (poolDrawn ??= Promise.all(allFigs().map((f) => f.whenFull)).then(() => Renderer.current?.drawOnce(scene, cam, allFigs().map((f) => f.root))).catch(() => undefined).finally(() => { poolDone = true; }));
  let prebaking = false;
  scene.userData.prebake = async (cam?: THREE.Camera) => { prebaking = true; try { await prebake(cam); } finally { prebaking = false; } };
  const prebake = async (cam?: THREE.Camera) => {
    if (cam) await Promise.race([drawPools(cam), new Promise((r) => setTimeout(r, 8000))]);
    refreshEnv(); // its blur's program compiles here, under the title card, not 30 s into play (a 0.2 s freeze)
    const all = Promise.all(bakeBodies.map((b) => b.whenReady)).then(() => true);
    if (!(await Promise.race([all, new Promise<boolean>((r) => setTimeout(() => r(false), 6000))])) || !Renderer.current || bakeBodies.length < 4) return;
    baker ??= makeBaker();
    await Promise.all(bakeBodies.map((b) => b.whenReady)); // the baker counts them ready in its own callbacks, which run first
    for (let i = 0; i < 2000 && !baker.done; i++) if (baker.step()) dense.setAtlas(baker.texture, baker.cols, baker.rows, baker.variants, baker.views);
  };
  let baker: ReturnType<typeof impostorBaker> | null = null;
  // experimental (?probe=1), Web and Ultra: wet ground and glass reflect the street, not just the sky (probe.ts)
  let probe: ReturnType<typeof cityProbe> | null = null;
  const cardLight = new THREE.Color();

  // what never moves and shares a material is drawn by one InstancedBatch per material: one draw call per pass for, say,
  // every stretch of street's plaster, each stretch still culled on its own (core/ibatch.ts). The old town's in the old
  // town (it is hidden as a whole out in the districts), the districts' zones in the scene.
  if (BATCH.on) {
    const under = (o: THREE.Object3D, r: THREE.Object3D) => { for (let p = o.parent; p; p = p.parent) if (p === r) return true; return false; };
    unifyLooks(scene, recoloured);
    batchStatic(oldTown, (m) => m.userData.ground !== true, 3, recoloured);
    batchStatic(scene, (m) => m.userData.ground !== true && !under(m, oldTown), 3, recoloured);
  }
  // phones: the sun's shadow is static (redrawn now and then), but each redraw drew every caster on its own, thirty
  // draws and more in that frame. The still casters give their shape to a few shadow-only meshes, one per 48 m of
  // street (layer 1: the sun's shadow camera sees it, the game camera does not), and stop casting themselves
  if (tier === 0) {
    scene.updateMatrixWorld(true);
    const frozen = (o: THREE.Object3D) => { for (let p: THREE.Object3D | null = o; p && p !== scene; p = p.parent) if (p.matrixAutoUpdate || !p.visible || p.userData.isCharacter || moved.has(p)) return false; return true; };
    const cells = new Map<string, THREE.BufferGeometry[]>(), C = new THREE.Vector3();
    scene.traverse((o) => {
      const m = o as THREE.Mesh, mat = m.material as THREE.Material;
      if (!m.isMesh || !m.castShadow || m.name || m.userData.keep || (m as THREE.SkinnedMesh).isSkinnedMesh || (m as THREE.InstancedMesh).isInstancedMesh || (m as unknown as { isBatchedMesh?: boolean }).isBatchedMesh) return;
      if (!mat || Array.isArray(mat) || mat.transparent || mat.alphaTest > 0 || (mat as THREE.MeshStandardMaterial).alphaMap || m.customDepthMaterial || Object.keys(m.geometry.morphAttributes).length || !frozen(m)) return;
      if (mat.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile && mat.customProgramCacheKey() !== THREE.Material.prototype.customProgramCacheKey.call(mat)) return; // a shader that moves its vertices
      const g = new THREE.BufferGeometry(); g.setAttribute('position', m.geometry.attributes.position); if (m.geometry.index) g.setIndex(m.geometry.index);
      const w = (g.index ? g.toNonIndexed() : g.clone()).applyMatrix4(m.matrixWorld);
      w.computeBoundingBox(); w.boundingBox!.getCenter(C);
      const k = `${Math.floor(C.x / 48)}:${Math.floor(C.z / 48)}`;
      (cells.get(k) ?? cells.set(k, []).get(k)!).push(w);
      m.castShadow = false;
    });
    const casterM = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
    for (const list of cells.values()) {
      const g = mergeGeometries(list, false); if (!g) continue;
      const c = new THREE.Mesh(g, casterM); c.castShadow = true; c.receiveShadow = false; c.layers.set(1);
      c.userData = { ground: false, shadowOnly: true }; c.matrixAutoUpdate = false; scene.add(c);
    }
  }
  // inside the flat: only what the door and the window show (the moving things, the people and the sky always)
  const portals = flatPortals(scene, new THREE.Box3(new THREE.Vector3(FRONT + 0.15, -1, FLAT_Z0), new THREE.Vector3(FRONT + FLAT_D, 3.4, FLAT_Z1)), FRONT - 0.15,
    [[64.6, 66.2, FLOOR - 0.1, 2.2 + FLOOR], [68.0, 70.4, 1.14, 2.44], [73.2, 75.6, 1.14, 2.44]],
    (o) => moved.has(o) || !!o.userData.isCharacter || !!o.userData.shadowOnly || !!(o as unknown as { isBatchedMesh?: boolean }).isBatchedMesh || (((o as THREE.Mesh).material as THREE.Material | undefined)?.visible === false && !o.userData.batchHide) || o === skyMesh || o === planet || ((o as THREE.InstancedMesh).isInstancedMesh && !o.userData.prop) || (o as THREE.Sprite).isSprite, () => scene.children.length + oldTown.children.length);
  // three.js walks every object of a scene each frame to refresh its matrix, moving or not (a fifth of a phone's frame
  // here): the scene and the old town walk only what can move
  skipStatic(oldTown); skipStatic(scene);
  sun.shadow.camera.layers.enable(1); // what the flat hides still casts its shadow
  scene.traverse((o) => { if (o !== ground && o.userData.ground === undefined) o.userData.ground = false; });
  // people stood in threes, talking, on the pavements
  // (the gate's threes stand on the pavements either side, not in the road: at (-3, -66) and (-5.5, -71) they filled
  // the left of the gate's hero view)
  // (Web, Ultra: two threes at the gate, not five: with the gate's own throng they were more people in view than bodies, and
  // the rest stood there as flat cards as you walked up)
  // (p29: fewer near the walking routes, the owner's "too crowded": with more people in view than bodies the rest were
  // flat cards up to you. Web, Ultra: three, not six (none at the gate or the queue's end of the crowd); phones: none,
  // not three (the townsfolk took all eleven bodies in the bazaar and at the gate))
  const groups: [number, number][] = rich ? [[6.4, -8]] : []; // (2026-11-26, the owner: "so much crowd over there": the threes by the phone shop and the tram square stood within 7 m of a job; only the one by Lyrra's corner stays) // (phones: none; the last, at the tram square, left 4 flat cards there in p29f) // (none at the gate: perf_gate's Web gate went over 1.3 M triangles with one there, p29)
  // no stock emotes on a loop: they stand easy, look at whoever in the three is talking, and the talker's mouth moves
  const chats: { members: CityPerson[]; next: number; who: number }[] = [];
  groups.forEach(([x, z], gi) => {
    const members: CityPerson[] = [];
    for (let j = 0; j < 3; j++) {
      const a = (j / 3) * Math.PI * 2 + gi, px = x + Math.cos(a) * 0.75, pz = z + Math.sin(a) * 0.75;
      person(`group${gi}_${j}`, someone(lineages[(gi + j) % lineages.length], gi * 3 + j + 30), px, pz, Math.atan2(x - px, z - pz), 'idle');
      members.push(people[people.length - 1]);
    }
    chats.push({ members, next: Math.random() * 3, who: 0 });
  });

  // ---- the jobs: each done at its own thing, from the spot in front of it, the hands on it ----
  // stand: where he stands (the task's place); face: what he faces; steps: one move of the hands after another (the wrist's
  // goal set off the surface so the palm, not the wrist, is on it), what each takes or opens at its moment of contact;
  // prop: the box of the thing (tools/city_layout.py: every job's touch points on its prop, its stand clear and reachable)
  const tweens: ((dt: number) => boolean)[] = [];
  const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  const boxOf = (o: THREE.Object3D, pad = 0) => { o.updateWorldMatrix(true, true); const b = new THREE.Box3().setFromObject(o); return b.expandByScalar(pad); };
  // the hand is laid on the thing by the rig's hold (away.ts startStep): `palm` the way the palm faces, `fingers` along it,
  // `radius` for a thing held round; the touch point is where the palm's skin goes (on the surface)
  const DOWN = V(0, -1, 0), UPW = V(0, 1, 0);
  const hide = (o: THREE.Object3D | undefined) => () => { if (o) o.visible = false; };
  /** Into the right hand (the bone), as it is in the world now: a jacket picked up goes with the hand. */
  const toHand = (o: THREE.Object3D | undefined, drop = 0) => (hand?: THREE.Object3D | null) => { if (!o || !hand) { if (o) o.visible = false; return; } hand.updateWorldMatrix(true, false); const at = hand.getWorldPosition(new THREE.Vector3()).add(V(0, -drop, 0)); hand.attach(o); o.position.copy(hand.worldToLocal(at)); };
  const job: Record<string, Partial<AwayTask>> = {};
  // (a job whose thing is not there is left without its steps, and said so: tools/city_layout.py fails on it; the city
  // must never stop building for one: a missing locker wall stopped it, 2026-11-29)
  const def = (id: string, fn: () => void) => { try { fn(); } catch (e) { delete job[id]; console.error(`city: the ${id} job has no thing to be done at`, e); } };
  def('paratha', () => {
    // eat Mum's paratha: off the plate on the counter, eaten, Mum on the tablet's call beside it
    const st = V(10.78, FLOOR, 62.44), para = jobBits.paratha, tp = para.position.clone().add(V(0, 0.006, 0.04));
    const scr = jobBits.mumScreen as THREE.Mesh, scrM = scr.material as THREE.MeshBasicMaterial;
    job.paratha = { stand: st, face: V(10.95, KITCHEN_TOP, 61.6), prop: { name: 'kitchen counter (plate)', box: new THREE.Box3(V(10.4, FLOOR, 61.56), V(14.6, KITCHEN_TOP, KITCHEN_FRONT)) },
      steps: [
        { kind: 'use', at: tp, touch: tp, palm: DOWN, secs: 1.3, contactAt: 0.62, contact: hide(para), start: () => { scrM.color.setHex(0xffffff); } },
        { kind: 'eat', secs: 2.8 },
        { kind: 'eat', secs: 1.6, start: () => { tweens.push(((k) => (dt: number) => { k += dt; if (k > 2.5) { scrM.color.setHex(0x0c0c0c); return false; } return true; })(0)); } },
      ] };
  });
  def('pack', () => {
    // pack: the jacket off the counter, into the open bag beside it, the bag zipped
    const st = V(12.66, FLOOR, 62.44), jk = jobBits.jacket, bag = jobBits.bag, tj = jk.position.clone().add(V(0, 0.03, 0.05)), tb = bag.position.clone().add(V(0.05, 0.18, 0.06)), tz = bag.position.clone().add(V(-0.12, 0.18, 0.11)), tz2 = bag.position.clone().add(V(0.16, 0.18, 0.11));
    job.pack = { stand: st, face: V(12.65, KITCHEN_TOP, 61.6), prop: { name: 'kitchen counter (jacket and bag)', box: new THREE.Box3(V(10.4, FLOOR, 61.56), V(14.6, KITCHEN_TOP, KITCHEN_FRONT)).union(boxOf(jk)).union(boxOf(bag)), solid: new THREE.Box3(V(10.4, FLOOR, 61.56), V(14.6, KITCHEN_TOP, KITCHEN_FRONT)) },
      steps: [
        { kind: 'use', at: tj, touch: tj, palm: DOWN, secs: 1.3, contactAt: 0.62, contact: toHand(jk, 0.04) },
        { kind: 'use', at: tb, touch: tb, palm: DOWN, secs: 1.2, contactAt: 0.6, contact: hide(jk) },
        // the zip pulled along the bag's top, out from his middle to the bag's far end: one stroke, then the hand is off
        // (it was a press at one spot, the hand still at the bag's near corner, by his hip)
        { kind: 'use', at: tz, touch: tz, palm: DOWN, fingers: V(0, 0, -1), secs: 0.7, contactAt: 0.6 },
        { kind: 'use', at: tz2, touch: tz2, palm: DOWN, fingers: V(0, 0, -1), secs: 1.0, contactAt: 0.75 },
      ] };
  });
  def('phone', () => {
    // the phone: his mended phone on the counter's front edge, taken up, a look at the screen
    const ph = jobBits.myphone, st = V(FRONT + SHOP_ROOM.counter + 0.1 - 0.36, FLOOR, 43.03), tp = ph.position.clone().add(V(0, 0.006, 0));
    job.phone = { stand: st, face: V(FRONT + SHOP_ROOM.counter + 0.9, 1.4, 43.2), prop: { name: 'Capple counter', box: new THREE.Box3(V(FRONT + SHOP_ROOM.counter, FLOOR, 43.2 - 2.3), V(FRONT + SHOP_ROOM.counter + 0.66, FLOOR + COUNTER_H, 43.2 + 1.6)) },
      steps: [
        { kind: 'use', at: tp, touch: tp, palm: DOWN, secs: 1.3, contactAt: 0.62, contact: hide(ph) },
        { kind: 'type', secs: 2.2, prop: 'phone' },
      ] };
  });
  def('parcel', () => {
    // the parcel: the code on the locker's screen, its door swings open, the parcel out, held in both hands
    const scr = jobBits.lockerScreen, door = jobBits.lockerDoor, pc = jobBits.parcel, sd = -1;
    const st = V(sd * (FRONT + SHOP_ROOM.depth - 0.45 - 0.38), FLOOR, 30.0), ts = scr.position.clone().add(V(-sd * 0.016, -0.1, 0.06)), tc = pc.position.clone().add(V(-sd * 0.11, 0.1, 0)); // (the screen's face; the parcel's top, 4 cm in from its near edge)
    job.parcel = { stand: st, face: V(sd * (FRONT + SHOP_ROOM.depth), 1.2, 30.0), prop: { name: 'Lamazon lockers', solid: new THREE.Box3(V(sd * (FRONT + SHOP_ROOM.depth), FLOOR, 30 - 2.42), V(sd * (FRONT + SHOP_ROOM.depth - 0.42), FLOOR + 2.3, 29.99)), // (from 3 cm behind its face: a fingertip on the screen is not in it)
      // (the cabinet beside the open cell: the hand goes into the cell)
      box: new THREE.Box3(V(sd * (FRONT + SHOP_ROOM.depth), FLOOR, 30 - 2.42), V(sd * (FRONT + SHOP_ROOM.depth - 0.47), FLOOR + 2.3, 30 + 2.42)) },
      steps: [
        { kind: 'use', at: ts, touch: ts, palm: V(sd, 0, 0), fingers: UPW, secs: 1.5, contactAt: 0.6 },
        { kind: 'use', at: tc, touch: tc, palm: DOWN, fingers: V(sd, 0, 0), inside: true, secs: 1.4, contactAt: 0.62, contact: hide(pc), start: () => { tweens.push(((k) => (dt: number) => { k = Math.min(1, k + dt / 0.45); door.rotation.y = sd * 1.7 * k * k * (3 - 2 * k); return k < 1; })(0)); } },
        { kind: 'carry', secs: 1.3, prop: 'box', face: V(0, 1.2, 30.0) }, // turned to go, the parcel in both hands
      ] };
  });
  def('chai', () => {
    // the chai: a glass off the stall's table, drunk, Skyvra across it with her ledger
    const st = V(7.32, FLOOR, 12.56), glass = add(new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.026, 0.085, 12), new THREE.MeshStandardMaterial({ color: 0xd88a3a, roughness: 0.15, transparent: true, opacity: 0.85 })));
    glass.position.set(7.02, CHAI_TOP + 0.043, 12.66); glass.name = 'chaiGlass'; glass.userData.keep = true;
    // held round its side in the right hand: the palm faces in (to his left), the fingers on round the far side; the
    // touch is the glass's side under the palm, a centimetre over its middle
    const gf = V(glass.position.x - st.x, 0, glass.position.z - st.z).normalize(), gl = V(gf.z, 0, -gf.x), tg = glass.position.clone().add(V(0, 0.01, 0)).addScaledVector(gl, -0.03);
    job.chai = { stand: st, face: V(6.4, 1.2, 13.2), prop: { name: 'chai stall table (glass)', box: new THREE.Box3(V(5.72, FLOOR, 11.92), V(7.08, CHAI_TOP, 13.28)).union(boxOf(glass)), solid: new THREE.Box3(V(5.91, FLOOR, 12.11), V(6.89, CHAI_TOP, 13.09)) }, // (the square inside the round top: its corners are air)
      steps: [
        { kind: 'use', at: tg, touch: tg, palm: gl, fingers: gf, radius: 0.03, secs: 1.3, contactAt: 0.62, contact: hide(glass) },
        { kind: 'drink', secs: 2.4 },
      ] };
  });
  def('tram', () => {
    // the tram door: a hand flat on its leaf, holding it while Bolzar fixes the latch
    const st = V(-3.86, hx(-3.86), -28.9), tl = V(-2.2 - 1.255 - 0.015, 1.22, -28.72);
    job.tram = { stand: st, face: V(-3.4, 1.2, -28.85), prop: { name: 'tram door', box: new THREE.Box3(V(-2.2 - 1.27, 0.55, TRAM_Z + 2.91 - 0.64), V(-2.2 - 1.24, 2.6, TRAM_Z + 2.91 + 0.64)) },
      steps: [{ kind: 'use', at: tl, touch: tl, palm: V(1, 0, 0), fingers: UPW, secs: 2.6, contactAt: 0.4 }] };
  });
  def('ring', () => {
    // the ring light: caught on the fountain's rim, picked off it
    // by the top of its hoop (it hangs from the spout through its middle): the palm on the tube, the fingers over it
    const st = V(0.2, FLOOR, -41.33), rl = jobBits.ringLight, tr = rl.position.clone().add(V(0, 0.22, 0).applyEuler(rl.rotation)).add(V(0, 0.03, 0));
    job.ring = { stand: st, face: rl.position, prop: { name: 'fountain spout (the ring on it)', box: new THREE.Box3(V(0.28, 0.7, -41.8), V(0.44, 1.18, -41.5)).union(boxOf(rl)), solid: new THREE.Box3(V(0.31, 0.7, -41.77), V(0.41, 1.04, -41.67)) },
      steps: [{ kind: 'use', at: tr, touch: tr, palm: DOWN, fingers: V(0, 0, -1), radius: 0.03, inside: true, secs: 1.4, contactAt: 0.62, contact: toHand(rl, 0.03) }] };
  });
  const tasks: AwayTask[] = TASKS.map((x) => ({ id: x.id, pos: new THREE.Vector3(x.x, hx(x.x), x.z), radius: x.r ?? 1.8, label: label(`city.task.${x.id}`), need: x.need, ...job[x.id] }));
  // townsfolk and friends answer whenever you like; they never count towards leaving
  for (const p of people) if (!p.walk && !p.id.startsWith('group')) tasks.push({ id: `talk.${p.id}`, pos: p.pos, radius: 1.6, label: label('city.talk'), optional: true, repeat: true });

  // the walls in a grid of 8 m cells: the camera's clearance and the player's collision looked at every one of the
  // city's thousands of boxes every frame. Rebuilt when boxes are added. `wallsNear` lists the candidates in their own order
  const GC = 8, grid = new Map<number, number[]>(), stampOf: number[] = [], cand: number[] = [];
  let gridN = -1, stampN = 0;
  const gkey = (i: number, j: number) => (i + 4096) * 8192 + (j + 4096);
  const wallsNear = (x0: number, z0: number, x1: number, z1: number) => {
    if (gridN !== blocks.length) {
      grid.clear(); gridN = blocks.length;
      blocks.forEach((b, k) => { for (let i = Math.floor(b.min.x / GC); i <= Math.floor(b.max.x / GC); i++) for (let j = Math.floor(b.min.z / GC); j <= Math.floor(b.max.z / GC); j++) { const c = gkey(i, j); (grid.get(c) ?? grid.set(c, []).get(c)!).push(k); } });
    }
    cand.length = 0; stampN++;
    for (let i = Math.floor(x0 / GC); i <= Math.floor(x1 / GC); i++) for (let j = Math.floor(z0 / GC); j <= Math.floor(z1 / GC); j++) {
      const l = grid.get(gkey(i, j)); if (l) for (const k of l) if (stampOf[k] !== stampN) { stampOf[k] = stampN; cand.push(k); }
    }
    return cand.sort((a, b) => a - b);
  };
  /** A walk across the square (south of SQUARE_Z, between the shop fronts): a breadth-first search on a 0.4 m grid round
   *  everything standing in it (walls and props, grown by a body's 0.4 m), then pulled straight where the line is clear.
   *  The grid is made again when boxes are added. Start and goal in a blocked cell use the nearest free one. */
  const SQ = { G: 0.4, X0: -FRONT + 0.4, Z0: S + 1, nx: 0, nz: 0, n: -1, free: new Uint8Array(0) };
  const squareRoute = (ax: number, az: number, bx: number, bz: number): [number, number][] => {
    const { G, X0, Z0 } = SQ;
    if (SQ.n !== blocks.length) {
      SQ.n = blocks.length; SQ.nx = Math.ceil((FRONT - 0.4 - X0) / G) + 1; SQ.nz = Math.ceil((SQUARE_Z + 4 - Z0) / G) + 1;
      const f = SQ.free = new Uint8Array(SQ.nx * SQ.nz).fill(1), R = 0.4;
      for (const k of wallsNear(X0, Z0, FRONT, SQUARE_Z + 4)) {
        const b = blocks[k]; if (b.max.y <= 0.25 || b.min.y >= 1.8) continue;
        const i0 = Math.max(0, Math.floor((b.min.x - R - X0) / G)), i1 = Math.min(SQ.nx - 1, Math.ceil((b.max.x + R - X0) / G));
        const j0 = Math.max(0, Math.floor((b.min.z - R - Z0) / G)), j1 = Math.min(SQ.nz - 1, Math.ceil((b.max.z + R - Z0) / G));
        for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) f[i * SQ.nz + j] = 0;
      }
    }
    const { nx, nz, free } = SQ, cell = (x: number, z: number) => [Math.max(0, Math.min(nx - 1, Math.round((x - X0) / G))), Math.max(0, Math.min(nz - 1, Math.round((z - Z0) / G)))];
    const nearFree = (c: number[]) => { if (free[c[0] * nz + c[1]]) return c[0] * nz + c[1]; for (let r = 1; r < 8; r++) for (let di = -r; di <= r; di++) for (let dj = -r; dj <= r; dj++) { const i = c[0] + di, j = c[1] + dj; if (i >= 0 && j >= 0 && i < nx && j < nz && free[i * nz + j]) return i * nz + j; } return -1; };
    const s0 = nearFree(cell(ax, az)), g0 = nearFree(cell(bx, bz));
    if (s0 < 0 || g0 < 0) return [[ax, az], [bx, bz]];
    const prev = new Int32Array(nx * nz).fill(-1), q = new Int32Array(nx * nz); let qh = 0, qt = 0; q[qt++] = s0; prev[s0] = s0;
    while (qh < qt && prev[g0] < 0) { const c = q[qh++], i = (c / nz) | 0, j = c % nz; for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) { const u = i + di, w = j + dj; if (u < 0 || w < 0 || u >= nx || w >= nz) continue; const k = u * nz + w; if (!free[k] || prev[k] >= 0 || (di && dj && (!free[u * nz + j] || !free[i * nz + w]))) continue; prev[k] = c; q[qt++] = k; } }
    if (prev[g0] < 0) return [[ax, az], [bx, bz]];
    const path: number[] = []; for (let c = g0; ; c = prev[c]) { path.push(c); if (c === s0) break; } path.reverse();
    const P = (c: number): [number, number] => [X0 + ((c / nz) | 0) * G, Z0 + (c % nz) * G];
    // pulled straight: from each kept point, the furthest later one the line to which crosses only free cells
    const sees = (a: number, b: number) => { const [x0, z0] = P(a), [x1, z1] = P(b), n = Math.ceil(Math.hypot(x1 - x0, z1 - z0) / (G * 0.5)); for (let t = 1; t < n; t++) { const [i, j] = cell(x0 + (x1 - x0) * t / n, z0 + (z1 - z0) * t / n); if (!free[i * nz + j]) return false; } return true; };
    const out: [number, number][] = [[ax, az]]; let i = 0;
    while (i < path.length - 1) { let k = path.length - 1; while (k > i + 1 && !sees(path[i], path[k])) k--; out.push(P(path[k])); i = k; }
    out.push([bx, bz]); return out;
  };
  /**
   * The highest the follow camera may be (Infinity: no limit): under any roof over where you walk (an awning, a stall's
   * canopy, a shelter) that the line from your head to the camera passes under, so the camera never rises into one.
   * In a thick crowd it rose (crowdNear) into the stalls' awnings and the tram shelter's roof.
   */
  for (const c of dist.covers) covers.push(c);
  const ceiling = (fx: number, fz: number, fy: number, cx: number, cz: number) => {
    let top = Infinity;
    const x0 = Math.min(fx, cx) - 0.4, x1 = Math.max(fx, cx) + 0.4, z0 = Math.min(fz, cz) - 0.4, z1 = Math.max(fz, cz) + 0.4, dx = cx - fx, dz = cz - fz;
    for (const b of covers) {
      if (b.max.x < x0 || b.min.x > x1 || b.max.z < z0 || b.min.z > z1 || b.min.y < fy + 1.75 || b.min.y > fy + 7) continue;
      // the segment (a little wider than the camera) against the roof's footprint
      let t0 = 0, t1 = 1;
      for (const [o, d, lo, hi] of [[fx, dx, b.min.x - 0.35, b.max.x + 0.35], [fz, dz, b.min.z - 0.35, b.max.z + 0.35]] as [number, number, number, number][]) {
        if (Math.abs(d) < 1e-9) { if (o < lo || o > hi) { t0 = 2; break; } continue; }
        let a = (lo - o) / d, c = (hi - o) / d; if (a > c) [a, c] = [c, a];
        t0 = Math.max(t0, a); t1 = Math.min(t1, c);
      }
      if (t0 <= t1) top = Math.min(top, b.min.y - 0.3);
    }
    return top;
  };
  /** How far the camera may go from the player before a wall: 1 is all the way. */
  // the camera keeps 0.7 m off walls (it was 0.25 m: a wall beside the lens was inside the near fade's band, 0.22 to
  // 0.6 m, and read as a noisy dotted wall up close, the far NE street in the v5 clips)
  const WALL_M = 0.7;
  const CAR_M = 0.6; // how far the lens keeps off a car's body
  const clearance = (fx: number, fz: number, cx: number, cz: number) => {
    let best = 1;
    const dx = cx - fx, dz = cz - fz;
    for (const k of wallsNear(Math.min(fx, cx) - WALL_M, Math.min(fz, cz) - WALL_M, Math.max(fx, cx) + WALL_M, Math.max(fz, cz) + WALL_M)) {
      const b = blocks[k];
      if (b.max.y < 1.5) continue;
      // the margin is WALL_M, or less when you stand nearer the wall than that: the line then starts outside the grown
      // box and the wall still counts. It was skipped (its entry was behind you), so with your back to a wall the camera
      // swung straight through it and showed the street through the building (the owner, 2026-11-29)
      const ex = Math.max(b.min.x - fx, 0, fx - b.max.x), ez = Math.max(b.min.z - fz, 0, fz - b.max.z), m = Math.min(WALL_M, Math.max(0.04, Math.hypot(ex, ez) - 0.1));
      let t0 = 0, t1 = 1;
      for (const [o, d, lo, hi] of [[fx, dx, b.min.x - m, b.max.x + m], [fz, dz, b.min.z - m, b.max.z + m]] as [number, number, number, number][]) {
        if (Math.abs(d) < 1e-9) { if (o < lo || o > hi) { t0 = 2; break; } continue; }
        let a = (lo - o) / d, c = (hi - o) / d; if (a > c) [a, c] = [c, a];
        t0 = Math.max(t0, a); t1 = Math.min(t1, c);
      }
      if (t0 <= t1 && t0 < best) best = t0;
    }
    return best;
  };

  /** The lens keeps 1.5 m off the tram's body (x -3.5..-0.9 at its widest, rounded ends). */
  const tramOff = (p: THREE.Vector3) => {
      const x0 = -3.45, x1 = -0.95, z0 = TRAM_Z - 6.4, z1 = TRAM_Z + 6.4, M = 1.5;
      const nx = Math.max(x0, Math.min(p.x, x1)), nz = Math.max(z0, Math.min(p.z, z1)), dx = p.x - nx, dz = p.z - nz, d = Math.hypot(dx, dz);
      if (d >= M) return;
      if (d > 1e-4) { p.x = nx + (dx / d) * M; p.z = nz + (dz / d) * M; return; }
      const o = [[p.x - x0, -1, 0], [x1 - p.x, 1, 0], [p.z - z0, 0, -1], [z1 - p.z, 0, 1]].sort((a, b) => a[0] - b[0])[0];
      p.x += o[1] * (o[0] + M); p.z += o[2] * (o[0] + M);
  };
  /** Inside a wall (a collision box at least 1.5 m tall, grown by m)? */
  const inWallAt = (x: number, y: number, z: number, m: number) => {
    for (const k of wallsNear(x - m, z - m, x + m, z + m)) { const b = blocks[k]; if (b.max.y >= 1.5 && y > b.min.y - m && y < b.max.y + m && x > b.min.x - m && x < b.max.x + m && z > b.min.z - m && z < b.max.z + m) return b; }
    return null;
  };
  // ---- the boarding and the take-off (boarding.ts): the six walk up the gantry into the liner one after another, its
  // hatch shuts and it lifts off over the city. The camera is the game's own ----
  /** board in this order; he (the player) goes last and looks back */
  const ORDER: CrewId[] = ['explorer', 'strong', 'social', 'builder', 'medic'];
  let outroT = -1, outroDone: (() => void) | null = null, outroCam: THREE.PerspectiveCamera | null = null;
  const boarding = new Set<CityPerson>();
  function startOutro(playerFig: Character | null, done: () => void) {
    if (!boardingKit) { done(); return; }
    outroT = 0; outroDone = done;
    const crew = ORDER.map((id) => people.find((q) => q.id === id)).filter((q): q is CityPerson => !!q);
    const all: CityPerson[] = [...crew];
    if (playerFig) all.push({ id: 'player', fig: playerFig, pos: playerFig.root.position, yaw: 0, pose: 'idle', phase: 0 });
    for (const q of all) boarding.add(q);
    boardingKit.start(all, endOutro);
  }
  function endOutro() {
    if (outroT < 0) return;
    outroT = -1;
    if (outroCam) boardingKit?.restoreFov(outroCam);
    const d = outroDone; outroDone = null; d?.();
  }
  function skipOutro() { if (outroT >= 0) boardingKit?.skip(); }
  function outro(dt: number, time: number, cam?: THREE.PerspectiveCamera) {
    outroT += dt; if (cam) outroCam = cam;
    boardingKit?.update(dt, time, cam);
  }

  // phones: the big painted canvases at half size (a quarter of their memory)
  if (tier === 0 && CANVAS_HALF) CANVAS_SAVED.mb = Math.round(halveCanvases(scene) / 1e6);
  return {
    outro: { start: startOutro, skip: skipOutro, get active() { return outroT >= 0; }, get remaining() { return outroT >= 0 ? boardingKit?.remaining ?? 0 : 0; } },
    /** Test: the boarding played on its own clock, checked every 1/30 s (boarding.ts check()). */
    boardingCheck: () => boardingKit?.check() ?? null,
    /** Test: the liner's make-up, mesh by mesh (the same list as the films' ship). */
    linerDesign: () => boardingKit?.design() ?? null,
    /** Test: the take-off's swept path and its camera against the city (boarding.ts clearance()). */
    takeoffClearance: () => boardingKit?.clearance() ?? null,
    /** Test: the tallest thing every G m round a point (choosing the pad). */
    takeoffMap: (x: number, z: number, span?: number, G?: number) => boardingKit?.heightMap(x, z, span, G) ?? null,
    // what the sky is doing, for the ears (soundscape.ts lays the rain bed under the street)
    get weather() { return { rain: day.state.rain, night: day.state.night }; },
    mapLayer: {
      id: 'zenvora', bounds: [DIST_BOUNDS[0] - 20, DIST_BOUNDS[1] - 6, DIST_BOUNDS[2] + 6, DIST_BOUNDS[3] + 6], pxPerM: 3, span: 80, northPlusZ: true,
      paint(g, X, Y) {
        g.fillStyle = '#1b1922'; g.fillRect(0, 0, g.canvas.width, g.canvas.height);
        dist.paint(g, X, Y);
        const W = (x0: number, x1: number, z0: number, z1: number, c: string) => { g.fillStyle = c; g.fillRect(Math.min(X(x0), X(x1)), Math.min(Y(z0), Y(z1)), Math.abs(X(x1) - X(x0)), Math.abs(Y(z1) - Y(z0))); };
        W(-78, 78, S - 30, N + 4, '#1b1922');
        W(-FRONT, FRONT, S - 30, N + 2, '#8b8378'); // pavements
        W(-4, 4, S - 30, N + 2, '#3d3b44'); // the road
        g.fillStyle = '#e9dfc8'; for (let z = S; z < N; z += 6) W(-0.08, 0.08, z - 1.5, z + 1.5, '#e9dfc8');
        for (const f of facadesOut) W(f.side * FRONT, f.side * (FRONT + 12), f.z1 + 0.2, f.z0 - 0.2, f.h < 6 ? '#4a4556' : '#5d566c');
        for (const st of sideStreets) {
          const X2 = (d: number) => st.side * d, zc = (st.z0 + st.z1) / 2;
          W(X2(FRONT + 12), X2(FRONT + SIDE_L - 2), st.z0, st.z0 + 10, '#5d566c'); W(X2(FRONT + 12), X2(FRONT + SIDE_L - 2), st.z1 - 10, st.z1, '#5d566c');
          W(X2(FRONT), X2(FRONT + SIDE_L + 17), st.z1, st.z0, '#8b8378'); W(X2(FRONT + SIDE_L - 2), X2(FRONT + SIDE_L + 17), zc - 11, zc + 11, '#8b8378');
          W(X2(FRONT + SIDE_L + 17), X2(FRONT + SIDE_L + 21), zc - 17, zc + 17, '#5d566c'); W(X2(FRONT + SIDE_L - 1), X2(FRONT + SIDE_L + 17), zc + 11, zc + 17, '#5d566c'); W(X2(FRONT + SIDE_L - 1), X2(FRONT + SIDE_L + 17), zc - 17, zc - 11, '#5d566c');
          g.beginPath(); g.fillStyle = '#7fd8ff'; g.arc(X(X2(FRONT + SIDE_L + 8)), Y(zc), 10, 0, Math.PI * 2); g.fill();
          g.fillStyle = '#f2ebdd'; g.fillText(label(st.side > 0 ? 'city.map.fountain' : 'city.map.statue'), X(X2(FRONT + SIDE_L + 8)), Y(zc) + 22);
        }
        W(FRONT, FRONT + FLAT_D, FLAT_Z0, FLAT_Z1, '#b39a6e'); // the flat
        for (const r of SHOPS) if (ROOMS.has(r.id)) W(r.side * FRONT, r.side * (FRONT + SHOP_ROOM.depth), r.z - SHOP_ROOM.half, r.z + SHOP_ROOM.half, '#b39a6e'); // the shops you can walk into
        W(-4, 4, S - 30, SQUARE_Z, '#8b8378'); // the square: no road
        W(-12, 12, S - 30, S - 1.5, '#6f6a62'); // the gate plaza
        W(-3, 3, S - 2.5, S - 0.5, '#e8a33d');
        g.font = '600 13px Barlow, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
        for (const sh of SHOPS) { g.fillStyle = '#f2ebdd'; g.fillText(sh.name, X(sh.side * (FRONT + 6)), Y(sh.z)); }
        g.fillStyle = '#e8a33d'; g.fillText(label('city.map.gate'), X(0), Y(S - 14));
        g.fillStyle = '#14120e'; g.fillText(label('city.map.flat'), X(FRONT + FLAT_D / 2), Y(67.7));
      },
      // along the street: out of (or into) the flat by its door, then down the pavement or the road
      route(ax, az, bx, bz) {
        // anywhere off the bazaar itself: the city's grid router (pavements first, roads crossed at junctions)
        const street = (x: number, z: number) => Math.abs(x) < FRONT + FLAT_D && z > S - 2 && z < N + 2;
        if (!street(ax, az) || !street(bx, bz)) return nav.route(ax, az, bx, bz);
        const inFlat = (x: number, z: number) => x > FRONT && x < FRONT + FLAT_D && z > FLAT_Z0 && z < FLAT_Z1;
        const pts: [number, number][] = [[ax, az]];
        // within the flat, or within one shop: straight there (sent along the pavement's lane, the walk from the bedroom to
        // the kitchen went out at the street wall and stayed against it)
        if ((inFlat(ax, az) && inFlat(bx, bz)) || (roomOf(ax, az) && roomOf(ax, az) === roomOf(bx, bz))) return [[ax, az], [bx, bz]];
        if (inFlat(ax, az) && !inFlat(bx, bz)) pts.push([FRONT + 0.8, 65.4], [FRONT - 1.2, 65.4]);
        // a shop room: in and out by its doorway
        const rA = roomOf(ax, az), rB = roomOf(bx, bz), doorZ = (r: typeof rA) => r!.z + (SHOP_ROOM.door[0] + SHOP_ROOM.door[1]) / 2;
        if (rA && rA !== rB) pts.push([rA.side * (FRONT + 1.2), doorZ(rA)], [rA.side * (FRONT - 1.2), doorZ(rA)]);
        const tail: [number, number][] = inFlat(bx, bz) && !inFlat(ax, az) ? [[FRONT - 1.2, 65.4], [FRONT + 0.8, 65.4]] : rB && rB !== rA ? [[rB.side * (FRONT - 1.2), doorZ(rB)], [rB.side * (FRONT + 1.2), doorZ(rB)]] : [];
        const [cx, cz] = pts[pts.length - 1], [ex, ez] = tail[0] ?? [bx, bz];
        const laneOf = (x: number) => (x < 0 ? -1 : 1) * Math.max(5.4, Math.min(6.8, Math.abs(x))); // the middle of the pavement, clear of the awnings and the stalls
        // across the road: where nothing stands in the way from pavement to pavement (a straight line at the goal's z ran
        // into the stall mats at the kerb and into the tram's side: the walker stood there, 2026-11-26 glitch_check)
        const crosses = Math.sign(cx || 1) !== Math.sign(ex || 1) && Math.abs(ex - cx) > 4;
        const clear = (zz: number) => { for (const k of wallsNear(-7, zz - 1.1, 7, zz + 1.1)) { const b = blocks[k]; if (b.max.y > 0.25 && b.min.y < 1.8 && b.max.z > zz - 1.1 && b.min.z < zz + 1.1 && b.max.x > -7 && b.min.x < 7) return false; } return true; }; // a lane 2.2 m wide: a walker drifts off the line a little
        // already off the kerb (the route is asked again every half second as he goes): on across from where he is. Sent
        // back to his own pavement first, he swung between the road and the kerb at (4.2, 41.3) for minutes (g_city4)
        // along a pavement from z0 to z1 near lane x: the lane round whatever stands in it. A straight walk down the lane
        // x -6.8 ran into the fruit stall at (-6.4, 18) and the walker (and a player on the GPS line) stood against its
        // north side at (-6.8, 20.15) for minutes on the way to the chai stall (P9 GPU take, 2026-11-26). A search over
        // lanes 0.4 m apart and rows 0.5 m apart, forward or sideways, the lane asked for preferred.
        const along = (x: number, z0: number, z1: number): [number, number][] => {
          const sd = x < 0 ? -1 : 1, n = Math.max(1, Math.ceil(Math.abs(z1 - z0) / 0.5)), st = (z1 - z0) / n, R = 0.45, RZ = 0.3;
          const L: number[] = []; for (let a = 4.5; a <= 8.95; a += 0.4) L.push(a);
          const bs = wallsNear(sd > 0 ? 4 : -FRONT, Math.min(z0, z1) - 1, sd > 0 ? FRONT : -4, Math.max(z0, z1) + 1).map((k) => blocks[k]).filter((b) => b.max.y > 0.25 && b.min.y < 1.8);
          const hit = (xa: number, xb: number, za: number, zb: number, rz: number) => { const x0 = Math.min(xa, xb) - R, x1 = Math.max(xa, xb) + R, lo = Math.min(za, zb) - rz, hi = Math.max(za, zb) + rz; for (const b of bs) if (b.max.x > x0 && b.min.x < x1 && b.max.z > lo && b.min.z < hi) return true; return false; };
          const pref = Math.abs(x), li0 = L.reduce((m, a, i) => (Math.abs(a - pref) < Math.abs(L[m] - pref) ? i : m), 0), Z = (j: number) => z0 + j * st;
          if (!bs.length || !hit(sd * L[li0], sd * L[li0], z0 + st * 0.5, z1, RZ)) return [[x, z0], [x, z1]];
          const cost: number[][] = [], from: number[][] = [];
          for (let j = 0; j <= n; j++) {
            const c = L.map(() => Infinity), f = L.map(() => -1);
            if (j === 0) c[li0] = 0;
            else for (let i = 0; i < L.length; i++) { const p = cost[j - 1][i]; if (p < Infinity && !hit(sd * L[i], sd * L[i], Z(j - 1), Z(j), j - 1 === 0 ? 0 : RZ)) { c[i] = p + Math.abs(st) * (1 + 0.6 * Math.abs(L[i] - pref)); f[i] = i; } }
            // sideways within the row: one sweep each way (each step 0.4 m)
            for (const dir of [1, -1]) for (let i = dir > 0 ? 1 : L.length - 2; i >= 0 && i < L.length; i += dir) { const k = i - dir; if (c[k] + 0.5 < c[i] && !hit(sd * L[k], sd * L[i], Z(j), Z(j), RZ)) { c[i] = c[k] + 0.5; f[i] = 100 + k; } }
            cost.push(c); from.push(f);
          }
          let i = cost[n][li0] < Infinity ? li0 : cost[n].reduce((m, v, k) => (v < cost[n][m] ? k : m), 0);
          if (cost[n][i] === Infinity) return [[x, z0], [x, z1]];
          const out: [number, number][] = [];
          for (let j = n; j >= 0;) { out.push([+(sd * L[i]).toFixed(2), +Z(j).toFixed(2)]); const f = from[j][i]; if (f < 0) break; if (f >= 100) i = f - 100; else j--; }
          out.reverse();
          // only the corners
          const pts2 = out.filter((q, k) => k === 0 || k === out.length - 1 || !((q[0] === out[k - 1][0] && q[0] === out[k + 1][0]) || (q[1] === out[k - 1][1] && q[1] === out[k + 1][1])));
          if (Math.abs(pts2[0][0] - x) > 0.05) pts2.unshift([x, z0]);
          return pts2;
        };
        // the square (south of SQUARE_Z) is for people: no road to cross, but the tram, the fountain, benches, planters and
        // bollards stand about in it, so no straight strip runs across it and the crossing search below sent the walker
        // north to the turning circle and into the cars to get from the tram to the fountain (GPU take after4). In it:
        // the grid search (squareRoute); into it or out of it: along your own pavement to its edge, then the grid
        const inSq = (z: number) => z < SQUARE_Z - 0.5, edge = SQUARE_Z - 1;
        if (inSq(cz) || inSq(ez)) {
          if (inSq(cz) && inSq(ez)) return [...pts, ...squareRoute(cx, cz, ex, ez).slice(1), ...tail, [bx, bz]];
          if (inSq(ez)) { const la = laneOf(cx); if (Math.abs(la - cx) > 0.5) pts.push([la, cz]); pts.push(...along(la, cz, edge)); return [...pts, ...squareRoute(la, edge, ex, ez).slice(1), ...tail, [bx, bz]]; }
          const lb = laneOf(ex); pts.push(...squareRoute(cx, cz, lb, edge).slice(1));
          if (Math.abs(ez - edge) > 0.5) pts.push(...along(lb, edge, ez)); return [...pts, ...tail, [bx, bz]];
        }
        const onRoad = Math.abs(cx) < 5.2, from = onRoad ? cz : ez;
        let zx = from;
        if (crosses) for (let d = 0; d <= 24; d += 0.5) { if (clear(from + (from < cz ? d : -d))) { zx = from + (from < cz ? d : -d); break; } if (clear(from - (from < cz ? d : -d))) { zx = from - (from < cz ? d : -d); break; } }
        if (crosses && onRoad) { const lb = laneOf(ex); if (Math.abs(zx - cz) > 0.5) pts.push([cx, zx]); if (Math.abs(ez - zx) > 0.5) pts.push(...along(lb, zx, ez)); else pts.push([lb, zx]); }
        else if (crosses) { const la = laneOf(cx), lb = laneOf(ex); if (Math.abs(la - cx) > 0.5 && Math.abs(zx - cz) <= 0.5) pts.push([la, cz]); if (Math.abs(zx - cz) > 0.5) pts.push(...along(la, cz, zx)); else pts.push([la, zx]); if (Math.abs(ez - zx) > 0.5) pts.push(...along(lb, zx, ez)); else pts.push([lb, zx]); }
        else if (Math.abs(ez - cz) > 4) pts.push(...along(laneOf(cx), cz, ez));
        return [...pts, ...tail, [bx, bz]];
      },
    },
    /** Test hook: the walls (collision boxes) within r of a point, [x0, z0, x1, z1, y1] each, and how many come from where. */
    /** Test hook (tools/city_layout.py): the jobs (where you stand, what you face, the prop's box, each step's touch point
     *  and whether a surface is there: a ray down onto it, or across onto its face, must meet something within a few cm of
     *  it), the walls, the cars' loop and the districts' roads, the props as placed, the people standing, and the shop
     *  fronts' glass seen from inside each room (a ray from the room out through the front must meet the glass). */
    layout() {
      const R = new THREE.Raycaster(); R.camera = new THREE.PerspectiveCamera(); // (sprites need a camera to be hit; they are left out anyway)
      const hits = (o: THREE.Vector3, d: THREE.Vector3, far: number) => { R.set(o, d); R.far = far; return R.intersectObjects([oldTown], true).filter((h) => !inBody(h.object) && !(h.object as THREE.Sprite).isSprite && (h.object.visible || !h.object.name)); }; // (a stretch of street far from the camera is hidden, not gone: its merged meshes still count; a named thing hidden is taken)
      const surface = (q: THREE.Vector3, from: THREE.Vector3) => {
        const down = hits(q.clone().add(new THREE.Vector3(0, 0.25, 0)), new THREE.Vector3(0, -1, 0), 0.4)[0];
        const dir = new THREE.Vector3(q.x - from.x, 0, q.z - from.z).normalize(), across = hits(q.clone().addScaledVector(dir, -0.35), dir, 0.6)[0];
        return { down: down ? +(0.25 - down.distance).toFixed(3) : null, across: across ? +(across.distance - 0.35).toFixed(3) : null, what: (down ?? across)?.object.name || (down ?? across)?.object.type || null };
      };
      const v = (q: THREE.Vector3) => [+q.x.toFixed(3), +q.y.toFixed(3), +q.z.toFixed(3)];
      const jobs = tasks.filter((k) => k.steps).map((k) => ({ id: k.id, stand: v(k.stand!), face: v(k.face!), prop: k.prop ? { name: k.prop.name, min: v(k.prop.box.min), max: v(k.prop.box.max) } : null,
        steps: k.steps!.map((s) => ({ kind: s.kind, at: s.at ? v(s.at) : null, touch: s.touch ? v(s.touch) : null, inside: !!s.inside, surface: s.touch ? surface(s.touch, k.stand!) : null })) }));
      const glass = roomAt.map((r) => {
        const out = -r.side, o = new THREE.Vector3(r.side * (FRONT + 2.5), 1.5, r.z - 1.3), d = new THREE.Vector3(out, 0, 0);
        const mat = (x: THREE.Intersection) => { const m = (x.object as THREE.Mesh).material; return (Array.isArray(m) ? m[x.face?.materialIndex ?? 0] : m) as THREE.Material | undefined; };
        const all = hits(o, d, 3.5), h = all.find((x) => mat(x)?.transparent);
        return { id: r.id, fromInside: h ? +h.distance.toFixed(2) : null, first: all.slice(0, 3).map((x) => [+x.distance.toFixed(2), x.object.name || x.object.type, mat(x)?.type ?? '', !!mat(x)?.transparent]), twoSided: glassShopM.side === THREE.DoubleSide, panes: glassPanes };
      });
      const props: [string, number, number, number][] = [];
      for (const e of placed.values()) for (const m of e.at) { TMP_V.setFromMatrixPosition(m); props.push([e.name, +TMP_V.x.toFixed(2), +TMP_V.y.toFixed(2), +TMP_V.z.toFixed(2)]); }
      return {
        jobs, glass, props, spawn: [12.4, 68.4], rooms: roomAt.map((r) => r.id),
        blocks: blocks.map((b) => [+b.min.x.toFixed(3), +b.min.z.toFixed(3), +b.max.x.toFixed(3), +b.max.z.toFixed(3), +b.min.y.toFixed(2), +b.max.y.toFixed(2)]),
        loop: LOOP.pts.filter((_q, i) => i % 2 === 0).map(([x, z], i, a) => { const [nx, nz] = a[(i + 1) % a.length], [px, pz] = a[(i - 1 + a.length) % a.length]; return [+x.toFixed(3), +z.toFixed(3), +Math.atan2(nx - px, nz - pz).toFixed(4)]; }),
        car: { halfLength: 2.35, halfWidth: 1.0 }, square: SQUARE_Z,
        roads: dist.driven(),
        people: people.filter((q) => !q.walk).map((q) => [q.id, +q.pos.x.toFixed(2), +q.pos.z.toFixed(2)]),
      };
    },
    /** Test hook: is the point inside a wall (a collision box at least 1.5 m tall, grown by `m`)? Its box if so. */
    inWall(x: number, y: number, z: number, m = 0.1) { const b = inWallAt(x, y, z, m); return b ? [+b.min.x.toFixed(2), +b.min.z.toFixed(2), +b.max.x.toFixed(2), +b.max.z.toFixed(2), +b.max.y.toFixed(2)] : null; },
    blocksAt(x: number, z: number, r = 0.4) { return wallsNear(x - r, z - r, x + r, z + r).map((k) => { const b = blocks[k]; return [k, +b.min.x.toFixed(2), +b.min.z.toFixed(2), +b.max.x.toFixed(2), +b.max.z.toFixed(2), +b.max.y.toFixed(2)]; }).filter((b) => x > (b[1] as number) - r && x < (b[3] as number) + r && z > (b[2] as number) - r && z < (b[4] as number) + r); },
    /** Test hook: how a person is drawn now: a body, a card standing in for one, or (never, within sight) nothing. */
    crowdNear() { return crowdK; },
    pending() { const w: string[] = []; if (figsLeft > 0) w.push(`bodies ${figsLeft}`); if (propsLeft > 0) w.push(`props ${propsLeft}`); if (poolDrawn && !poolDone) w.push('pools drawing'); if (bakeBodies.length >= 4 && !baker?.done) w.push('card atlas baking'); if (prebaking) w.push('prebake'); return w; },
    drawnAs(id: string) { const i = people.findIndex((q) => q.id === id); return i < 0 ? 'none' : people[i].fig.root.visible && !people[i].fig.faded && oldTown.visible ? 'body' : stand.some((x) => x.k === i) ? 'card' : 'none'; },
    get perfState() { return { tier, bodyCap: BODY_CAP, oldTown: oldTown.visible, cards: stand.length, probe: (() => { try { return probe?.debug() ?? null; } catch { return 'unreadable'; } })(), envI: scene.environmentIntensity, hour: day.state.hour, exposure: day.state.exposure }; },
    /** Test hook (tools/pedglitch.js): everyone in the street as drawn this frame, [id, 'b' body or 'c' card, look, x, y, z,
     * facing, body lod], and the cars [x, z, yaw]. Nobody drawn is not listed. */
    pedProbe() {
      const out: (string | number)[][] = [], st = new Map<number, StandIn>();
      for (const s of stand) st.set(s.k, s);
      const body = (id: string, f: Character, look: number | string) => out.push([id, 'b', look, f.root.position.x, f.root.position.y, f.root.position.z, f.root.rotation.y, f.lodState]);
      const card = (id: string, s: StandIn) => out.push([id, 'c', dense.standLook(s), s.x, s.y, s.z, s.yaw ?? 0, -1]);
      if (oldTown.visible) {
        people.forEach((q, i) => { const f = q.fig; if (f.root.visible && !f.faded) body('p:' + q.id, f, lookOf.get(f) ?? q.id); else { const s = st.get(i); if (s) card('p:' + q.id, s); } });
        const cards = dense.cards, taken = dense.taken;
        for (let i = 0; i < cards.length; i++) {
          const b = byCard.get(i);
          if (b) { if (b.fig.root.visible && !b.fig.faded) body('c:' + i, b.fig, b.look); }
          else if (!taken[i]) out.push(['c:' + i, 'c', dense.cardLook(i), cards[i].x, 0.14, cards[i].z, cards[i].v > 0 ? 0 : Math.PI, -1]);
        }
      }
      dist.peds.forEach((q, i) => {
        const b = dpool.find((x) => x.ped === i);
        if (b) { if (b.fig.root.visible && !b.fig.faded) body('d:' + i, b.fig, b.look); }
        else { const s = st.get(1e6 + i); if (s) card('d:' + i, s); }
      });
      const d = dist.traffic();
      // why someone near is a card (tools/pedglitch.js logs it with each cardClose): the townsfolk's bodies used and the
      // cap left, the painted crowd's bodies wanted, and the looks of the pool's free bodies
      const diag = { used: usedLog, left: bodiesLeft, cardsNear, pinned: crowdPinned + pedPinned, want: wantLog.length, held: byCard.size, free: crowdPool.filter((b) => b.card < 0).map((b) => b.look), cut, view: [+VIEW_C.x.toFixed(2), +VIEW_C.y.toFixed(2), +VIEW_C.z.toFixed(2), +CAM_F0.x.toFixed(3), +CAM_F0.z.toFixed(3)], folk: people.filter((q) => q.fig.root.visible && Math.hypot(q.pos.x - VIEW_C.x, q.pos.z - VIEW_C.z) < CROWD_FAR && inView(q.pos.x, q.pos.y, q.pos.z)).map((q) => q.id) };
      return { diag, peds: out, cars: [...d.cars, ...(oldTown.visible ? traffic.map((c) => [c.x, c.z, c.yaw]) : [])], far: dense.far, old: oldTown.visible, crossing: dist.peds.flatMap((q, i) => (q.mode === 'cross' ? ['d:' + i] : [])) };
    },
    /** Test hook (tools/traffic_smoke.py): the cars and the people, old town and districts, this frame. */
    trafficState() {
      const d = dist.traffic();
      const cars = [...d.cars, ...traffic.map((c) => [c.x, c.z, c.yaw])];
      const peds = [...d.peds, ...dense.cards.map((q) => [q.x, q.z, 0]), ...people.filter((q) => q.fig.root.visible).map((q) => [q.pos.x, q.pos.z, 0])];
      return { cars, peds, old: oldTown.visible };
    },
    crowdState() {
      const cards = dense.cards, taken = dense.taken, c = lastCam;
      let nearN = 0, lost = 0;
      // who walks the painted crowd as a body: card, the pool body's index and look, metres from the camera (soak_smoke's bump test)
      const held = c ? [...byCard.entries()].map(([i, b]) => [i, crowdPool.indexOf(b), b.look, +Math.hypot(cards[i].x - c.x, cards[i].z - c.z).toFixed(2), +cards[i].x.toFixed(2), +cards[i].z.toFixed(2)]) : [];
      if (c) cards.forEach((q, i) => { if (Math.hypot(q.x - c.x, q.z - c.z) < TAKE) { nearN++; if (taken[i] && !(byCard.get(i)?.fig.root.visible) && !inLens(q.x, q.z)) lost++; } }); // someone cleared from the lens is not lost
      // the districts: every walker within 30 m of the camera is a body or a card, never nothing
      let dnear = 0, dlost = 0;
      dist.peds.forEach((q, i) => { if (Math.hypot(q.x - pedsAt.x, q.z - pedsAt.z) < 30) { dnear++; if (!dpool.some((b) => b.ped === i && b.fig.root.visible) && !stand.some((x) => x.k === 1e6 + i) && !inLens(q.x, q.z)) dlost++; } });
      // per step of soak_smoke's bump test: the budget, who is wanted, who is pinned, the lens, each held body's own fade
      // a card at your elbow that the pool could have walked (a body of its look was free); with one body a look a second
      // walker of a look already held stays a card: counted apart (elbowSameLook, a limit of the pool)
      const atElbow = you ? cards.map((_q, k) => k).filter((k) => !byCard.has(k) && Math.hypot(cards[k].x - you!.position.x, cards[k].z - you!.position.z) < 1.2) : [];
      const elbowCards = atElbow.filter((k) => crowdPool.some((b) => b.card < 0 && b.look === k % NLOOK)).length, elbowSameLook = atElbow.length - elbowCards;
      const nearCards = you ? cards.map((q, i) => [i, +q.x.toFixed(2), +q.z.toFixed(2), Math.hypot(q.x - you!.position.x, q.z - you!.position.z)]).filter((r) => r[3] < 9).map((r) => r.slice(0, 3)) : [];
      const dbg = { elbowCards, elbowSameLook, nearCards, want: wantLog, pinned: crowdPinned, pedPinned, used: usedLog, cardsNear, line: lineLog, lensOn: lens.on,
        figs: [...byCard.entries()].map(([i, b]) => [i, b.fig.root.visible ? 1 : 0, b.fig.faded ? 1 : 0, inLens(cards[i].x, cards[i].z) ? 1 : 0]),
        peds: dpool.filter((b) => b.ped >= 0).map((b) => [b.ped, dpool.indexOf(b), b.look, +Math.hypot(dist.peds[b.ped].x - pedsAt.x, dist.peds[b.ped].z - pedsAt.z).toFixed(2), +dist.peds[b.ped].x.toFixed(2), +dist.peds[b.ped].z.toFixed(2)]) };
      return { dbg, held, near: nearN, bodies: crowdPool.filter((b) => b.card >= 0 && b.fig.root.visible).length, lost, room: bodiesLeft, dnear, dbodies: dpool.filter((b) => b.ped >= 0 && b.fig.root.visible).length, dlost };
    },
    scene, gravity: 22, jump: 6.2, spawn: new THREE.Vector3(12.4, FLOOR, 68.4), tasks, people, clearance, ceiling,
    keepOff(p) {
      // the lens keeps 0.9 m off anyone drawn as a body, so nobody has to be hidden at the lens (it went through heads,
      // and the bodies there were hidden: people vanishing up close)
      if (p.y < 2.4) {
        const push = (o: THREE.Object3D) => { const dx = p.x - o.position.x, dz = p.z - o.position.z, d = Math.hypot(dx, dz); if (d < 0.9 && d > 1e-4) { p.x = o.position.x + (dx / d) * 0.9; p.z = o.position.z + (dz / d) * 0.9; } };
        if (oldTown.visible) { for (const q of people) if (q.fig.root.visible) push(q.fig.root); for (const b of crowdPool) if (b.card >= 0 && b.fig.root.visible) push(b.fig.root); }
        for (const b of dpool) if (b.ped >= 0 && b.fig.root.visible) push(b.fig.root);
      }
      // and off walls (WALL_M): pushed out of the nearest face of any wall it has come within that of
      for (const k of wallsNear(p.x - WALL_M, p.z - WALL_M, p.x + WALL_M, p.z + WALL_M)) {
        const b = blocks[k]; if (b.max.y < 1.5 || p.y > b.max.y + 0.3) continue;
        const cx = Math.max(b.min.x, Math.min(p.x, b.max.x)), cz = Math.max(b.min.z, Math.min(p.z, b.max.z)), dx = p.x - cx, dz = p.z - cz, d = Math.hypot(dx, dz);
        // no further off than you are yourself (the clearance's own margin): pushed out to 0.7 m from a wall you stood
        // with your back to, the lens went past your head and looked back at your face
        const fm = you ? Math.min(WALL_M, Math.max(0.04, Math.hypot(Math.max(b.min.x - you.position.x, 0, you.position.x - b.max.x), Math.max(b.min.z - you.position.z, 0, you.position.z - b.max.z)) - 0.1)) : WALL_M;
        if (d >= fm || d < 1e-4) continue; // (inside one: the clearance pull deals with that)
        p.x = cx + (dx / d) * fm; p.z = cz + (dz / d) * fm;
      }
      // and off cars (a box 2.3 m by 1 m either way of its middle, in its own heading): walking in the road the lens sat
      // against a car's grille (the 1.2.0 store take t03)
      if (p.y < 2.2) {
        const car = (x: number, z: number, yaw: number) => {
          const fx = Math.sin(yaw), fz = Math.cos(yaw), dx = p.x - x, dz = p.z - z, al = dx * fx + dz * fz, ac = dx * fz - dz * fx;
          const HL = 2.3 + CAR_M, HW = 1.0 + CAR_M;
          if (Math.abs(al) >= HL || Math.abs(ac) >= HW) return;
          // out through the nearer side or end
          const nal = HL - Math.abs(al) < HW - Math.abs(ac) ? Math.sign(al || 1) * HL : al, nac = nal === al ? Math.sign(ac || 1) * HW : ac;
          p.x = x + nal * fx + nac * fz; p.z = z + nal * fz - nac * fx;
        };
        dist.eachCar(car);
        if (oldTown.visible) for (const c of traffic) car(c.x, c.z, c.yaw);
      }
      // the tram's body (x -3.5..-0.9 at its widest, rounded ends): the lens keeps 1.5 m off it
      if (p.y <= 4.6) tramOff(p);
      // whatever the pushes did, the lens never ends inside a wall: back towards you until it is out (the tram's push
      // put it inside the lamp post beside its door, city_layout's camera probe)
      if (you && inWallAt(p.x, p.y, p.z, 0.12)) {
        const fx = you.position.x, fz = you.position.z, x0 = p.x, z0 = p.z; let lo = 0, hi = 1;
        for (let i = 0; i < 12; i++) { const m = (lo + hi) / 2; if (inWallAt(fx + (x0 - fx) * m, p.y, fz + (z0 - fz) * m, 0.12)) hi = m; else lo = m; }
        p.x = fx + (x0 - fx) * lo; p.z = fz + (z0 - fz) * lo;
      }
    },
    // the hero views: stepping out of the flat, the square (only once you have held the tram's door, and past the tram's
    // south end at z -38.5: at z -40..-30 it took the camera on any walk beside the tram), and the run to the gate (after the ring)
    // (the gate run: a gentle look up, the camera about 1.2 m up; at 0.34 it sat on the ground and the crowd filled the frame)
    vistas: [{ x0: 4, x1: FRONT - 0.4, z0: 63, z1: 69, yaw: 0, pitch: 0.42, secs: 4 }, { x0: -8, x1: 8, z0: -42, z1: -39, yaw: 0, pitch: 0.3, secs: 3.5, after: 'tram' }, { x0: -9, x1: 9, z0: -76, z1: -66, yaw: 0, pitch: 0.08, secs: 5, after: 'ring' }],
    height: (x, z) => H(x, z),
    collide(p, r) {
      for (const k of wallsNear(p.x - r - 0.1, p.z - r - 0.1, p.x + r + 0.1, p.z + r + 0.1)) {
        const b = blocks[k];
        if (p.y > b.max.y || p.y + 1.8 < b.min.y) continue;
        const cx = Math.max(b.min.x, Math.min(p.x, b.max.x)), cz = Math.max(b.min.z, Math.min(p.z, b.max.z));
        const dx = p.x - cx, dz = p.z - cz, dd = Math.hypot(dx, dz);
        if (dd < r) {
          if (dd > 1e-6) { p.x = cx + dx / dd * r; p.z = cz + dz / dd * r; }
          else {
            const o = [p.x - b.min.x, b.max.x - p.x, p.z - b.min.z, b.max.z - p.z], m = Math.min(...o);
            if (m === o[0]) p.x = b.min.x - r; else if (m === o[1]) p.x = b.max.x + r; else if (m === o[2]) p.z = b.min.z - r; else p.z = b.max.z + r;
          }
        }
      }
      dist.carCollide(p, r);
      // the cars, in their own heading (round the turning circles they are not along the street): out through the nearer side
      for (const c of traffic) {
        if (p.y >= 1.4) break;
        const fx = Math.sin(c.yaw), fz = Math.cos(c.yaw), dx = p.x - c.x, dz = p.z - c.z, al = dx * fx + dz * fz, ac = dx * fz - dz * fx;
        if (Math.abs(al) >= 2.4 + r || Math.abs(ac) >= 0.95 + r) continue;
        // out through the nearer face: through the side always, walking into a car's nose or tail moved you up to 1.3 m
        // sideways in one frame (glitch_city: a pop of 0.78 m crossing the street)
        // and against a nose or tail you slide off round its nearer corner, 3 cm a frame: held there, the car waited for
        // you and you for it, for good (GPU take after9: 85 s at a taxi's nose on the crossing)
        // and along its side towards its nearer end, the same: a car stopped for you at your elbow held you against its
        // side for good (glitch_city, cityfix7: 20 s at (0.2, 6.35), a waiting car in the lane beside)
        let na = al, nc = ac; if (2.4 + r - Math.abs(al) < 0.95 + r - Math.abs(ac)) { na = Math.sign(al || 1) * (2.4 + r); nc = ac + Math.sign(ac || 1) * 0.03; } else { nc = Math.sign(ac || 1) * (0.95 + r); na = al + Math.sign(al || 1) * 0.03; }
        p.x = c.x + na * fx + nc * fz; p.z = c.z + na * fz - nc * fx;
      }
      for (const q of people) { const dx = p.x - q.pos.x, dz = p.z - q.pos.z, dd = Math.hypot(dx, dz); if (dd < r + 0.3 && dd > 1e-6) { p.x = q.pos.x + dx / dd * (r + 0.3); p.z = q.pos.z + dz / dd * (r + 0.3); } }
    },
    bind(b) { you = b.root; /* no lineage tricks on the last normal day: the city only wants to know where you are */ },
    talk(id, seconds, listener) {
      const q = people.find((x) => x.id === id);
      if (!q) return;
      if (talking && talking.q !== q) talking.q.fig.setLookTarget(null);
      talking = { q, until: clock + seconds + 0.6, at: listener, rest: talking?.q === q ? talking.rest : q.yaw };
      q.fig.say(seconds);
    },
    update(dt, time, cam) {
      clock = time; tickCycles(time);
      for (let i = tweens.length - 1; i >= 0; i--) if (!tweens[i](dt)) tweens.splice(i, 1); // a locker door opening, a screen going dark
      shadowFrame++;
      if (talking) {
        // the one you spoke to turns to you (a little first, the head and eyes do the rest) and looks you in the eye
        const k = talking, q = k.q, on = time < k.until;
        const face = Math.atan2(k.at.x - q.pos.x, k.at.z - q.pos.z);
        const d = Math.atan2(Math.sin(face - k.rest), Math.cos(face - k.rest));
        const want = on ? k.rest + THREE.MathUtils.clamp(d, -1.4, 1.4) * 0.8 : k.rest;
        q.yaw += Math.atan2(Math.sin(want - q.yaw), Math.cos(want - q.yaw)) * (1 - Math.exp(-dt * 3));
        q.fig.root.rotation.y = q.yaw;
        if (on) q.fig.setLookTarget(eye.set(k.at.x, k.at.y + 1.62, k.at.z));
        else { q.fig.setLookTarget(null); if (Math.abs(q.yaw - k.rest) < 0.01) { q.yaw = k.rest; talking = null; } }
      }
      if (outroT >= 0) outro(dt, time, cam as THREE.PerspectiveCamera | undefined);
      // the old town is drawn only from inside it or close by (or from the air); deep inside it, the districts' streets,
      // cars and people are not
      let deep = false;
      if (cam) {
        const p = cam.position, north = Math.max(0, p.z - 82) * (Math.abs(p.x) < 14 ? 0.45 : 1); // down the north gate's road you see in from further
        const dOut = Math.hypot(Math.max(0, Math.abs(p.x) - 78), north);
        const on = outroT >= 0 || p.y > 40 || dOut < OLD_FAR * (oldTown.visible ? 1.15 : 1);
        if (on !== oldTown.visible) { oldTown.visible = on; shadowStale = true; }
        deep = outroT < 0 && p.y < 20 && Math.abs(p.x) < 48 && p.z < 52;
      }
      const oldOn = oldTown.visible;
      // the portals run wherever the camera is: from inside the flat they take most of the city off the camera's
      // layer, and only their own call puts it back. Called only while the old town showed, a jump from the flat to the
      // far districts (a teleport, the clips' travel) left everything but cars, signs and people hidden there
      if (cam) setView(cam);
      if (cam) { portals(cam); walkCrowd(dt, time, cam, oldOn ? bodiesLeft : 0); }
      if (oldOn) drive(dt, time);
      dist.update(dt, time, cam ?? null, you ? you.position : null, deep);
      if (day.update(dt, time, cam ?? null) && !probe?.ready) refreshEnv();
      // wet streets mirror the signs and the windows (Ultra's screen-space reflections, renderer.ts): damp after the evening's wash, soaked in rain
      scene.userData.ssr = tier === 2 ? Math.min(1, 0.25 + FACADE.wet.value * 0.9 + 0.15 * day.state.night) : 0;
      if (tier > 0 && cam && Renderer.current && !NOPROBE) {
        probe ??= cityProbe(Renderer.current.renderer, scene, { size: tier === 2 ? 128 : 64, every: tier === 2 ? 5 : 14, hide: () => scene.children.filter((o) => o.userData.isCharacter) });
        const e = probe.step(cam.position);
        if (e) { envTex.dispose(); scene.environment = e; }
      }
      Renderer.current?.setLook(day.state.exposure, day.state.bloom, day.state.threshold);
      // the cards take the light of the hour: the sky's fill and what is left of the sun
      cardLight.copy(hemi.color).multiplyScalar(hemi.intensity * 0.42).add(TMP_C.copy(sun.color).multiplyScalar(sun.intensity * 0.16)).addScalar(0.1 * day.state.night);
      dense.setLight(cardLight);
      if (!baker && Renderer.current && bakeBodies.length >= 4) baker = makeBaker();
      if (baker && !baker.done && baker.step()) dense.setAtlas(baker.texture, baker.cols, baker.rows, baker.variants, baker.views);
      poolM.opacity = 0.08 + 0.72 * day.state.night;
      if (cam) {
        skyMesh.position.copy(cam.position);
        const p = cam.position, k = 1 - Math.exp(-dt * 0.8);
        if (inOld(p.x, p.z)) TW.set(1.04, 1.0, 0.94); else if (p.x > 160) TW.set(0.96, 1.0, 1.05); else if (p.x < -200) TW.set(0.95, 1.02, 1.03); else if (p.z > 190) TW.set(0.98, 1.03, 0.96); else TW.set(1.0, 1.0, 1.0);
        TINT.lerp(TW, k);
        const f = Renderer.current?.final.uniforms.uTint.value as THREE.Vector3 | undefined; f?.copy(TINT);
      }
      // props: the scans within PROP_NEAR of a stretch, its one merged mesh further off, nothing past the haze
      if (cam && propTick++ % 6 === 0) for (const pc of propCells) {
        if (pc.old && !oldOn) continue;
        const d = !pc.old && deep ? 999 : pc.c.distanceTo(cam.position) - pc.r;
        // the scans themselves only on Ultra: on Web their light builds (an eighth of the triangles) are near enough
        const want = tier === 2 && pc.near.length && d < PROP_NEAR * (pc.lod === 0 ? 1.15 : 1) ? 0 : 1;
        if (want !== pc.lod) { pc.lod = want; for (const im of pc.near) im.visible = want === 0; }
        // in the old town's narrow streets a stretch of props further than a block or so is behind the walls anyway
        // the districts' bins, hydrants and service boxes are knee-high: past 90 m they are a pixel or two (a stretch of
        // them was tens of thousands of triangles drawn from across the city)
        if (pc.far) pc.far.visible = want === 1 && d < (!pc.old ? (tier === 0 ? 60 : 90) : tier === 0 ? 110 : tier === 1 ? 80 : 230);
        if (pc.farSmall) pc.farSmall.visible = d < SMALL_FAR;
        // props cast shadows on Ultra; on Web the scans' shadow pass was most of a frame's triangles in the bazaar (the
        // shadow is redrawn every other frame, so every other frame cost half as much again)
        const sh = d < 34 && tier === 2;
        if (want === 0) for (const im of pc.near) im.castShadow = sh;
        for (const im of pc.always) { im.castShadow = sh; im.visible = d < (!pc.old ? (tier === 0 ? 60 : 90) : tier === 0 ? 110 : 230); }
      }
      // townsfolk further off than CROWD_FAR are not drawn as bodies: a card of their height stands where they are, so
      // the street stays as full as it was and nobody blinks out. A body is a dozen draw calls and tens of thousands of
      // triangles (both passes); a hundred of them were most of a laptop GPU's frame.
      if (cam) {
        stand.length = 0;
        // a hard cap on real bodies (BODY_CAP): the friends and whoever is nearest are bodies, everyone else a card
        const cp = cam.position; let used = 0, nc = 0;
        lens.on = !!you && outroT < 0; lens.cx = cp.x; lens.cz = cp.z; if (you) { lens.px = you.position.x; lens.pz = you.position.z; }
        // how many bodies are within a few steps of you (the follow camera rises over a thick crowd: crowdNear)
        if (you) {
          let n = 0, line = false; const ux = you.position.x, uz = you.position.z, R2 = 3.2 * 3.2;
          // (whoever walks between the camera and you is cleared: LENS_LINE; `line` is only logged)
          const at = (f: Character) => { if (f.root.visible) { const dx = f.root.position.x - ux, dz = f.root.position.z - uz; if (dx * dx + dz * dz < R2) n++; if (!LENS_OLD && !line && inLens(f.root.position.x, f.root.position.z)) line = true; } };
          if (oldOn) { for (const q of people) at(q.fig); for (const b of crowdPool) if (b.card >= 0) at(b.fig); }
          for (const b of dpool) if (b.ped >= 0) at(b.fig);
          // (a body on the line used to lift the camera too: on the GPU in the bazaar that kept the view high and in the
          // stalls' awnings most of the time; now they simply pass in front of you for a moment, as in most games)
          crowdK = Math.min(1, Math.max(0, (n - 1) / 3));
          lineLog = line;
        }
        if (oldOn) for (let i = 0; i < people.length; i++) {
          const q = people[i];
          if (boarding.has(q)) { if (q.fig.root.visible) used++; continue; } // (boarding.ts shows them and lets them go)
          if (talking?.q === q) { if (!q.fig.root.visible) q.fig.root.visible = true; used++; continue; }
          if (q.walk?.shop?.stage === 'inside') { if (q.fig.root.visible) q.fig.root.visible = false; continue; }
          const d = Math.hypot(q.pos.x - cp.x, q.pos.z - cp.z);
          const lensHit = ((LENS_OLD || (LENS_LINE && crowd.has(q.fig))) && d < 9 && inLens(q.pos.x, q.pos.z)) || (LENS_LINE && d < 1.2); // the story's people too, right at the lens (their hair filled the bottom of a phone's view)
          if (!q.fig.setLensFade(lensHit ? 0 : 1) && lensHit) { if (q.fig.root.visible) q.fig.root.visible = false; continue; }
          // the six of the story and Mir have no card of their own look: they stay themselves (a body) out to 48 m
          // (a body until the far cards thin out, on every preset: they have no card of their own look, and blinking
          // out at 48 m, at 34 m on phones, was someone vanishing down the street)
          // (p30: on phones they once counted against the phone's total, nearest first, and the detector saw them blink out
          // and back 46 to 82 m off as the near bodies came and went: 9 vanishFar, 9 appearFar in a 7-minute walk. Not again)
          if (d >= CROWD_FAR && !crowd.has(q.fig)) { const v = d < CARD_FAR * 0.85; /* until the cards thin out (popping in at 60 m was someone appearing down the street) */ if (q.fig.root.visible !== v) q.fig.root.visible = v; continue; } // (far off they do not count against the cap)
          if (d >= CROWD_FAR) { if (q.fig.root.visible) q.fig.root.visible = false; stand.push({ x: q.pos.x, y: q.pos.y, z: q.pos.z, h: 1.72, k: i, v: lookOf.get(q.fig), yaw: q.yaw, walk: !!q.walk }); continue; }
          // the six of the story (and Mir) are never a card within speaking distance, whatever the cap
          const dy = you ? Math.hypot(q.pos.x - you.position.x, q.pos.z - you.position.z) : 99;
          // the six of the story and Mir have no card of their own look, so they are never a card: a body out to the card range
          // (counted against the cap only in view or within 8 m: out of the view they are not drawn, and on phones the
          // six behind the camera used most of the 11 bodies, so the painted crowd and the townsfolk you walked up to got
          // none and stayed flat cards up to you)
          if (!crowd.has(q.fig)) { if (!q.fig.root.visible) q.fig.root.visible = true; if (!FOLK_VIEW || d < 8 || inView(q.pos.x, q.pos.y, q.pos.z)) used++; continue; }
          // in view and near: whoever is a body stays one and a card stays a card (SWAP_FAR)
          if (!swapOK(q.pos.x, q.pos.y, q.pos.z)) {
            if (q.fig.root.visible) used++;
            else stand.push({ x: q.pos.x, y: q.pos.y, z: q.pos.z, h: 1.72, k: i, v: lookOf.get(q.fig), yaw: q.yaw, walk: !!q.walk });
            continue;
          }
          // whoever is drawn now holds on a little, the six of the story come first, and then anyone at your elbow (a
          // card reads as cardboard at arm's length), all within the cap
          // (phones too, once they are a body: a body you bump into is not turned into a card at your elbow)
          // and whoever is in the view comes before whoever is out of it beyond 8 m (as the painted crowd): a townsperson
          // in view at 27 m was left a card while the bodies went to people behind the camera, and stayed a card as you
          // walked up to them (the queue, the groups, the aunty)
          // out of the view beyond 12 m a townsperson takes no body at all (p29: at the gate on phones the townsfolk held
          // all 11 bodies with only the two kids in view, and the painted crowd walking into the view got none: flat
          // cards up to you). A card out of the view is not seen to change; nearer they keep theirs for a turn
          // (out of the WIDE view, 6 m of margin: tested against the view itself at 14 m, the bazaar's about-turn brought
          // them into it as cards within 27 m, where nobody changes, and they stayed cards up to you, p29c; beyond 28 m
          // only, the phone gate's start still had the townsfolk behind you holding the bodies, p29d)
          // (Web too again, p30: it halved Web's flat cards close by in p29f; phones-only from 839de72 because perf_gate's
          // Web gate went to 1.40 M triangles, which was the near build of bodies never drawn before, not this rule, p30)
          if (OUT_CARD && d > 12 && !inViewWide(q.pos.x, q.pos.z)) {
            if (q.fig.root.visible) q.fig.root.visible = false;
            stand.push({ x: q.pos.x, y: q.pos.y, z: q.pos.z, h: 1.72, k: i, v: lookOf.get(q.fig), yaw: q.yaw, walk: !!q.walk });
            continue;
          }
          const key = d - (q.fig.root.visible ? 1.5 : 0) - (crowd.has(q.fig) ? 0 : 5) - ((tier > 0 || (CONTACT > 0 && q.fig.root.visible)) && dy < 4 ? 30 : 0) + (FOLK_VIEW && d > 8 && !inView(q.pos.x, q.pos.y, q.pos.z) ? 12 : 0);
          let j = nc++; while (j > 0 && candK[j - 1] > key) { candK[j] = candK[j - 1]; candI[j] = candI[j - 1]; j--; }
          candK[j] = key; candI[j] = i;
        }
        else for (const q of people) if (q.fig.root.visible && !boarding.has(q)) q.fig.root.visible = false;
        // the painted crowd right beside you comes before a townsperson thirty metres off: up to half the bodies are
        // kept for it while it is within reach
        // and the walkers pinned at your elbow (walkCrowd, drawPeds) keep their bodies before anyone further off gets one
        let cap = outroT >= 0 ? 99 : BODY_CAP - Math.max(Math.min(Math.floor(BODY_CAP / 2), cardsNear), crowdPinned + pedPinned);
        // phones: never more than BODY_CAP + 2 in all, the painted crowd's bodies held this frame included (p29: with the
        // townsfolk out of view as cards the crowd took the bodies they left, and perf_gate's phone gate drew 16)
        if (tier === 0 && outroT < 0) cap = Math.min(cap, BODY_CAP + 2 - crowdPool.reduce((n, b) => n + (b.card >= 0 ? 1 : 0), 0));
        for (let j = 0; j < nc; j++) {
          // whoever is at your elbow is a body even when the cap is spent (two over it at most)
          const q = people[candI[j]], show = used < cap || (j < 2 && candK[j] < -20 && tier > 0);
          if (show) used++; else stand.push({ x: q.pos.x, y: q.pos.y, z: q.pos.z, h: 1.72, k: candI[j], v: lookOf.get(q.fig), yaw: q.yaw, walk: !!q.walk });
          if (show !== q.fig.root.visible) q.fig.root.visible = show;
        }
        bodiesLeft = Math.max(0, (outroT >= 0 ? 99 : BODY_CAP) - used); usedLog = used;
        if (!deep) drawPeds(dt, time, cam, Math.max(0, bodiesLeft - crowdPool.reduce((n, b) => n + (b.card >= 0 ? 1 : 0), 0))); else for (const b of dpool) if (b.ped >= 0) { b.ped = -1; b.fig.root.visible = false; }
        dense.standIns(stand, cam);
        // a soft contact shadow under every body that casts none of its own (the crowd: CHAR_BUDGET.crowdShadowFar)
        let nb = 0;
        const blob = (x: number, z: number) => { if (nb < BLOBS) blobs.setMatrixAt(nb++, BM.makeTranslation(x, H(x, z) + 0.02, z)); };
        if (oldOn) for (const q of people) if (q.fig.root.visible && (tier === 0 || crowd.has(q.fig))) blob(q.pos.x, q.pos.z);
        if (tier === 0 && you) blob(you.position.x, you.position.z);
        for (const b of crowdPool) if (b.card >= 0 && b.fig.root.visible) blob(b.fig.root.position.x, b.fig.root.position.z);
        for (const b of dpool) if (b.ped >= 0 && b.fig.root.visible) blob(b.fig.root.position.x, b.fig.root.position.z);
        blobs.count = nb; blobs.instanceMatrix.needsUpdate = true;
      }
      // the sun's shadow covers the ground round the camera, not the whole street: snapped to its texels, so it never
      // swims, and moved only on frames that redraw it
      if (cam) {
        const sc = sun.shadow.camera, texel = (sc.right - sc.left) / sun.shadow.mapSize.x;
        cam.getWorldDirection(SHV); SHC.copy(cam.position).addScaledVector(SHV.setY(0).normalize(), SHADOW_R * (tier === 0 ? 0.3 : 0.55));
        SHC.x = Math.round(SHC.x / texel) * texel; SHC.z = Math.round(SHC.z / texel) * texel; SHC.y = 0;
        // Ultra and Web: every other frame (Ultra's preset says so too; every frame was the whole shadow pass again, a
        // fifth of Ultra's render time in the bazaar). Phones: the shadow is static (nothing that moves casts one there:
        // bodies and cars get contact shadows), redrawn when the camera has gone 9 m, and now and then for the sun
        const due = (tier > 0 ? shadowFrame % 2 === 0 : shadowStale || SHC.distanceTo(sun.target.position) > 9 || shadowFrame % 300 === 0 || (shadowFrame < 900 && shadowFrame % 45 === 0));
        if (due) {
          sun.target.position.copy(SHC); sun.position.copy(SHC).addScaledVector((sun.userData.dir as THREE.Vector3 | undefined) ?? SUN_OFF.clone().normalize(), 90);
          sun.shadow.needsUpdate = true;
          shadowStale = false;
        }
      }
      wob.length = 0;
      if (oldOn) for (const q of people) {
        if (boarding.has(q)) continue;
        const w = q.walk;
        if (w && (w.shop || (shopDoors.length && time > (w.nextShop ?? (w.nextShop = time + 8 + (q.phase * 7.3) % 20))))) {
          // a walker going shopping: across the pavement to the nearest open door on their side, inside for a while,
          // then back out to where they were walking
          if (!w.shop) {
            const home = w.home ?? (w.home = q.pos.x), sd = Math.sign(home);
            const door = shopDoors.find((d) => d.side === sd && (d.z - q.pos.z) * w.dir > 0.5 && (d.z - q.pos.z) * w.dir < 2.5);
            if (door) w.shop = { x: door.x, z: door.z, t: 0, stage: 'in' };
            else w.nextShop = time + 1.5; // none just ahead: look again in a moment
          }
          const sh = w.shop;
          if (!sh) { q.pos.z += w.dir * w.speed * dt; if (q.pos.z > w.z1) w.dir = -1; else if (q.pos.z < w.z0) w.dir = 1; }
          else if (sh.stage === 'inside') { sh.t -= dt; if (sh.t <= 0 && unseen(q.pos.x, q.pos.y, q.pos.z)) { sh.stage = 'out'; q.fig.root.visible = true; } } // out of the door only when nobody sees them appear in it
          else {
            const tx = sh.stage === 'in' ? sh.x : w.home!, tz = sh.stage === 'in' ? sh.z : q.pos.z;
            const dx = tx - q.pos.x, dz = tz - q.pos.z, dd = Math.hypot(dx, dz), stp = Math.min(dd, w.speed * 0.8 * dt);
            if (dd > 0.02) { q.pos.x += (dx / dd) * stp; q.pos.z += (dz / dd) * stp; const want = Math.atan2(dx, dz); q.yaw += Math.atan2(Math.sin(want - q.yaw), Math.cos(want - q.yaw)) * (1 - Math.exp(-dt * 6)); }
            if (dd < 0.08) {
              // in through the door only out of the view (or far off): in view they look in and walk back (a body
              // blinking out in a doorway read as someone vanishing)
              if (sh.stage === 'in' && unseen(q.pos.x, q.pos.y, q.pos.z)) { sh.stage = 'inside'; sh.t = 6 + (q.phase * 3.7) % 10; q.fig.root.visible = false; }
              else if (sh.stage === 'in') sh.stage = 'out';
              else { w.shop = undefined; w.nextShop = time + 25 + (q.phase * 5.1) % 30; }
            }
          }
          q.pos.y = hx(q.pos.x); q.fig.root.rotation.y = q.yaw; q.phase += dt * w.speed * 2.2;
          if (sh?.stage !== 'inside') q.fig.animate(sh ? 'walk' : 'walk', q.phase, Math.min(1.1, (sh ? 0.8 : 1) * w.speed / 3), time, dt);
        } else if (w) {
          let lat = 0, fwd = 0;
          // at the end of their stretch they stop and turn round before walking back (an instant about-turn was a body
          // walking backwards for a moment)
          // (a step that would take them within half a metre of anyone, nearer than they are now, is not taken: they
          // wait a moment. Easing aside alone, they walked through the threes standing on the pavement)
          if (w.pause && w.pause > 0) w.pause -= dt; else { const nz = q.pos.z + w.dir * w.speed * dt; if (!stepBlocked(q, q.pos.x, nz)) { q.pos.z = nz; fwd = w.dir * w.speed; } else w.pause = 0.15; }
          if ((q.pos.z > w.z1 && w.dir > 0) || (q.pos.z < w.z0 && w.dir < 0)) { w.dir = -w.dir; w.pause = 0.8; }
          // someone in the way: step aside (towards the wall or the kerb, away from you), and back once past
          if (you) {
            const dz = (you.position.z - q.pos.z) * w.dir, dx = you.position.x - q.pos.x;
            const side = w.home ?? (w.home = q.pos.x);
            let want = dz > -1.0 && dz < 5.0 && Math.abs(dx) < BERTH ? side - Math.sign(dx || 1) * BERTH : side; // a wider berth (as the crowd's bodies)
            // and round a low camera behind you
            if (want === side && lastCam && lastCam.y < 2.4) { const cz = (lastCam.z - q.pos.z) * w.dir, cx = lastCam.x - q.pos.x; if (cz > -0.8 && cz < 4.0 && Math.abs(cx) < BERTH) want = side - Math.sign(cx || 1) * BERTH; }
            // and round whoever else is on the pavement ahead (walkers, the people standing, the painted crowd): the
            // nearest clear line (citydense.ts laneX), and they wait when there is none and someone is right ahead (they
            // used to walk through each other, and through a group standing there)
            {
              const sg0 = Math.sign(side) || 1;
              if (wob.length === 0) { for (const o of people) wob.push(o.pos.x, o.pos.z); for (const o of dense.cards) wob.push(o.x, o.z); }
              wmir.length = wob.length; for (let k = 0; k < wob.length; k += 2) { wmir[k] = wob[k] * sg0; wmir[k + 1] = wob[k + 1] * w.dir; }
              const L = laneX(q.pos.x * sg0, q.pos.z * w.dir, 1, 4.75, FRONT - 0.6, wmir, 0.8, want * sg0, people.indexOf(q));
              want = L.tx * sg0; if (L.blocked) w.pause = Math.max(w.pause ?? 0, 0.15);
            }
            // on the pavement, never into the road (|x| < 4.35 is the kerb) or the shopfronts
            const sg = Math.sign(side) || 1; want = sg * THREE.MathUtils.clamp(want * sg, 4.7, FRONT - 0.6);
            // (0.5 m/s while they wait for someone ahead: stood still, a faster step aside read as a slide)
            const latV = (w.pause ?? 0) > 0 || !fwd ? 0.35 : 0.9; // (0.35 stood: under the detector's 0.6 m/s slide, p29)
            lat = THREE.MathUtils.clamp((want - q.pos.x) * (1 - Math.exp(-dt * 3)), -latV * dt, latV * dt); // walked, not slid
            if (stepBlocked(q, q.pos.x + lat, q.pos.z)) lat = 0;
            q.pos.x += lat;
          }
          // facing the way they walk, the step aside included
          // (from how they moved this frame: stood, the forward speed in it turned them half to the side they stepped)
          const want = fwd ? Math.atan2(lat / Math.max(dt, 1e-3), fwd) : w.dir > 0 ? 0 : Math.PI; q.yaw += Math.atan2(Math.sin(want - q.yaw), Math.cos(want - q.yaw)) * (1 - Math.exp(-dt * 12));
          q.pos.y = hx(q.pos.x); q.fig.root.rotation.y = q.yaw; q.phase += dt * w.speed * 2.2;
          q.fig.animate('walk', q.phase, (w.pause ?? 0) > 0 ? 0 : Math.min(1.1, w.speed / 3), time, dt);
        } else {
          q.phase += dt;
          // you walk up: they look at you, and the first time you come close they wave (once: a greeting, not a loop)
          if (you && talking?.q !== q) {
            const d = Math.hypot(you.position.x - q.pos.x, you.position.z - q.pos.z);
            if (d < 4) { q.fig.setLookTarget(eye.set(you.position.x, you.position.y + 1.6, you.position.z)); if (!q.met) { q.met = true; q.greet = time + 1.6; } }
            else if (d > 5 && q.met !== undefined) {
              // the threes on the pavement go back to each other at their next turn to talk (chats, below)
              if (!q.id.startsWith('group')) q.fig.setLookTarget(null);
              if (d > 9) q.met = false;
            }
          }
          const pose = q.greet && time < q.greet && !FRIENDS.some((f) => f.id === q.id) ? 'wave' : q.pose;
          q.fig.animate(pose, q.phase, 0, time, dt);
        }
      }
      // the threes on the pavement take turns: one talks a few seconds, the other two look at them
      if (oldOn) for (const c of chats) {
        if (time < c.next) continue;
        c.who = (c.who + 1 + Math.floor(Math.random() * 2)) % 3;
        const dur = 1.6 + Math.random() * 2.6, talker = c.members[c.who];
        c.next = time + dur + 0.3 + Math.random() * 0.8;
        // nobody's mouth goes near you unless they are talking to you (the owner: "random people are talking")
        if (!you || Math.hypot(talker.pos.x - you.position.x, talker.pos.z - you.position.z) > 9) talker.fig.say(dur);
        talker.fig.setLookTarget(eye.copy(c.members[(c.who + 1) % 3].pos).setY(c.members[(c.who + 1) % 3].pos.y + 1.6).clone());
        for (const m of c.members) if (m !== talker) m.fig.setLookTarget(talker.pos.clone().setY(talker.pos.y + 1.6));
      }
      if (oldOn) { ringLight.rotation.z += dt; future.update(dt, time); }
      mega.update(dt, time);
      if (oldOn) { obs.length = 0; for (const q of people) if (q.walk?.shop?.stage !== 'inside') obs.push(q.pos.x, q.pos.z); if (you) obs.push(you.position.x, you.position.z); dense.setObstacles(obs); }
      dense.update(dt, time, cam ?? null, oldOn);
    },
    dispose() { CHAR_BUDGET.shadowFar = SHADOW_FAR0; CHAR_BUDGET.crowdLodFar = CROWD_LOD0; CHAR_BUDGET.lodSwapFar = 0; Renderer.current?.setLook(); (Renderer.current?.final.uniforms.uTint.value as THREE.Vector3 | undefined)?.set(1, 1, 1); envTex.dispose(); baker?.dispose(); probe?.dispose(); scene.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); }); },
  };
}
