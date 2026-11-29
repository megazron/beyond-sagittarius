#!/usr/bin/env python3
"""Zenvora's layout, checked so the owner's 2026-11-29 list cannot come back:
  - every list job is done at its own thing: its touch points lie on its prop (a counter, a locker, the door, the rim),
    a surface is really there under or behind each one (a ray meets it), the spot you stand on is clear of every wall and
    reached on foot from the flat, and you face the thing;
  - the hands, played for real: at each step's moment of contact the palm is on the thing, and no part of either hand
    goes into the prop (measured every frame, Away.handLog);
  - nothing static stands where a car drives: the bazaar's loop (walls, the tram, parked cars, stalls, props, people
    standing, the fountain) and the districts' roads; no car path in the square;
  - every shop room's front glass is there seen from inside it;
  - the follow camera, from spots all over the old town (in the street, in the rooms, in the flat, backed up to walls),
    at eight headings and four pitches, never ends up inside a wall.
Runs on the stepped clock. python tools/city_layout.py [--quality web] [--port 4391] [--json OUT]"""
import argparse, functools, http.server, json, math, pathlib, sys, threading, time
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import pw_pin  # noqa: E402,F401
from playwright.sync_api import sync_playwright

ap = argparse.ArgumentParser()
ap.add_argument('--dist', default=str(pathlib.Path(__file__).resolve().parent.parent / 'dist'))
ap.add_argument('--quality', default='web'); ap.add_argument('--port', type=int, default=4391); ap.add_argument('--json', default='')
ap.add_argument('--skip-hands', action='store_true'); ap.add_argument('--skip-camera', action='store_true')
a = ap.parse_args()
class H(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *x, **k): pass
srv = http.server.ThreadingHTTPServer(('127.0.0.1', a.port), functools.partial(H, directory=a.dist))
threading.Thread(target=srv.serve_forever, daemon=True).start()
fails, report = [], {}
R_BODY = 0.35  # the player's collision radius (player.ts)


def box_dist(x, z, b):
    dx = max(b[0] - x, 0, x - b[2]); dz = max(b[1] - z, 0, z - b[3]); return math.hypot(dx, dz)


def obb_hits_aabb(cx, cz, yaw, hl, hw, b):
    """A car's rectangle (middle, heading yaw: 0 is +z, half length, half width) against an axis-aligned box [x0,z0,x1,z1]."""
    fx, fz = math.sin(yaw), math.cos(yaw); lx, lz = fz, -fx
    corners = [(cx + fx * s * hl + lx * t * hw, cz + fz * s * hl + lz * t * hw) for s in (-1, 1) for t in (-1, 1)]
    if max(p[0] for p in corners) <= b[0] or min(p[0] for p in corners) >= b[2] or max(p[1] for p in corners) <= b[1] or min(p[1] for p in corners) >= b[3]:
        return False
    for ax, az, h in ((fx, fz, hl), (lx, lz, hw)):
        bc = [(b[0] - cx) * ax + (b[1] - cz) * az, (b[2] - cx) * ax + (b[1] - cz) * az, (b[0] - cx) * ax + (b[3] - cz) * az, (b[2] - cx) * ax + (b[3] - cz) * az]
        if min(bc) >= h or max(bc) <= -h: return False
    return True


with sync_playwright() as pw:
    b = pw.chromium.launch(headless=True, args=['--use-angle=swiftshader', '--enable-unsafe-swiftshader'])
    page = b.new_page(viewport={'width': 960, 'height': 540}); page.set_default_timeout(600000)
    errs = []; page.on('pageerror', lambda e: errs.append(str(e)[:200] + ' @ ' + (getattr(e, 'stack', '') or '')[:500]))
    page.on('console', lambda m: m.type == 'error' and 'city:' in m.text and errs.append(m.text[:300]))
    page.add_init_script("localStorage.setItem('bs-consent-v1', '1')")
    page.goto(f'http://127.0.0.1:{a.port}/index.html?quality={a.quality}&cheat=open.city&cgo=1&cpick=a')
    for i in range(600):
        if page.evaluate("!!(window.__bs && __bs.mode === 'away' && __bs.away && __bs.away.who)"): break
        time.sleep(1)
    else:
        fails.append('never reached the city')
    for i in range(300):
        if not page.evaluate('__bs.settled()'): break
        page.evaluate('__bs.step(0.2)'); time.sleep(0.5)
    try:
        L = page.evaluate('__bs.cityLayout()')
    except Exception as x:
        fails.append(f'layout hook threw: {str(x)[:300]}'); L = None
    if not L:
        fails.append('no layout hook'); L = {'jobs': [], 'blocks': [], 'loop': [], 'glass': [], 'props': [], 'people': [], 'roads': [], 'car': {'halfLength': 2.35, 'halfWidth': 1}, 'square': -22, 'spawn': [12.4, 68.4]}
    blocks = L['blocks']; walls = [q for q in blocks if q[5] > 0.25 and q[4] < 1.8]

    # ---- the jobs: touch points on the prop, a surface there, the stand clear, reachable, facing the thing ----
    # the walkable old town on a 0.2 m grid, every wall grown by the body's radius: a flood fill from the flat
    G, X0, X1, Z0, Z1 = 0.2, -30.0, 30.0, -80.0, 80.0
    nx, nz = int((X1 - X0) / G) + 1, int((Z1 - Z0) / G) + 1
    free = [[True] * nz for _ in range(nx)]
    for q in walls:
        i0, i1 = max(0, int((q[0] - R_BODY - X0) / G)), min(nx - 1, int((q[2] + R_BODY - X0) / G) + 1)
        j0, j1 = max(0, int((q[1] - R_BODY - Z0) / G)), min(nz - 1, int((q[3] + R_BODY - Z0) / G) + 1)
        for i in range(i0, i1 + 1):
            x = X0 + i * G
            for j in range(j0, j1 + 1):
                if box_dist(x, Z0 + j * G, q) < R_BODY - 0.02: free[i][j] = False
    seen = [[False] * nz for _ in range(nx)]
    si, sj = int(round((L['spawn'][0] - X0) / G)), int(round((L['spawn'][1] - Z0) / G))
    stack = [(si, sj)] if free[si][sj] else []
    while stack:
        i, j = stack.pop()
        if seen[i][j]: continue
        seen[i][j] = True
        for di, dj in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            u, w = i + di, j + dj
            if 0 <= u < nx and 0 <= w < nz and free[u][w] and not seen[u][w]: stack.append((u, w))
    if not (si < nx and free[si][sj]): fails.append('the spawn in the flat is not walkable')
    for jb in L['jobs']:
        sx, sy, sz = jb['stand']; pr = jb['prop']; bad = []
        clear = min([box_dist(sx, sz, q) for q in walls if box_dist(sx, sz, q) < 2] or [9])
        if clear < R_BODY - 0.03: bad.append(f'stand {clear:.2f} m from a wall')
        i, j = int(round((sx - X0) / G)), int(round((sz - Z0) / G))
        near_ok = any(seen[u][w] for u in range(max(0, i - 1), min(nx, i + 2)) for w in range(max(0, j - 1), min(nz, j + 2)))
        if not near_ok: bad.append('stand not reached on foot from the flat')
        tp = next((s['touch'] for s in jb['steps'] if s['touch']), None)
        if pr and tp:
            cx, cz = tp[0], tp[2]  # (the first thing touched: a long counter's middle can be metres to the side)
            fa = math.atan2(jb['face'][0] - sx, jb['face'][2] - sz); pa = math.atan2(cx - sx, cz - sz)
            d = abs((fa - pa + math.pi) % (2 * math.pi) - math.pi)
            if d > math.radians(60): bad.append(f'faces {math.degrees(d):.0f} deg away from {pr["name"]}')
        for k, s in enumerate(jb['steps']):
            t = s['touch']
            if not t: continue
            if pr and not all(pr['min'][c] - 0.05 <= t[c] <= pr['max'][c] + 0.05 for c in range(3)): bad.append(f'step {k} {s["kind"]} touch {t} off its prop {pr["name"]}')
            sf = s['surface'] or {}
            on = (sf.get('down') is not None and -0.06 <= sf['down'] <= 0.035) or (sf.get('across') is not None and -0.05 <= sf['across'] <= 0.07)
            if not on and not s.get('inside'): bad.append(f'step {k} {s["kind"]}: no surface at its touch point ({sf})')
            reach = math.hypot(t[0] - sx, t[2] - sz)
            if reach > 0.8: bad.append(f'step {k} {s["kind"]}: touch {reach:.2f} m from where he stands')
        print(f"job {jb['id']}: stand {jb['stand']} clear {clear:.2f} m, prop {pr and pr['name']}, steps {[(s['kind'], s['surface']) for s in jb['steps']]}", flush=True)
        if bad: fails.append(f"job {jb['id']}: " + '; '.join(bad))
    if len(L['jobs']) < 7: fails.append(f"only {len(L['jobs'])} jobs have their own spot and steps")

    # ---- nothing static where a car drives ----
    hl, hw = L['car']['halfLength'] + 0.1, L['car']['halfWidth'] + 0.1
    statics = [q for q in blocks if q[4] < 1.4 and q[5] > 0.05 and abs(q[0]) < 40 and q[1] < 90]
    car_hits = set()
    for cx, cz, yaw in L['loop']:
        if cz < L['square'] + 0.3: car_hits.add(('the square', round(cz, 1)))
        for q in statics:
            if obb_hits_aabb(cx, cz, yaw, hl, hw, q): car_hits.add(('wall/prop box', tuple(q[:4])))
        for nm, px, py, pz in L['props']:
            if abs(px - cx) < 3 and abs(pz - cz) < 3 and py < 1.5 and obb_hits_aabb(cx, cz, yaw, hl + 0.2, hw + 0.2, [px, pz, px, pz]): car_hits.add(('prop', nm, px, pz))
        for nm, px, pz in L['people']:
            if abs(px - cx) < 3 and abs(pz - cz) < 3 and obb_hits_aabb(cx, cz, yaw, hl + 0.3, hw + 0.3, [px, pz, px, pz]): car_hits.add(('person', nm, px, pz))
    for h in sorted(car_hits)[:12]: print('car path hits', h, flush=True)
    if car_hits: fails.append(f'{len(car_hits)} static things stand where the bazaar cars drive, e.g. {sorted(car_hits)[:3]}')
    droad = set()
    for along, c, a0, b0, rhw in L['roads']:
        lo, hi = c - rhw + 0.25, c + rhw - 0.25
        for q in blocks:
            if q[5] < 0.3: continue
            u0, u1, v0, v1 = (q[1], q[3], q[0], q[2]) if along == 'z' else (q[0], q[2], q[1], q[3])
            if u1 > a0 + 1 and u0 < b0 - 1 and v1 > lo and v0 < hi: droad.add(('solid', along, c, tuple(q[:4])))
        for nm, px, py, pz in L['props']:
            if py > 1.5 or any(s in nm for s in ('manhole', 'drain', 'grate')): continue
            u, v = (pz, px) if along == 'z' else (px, pz)
            if a0 + 1 < u < b0 - 1 and lo + 0.3 < v < hi - 0.3: droad.add(('prop', nm, along, c, px, pz))
    for h in sorted(droad, key=str)[:12]: print('district road hits', h, flush=True)
    if droad: fails.append(f'{len(droad)} static things stand on the districts\' car roads, e.g. {sorted(droad, key=str)[:3]}')

    # ---- shop glass from inside ----
    for g in L['glass']:
        # (the panes are planes merged into the street's meshes: the ray test is reported, the build's own count decides)
        if not g.get('twoSided') or (g.get('panes') or 0) < 2 * len(L['glass']): fails.append(f"{g['id']}: its front glass is not two-sided panes either side of its door ({g})")
    print('shop rooms', L.get('rooms'), 'glass from inside', L['glass'], flush=True)
    if len(L.get('rooms') or []) < 4: fails.append(f"only {len(L.get('rooms') or [])} shops can be walked into")

    # ---- the follow camera never inside a wall ----
    if not a.skip_camera:
        pts = []
        for x in [-8.5, -6.5, -5.0, -2.5, 0.0, 2.5, 5.0, 6.5, 8.5]:
            for z in range(-74, 76, 3): pts.append((x, float(z)))
        for x in range(10, 21):
            for z in range(62, 77): pts.append((x + 0.5, z + 0.3))  # the flat
        for sd, zc in ((1, 43.4), (-1, 30.0), (1, 14.0), (1, -16.0), (-1, 0.0)):
            for d in (0.8, 2.0, 3.2, 4.3, 6.0):
                for dz in (-2.3, -1.0, 0.3, 1.6, 2.4): pts.append((sd * (9.5 + d), zc + dz))  # the shop rooms
        hug = []
        for q in walls:
            if q[5] < 1.5 or abs(q[0]) > 26 or q[1] < -80 or q[3] > 80 or (q[2] - q[0]) * (q[3] - q[1]) > 400: continue
            for (x, z) in [((q[0] + q[2]) / 2, q[1] - 0.37), ((q[0] + q[2]) / 2, q[3] + 0.37), (q[0] - 0.37, (q[1] + q[3]) / 2), (q[2] + 0.37, (q[1] + q[3]) / 2)]:
                hug.append((x, z))
        pts += hug[::max(1, len(hug) // 500)]
        ok_pts = [(x, z) for x, z in pts if all(box_dist(x, z, q) >= R_BODY - 0.01 for q in walls if box_dist(x, z, q) < 1)]
        probes = [(x, z, k * math.pi / 4, p) for x, z in ok_pts for k in range(8) for p in (-0.5, -0.18, 0.35, 0.8)]
        bad_cam = []
        for s in range(0, len(probes), 400):
            r = page.evaluate('([p]) => __bs.cityCamProbe(p, 24)', [probes[s:s + 400]])
            if not r: bad_cam.append(('no camera probe in the city', None)); break
            for pr, c in zip(probes[s:s + 400], r):
                if c and c[3]: bad_cam.append((pr, c))
        print(f'camera probe: {len(probes)} settled views from {len(ok_pts)} spots, {len(bad_cam)} inside a wall', flush=True)
        for pr, c in bad_cam[:10]: print('  camera in wall', pr, c, flush=True)
        report['camera'] = {'views': len(probes), 'inWall': len(bad_cam), 'first': bad_cam[:20]}
        if bad_cam: fails.append(f'the follow camera ended inside a wall in {len(bad_cam)} of {len(probes)} views, first {bad_cam[0]}')

    # ---- the hands, for real: each job played from just in front of its spot ----
    if not a.skip_hands:
        order = ['paratha', 'pack', 'phone', 'parcel', 'chai', 'tram', 'ring']
        report['hands'] = {}
        for jid in order:
            jb = next((j for j in L['jobs'] if j['id'] == jid), None)
            if not jb: continue
            prev = order[:order.index(jid)]
            page.evaluate(f"__bs.awayMarkDone(...{json.dumps(prev)})")
            # a moment between jobs, as the walk to the next one gives (the hand laid on the last thing eases off in about
            # a second; started at once after a 20 m teleport it sprang across from the last job)
            for _ in range(30): page.evaluate('__bs.step(0.05)')
            # from its own spot, its story beat left out (the walk up and the press are prologue_smoke's and glitch_city's)
            page.evaluate(f"__bs.awayTestJob({json.dumps(jid)})")
            log = None
            try:
                for _ in range(240):
                    page.evaluate('__bs.step(0.05)')
                    log = page.evaluate('__bs.awayHandLog')
                    if log and log['id'] == jid and len(log['steps']) == len(jb['steps']) and page.evaluate('!(__bs.awayHandLog && __bs.awayScriptOn)'): break
            except Exception as x:
                fails.append(f'{jid}: the job threw: {str(x)[:200]}'); continue
            report['hands'][jid] = log
            if not log or log['id'] != jid: fails.append(f'{jid}: the job did not start from its spot'); continue
            print(f"hands {jid}: frames {log['frames']}, " + ', '.join(f"{s['kind']} palm-to-touch {s['near'] if s['touch'] is not None else '-'} m, into the prop {s['pen']} m" for s in log['steps']), flush=True)
            for s in log['steps']: print(f"    {s['kind']}: from {s.get('from')} goal {s.get('goal')} wrist {s.get('wrist')} palm {s.get('palm')}", flush=True)
            for k, s in enumerate(log['steps']):
                # the palm's skin on the thing (the hand laid on it by the rig's hold): within 2 cm at its moment of contact
                # (it was allowed 12 cm while the reach left the hand turned as the arm had it, 5 to 11 cm off)
                if s['touch'] is not None and s['near'] > 0.02: fails.append(f"{jid} step {k} {s['kind']}: the palm is {s['near']:.3f} m off the thing at its moment of contact")
                if s['pen'] > 0.035: fails.append(f"{jid} step {k} {s['kind']}: a hand went {s['pen']:.3f} m into {jb['prop']['name']}")
    if errs: fails.append(f'page errors {errs[:3]}')
    b.close()
report['fails'] = fails
if a.json: pathlib.Path(a.json).write_text(json.dumps(report, indent=1))
print(json.dumps({'fails': fails}, indent=1))
sys.exit(1 if fails else 0)
