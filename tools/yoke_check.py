#!/usr/bin/env python3
"""The pilot's hands on the flight controls, frame by frame, at every moment someone flies (MOMENTS below).

Today the game has one: the pull's cockpit (shots D1 to D3), the pilot's two hands on the yoke's horns while it hauls,
turns against the roll and shakes. (The take-off from Zenvora, the six landings and Episodes Two and Three have nobody
at a control: the take-off is filmed from outside the liner, the landings are falls.) A new moment goes in MOMENTS with
how to reach it.

New Game (no city), the departure skipped, the cinematic sought to the moment, then stepped at 1/30 s. Each frame the
game measures each hand against the control (src/cinematic/gripcheck.ts, __bs.gripReport) and logs the wrists in the
control's own frame (__bs.yokeReport). From the moment's FIRST frame (the hands are on the control at the cut) it fails if

  - a hand's palm is more than --off cm off its grip socket, or its closed fingers more than --gap cm off the grip
  - any finger, the palm or the wrist goes more than --pen cm into any part of the control
  - a joint (shoulder, elbow, wrist, a fingertip) moves more than --jump cm in one frame in the control's frame
  - an elbow or forearm goes into the torso, or an arm into the seat
  - a hand is on the other hand's grip
  - a wrist moves more than --jitter mm between two frames or wanders more than --wander mm on the control

  python tools/yoke_check.py [--port 4743] [--shots DIR] [--grips FILE.json]
"""
import argparse, json, math, pathlib, sys
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from smoke import launch, serve  # noqa: E402

# (name, the cinematic's second to seek to (a frame before the cut), seconds to step)
MOMENTS = [('pull cockpit D1-D3', 81.5, 14.0)]

ap = argparse.ArgumentParser()
ap.add_argument('--port', type=int, default=4743)
ap.add_argument('--shots', default='')
ap.add_argument('--jitter', type=float, default=4.0)
ap.add_argument('--wander', type=float, default=15.0)
ap.add_argument('--off', type=float, default=1.0)
ap.add_argument('--gap', type=float, default=1.0)
ap.add_argument('--pen', type=float, default=0.3)
ap.add_argument('--jump', type=float, default=6.0)
ap.add_argument('--json', default='')
ap.add_argument('--grips', default='', help='write the per-frame hand measures (gripcheck.ts) here')
a = ap.parse_args()
httpd = serve(a.port)
results = []
with sync_playwright() as pw:
    b = launch(pw); page = b.new_page(viewport={'width': 960, 'height': 540})
    page.add_init_script("localStorage.setItem('bs-settings-v1', JSON.stringify({lang:'en',sensitivity:1,invertY:false,volume:0,subtitles:true,showFps:false}));localStorage.setItem('bs-consent-v1','1')")
    page.goto(f'http://127.0.0.1:{a.port}/index.html?prologue=0&quality=web', wait_until='domcontentloaded', timeout=120000)
    page.wait_for_function('window.__bs && window.__bs.ready', timeout=300000)
    page.click('#btn-new'); page.wait_for_selector('#nm-ok', timeout=30000); page.click('#nm-ok')
    page.wait_for_function("__bs.state === 'narrator'", timeout=60000); page.evaluate('__bs.skip()')
    page.wait_for_function("__bs.state === 'cinematic'", timeout=120000)
    page.evaluate('__bs.hold(true)')

    def step(s):
        n = page.evaluate('__bs.frames'); page.evaluate(f'__bs.advance({s})'); page.wait_for_function(f'__bs.frames > {n}', timeout=300000)
    while page.evaluate('__bs.stagePlaying'):
        page.evaluate('__bs.skip()'); step(0.1)
    shots = pathlib.Path(a.shots) if a.shots else None
    if shots: shots.mkdir(parents=True, exist_ok=True)
    for name, at, secs in MOMENTS:
        page.evaluate(f'__bs.cineSeek({at})'); step(1 / 30)
        page.evaluate('__bs.yokeReport(true); __bs.gripReport(true)')
        for i in range(int(secs * 30)):
            step(1 / 30)
            if shots and i % 15 == 0: page.screenshot(path=str(shots / f'yoke_{name.split()[0]}_{i:04d}.jpg'), type='jpeg', quality=80)
        results.append((name, page.evaluate('__bs.yokeReport()') or [], page.evaluate('__bs.gripReport()') or []))
    b.close()
httpd.shutdown()
bad = []
if a.json: pathlib.Path(a.json).write_text(json.dumps([r[1] for r in results]))
if a.grips: pathlib.Path(a.grips).write_text(json.dumps([r[2] for r in results]))
for name, rows, grips in results:
    if len(rows) < 60: bad.append(f'{name}: only {len(rows)} control frames logged'); continue
    for sd in 'LR':
        pts = [r[sd] for r in rows]
        jit = max((math.dist(p, q) for p, q in zip(pts, pts[1:])), default=0) * 1000
        c = [sum(p[i] for p in pts) / max(1, len(pts)) for i in range(3)]
        wan = max((math.dist(p, c) for p in pts), default=0) * 1000
        print(f'{name} {sd}: {len(pts)} frames, wrist frame-to-frame {jit:.1f} mm, wander {wan:.1f} mm (control frame)')
        if jit > a.jitter: bad.append(f'{name} {sd} wrist moved {jit:.1f} mm in one frame on the control')
        if wan > a.wander: bad.append(f'{name} {sd} wrist wandered {wan:.1f} mm on the control')
        hs = [(g['t'], g['shot'], g[sd]) for g in grips if g.get(sd)]
        if not hs: bad.append(f'{name} {sd}: no hand measures'); continue
        worst = lambda k: max(hs, key=lambda x: x[2][k])
        for k, lim, what in (('off', a.off / 100, 'palm off its grip socket'), ('gap', a.gap / 100, 'closed fingers off the grip'),
                             ('pen', a.pen / 100, 'into the control'), ('jump', a.jump / 100, 'joint jump in one frame'),
                             ('body', 0.0, 'elbow or forearm into the torso'), ('seat', 0.0, 'arm into the seat')):
            t, shot, h = worst(k)
            print(f'  {k:5s} worst {h[k] * 100:6.2f} cm at {t} ({shot})' + (f" {h.get('penAt', '')}" if k == 'pen' else ''))
            if h[k] > lim: bad.append(f'{name} {sd} {what}: {h[k] * 100:.2f} cm at {t} ({shot})')
        for shot in sorted({x[1] for x in hs}):
            sh = [x[2] for x in hs if x[1] == shot]
            print(f'  {shot}: ' + ', '.join(f"{k} {max(h[k] for h in sh) * 100:.2f}" for k in ('off', 'gap', 'pen', 'jump', 'body', 'seat')) + f' cm over {len(sh)} frames')
        mid = hs[len(hs) // 2]
        print(f"  frame {mid[0]} ({mid[1]}) in the control's frame: wrist {mid[2]['wrist']} elbow {mid[2].get('elbow')} finger roots {mid[2].get('roots')} tips {mid[2]['tips']}")
        wrong = [x for x in hs if not x[2]['side']]
        if wrong: bad.append(f'{name} {sd} hand on the other grip at {wrong[0][0]} ({len(wrong)} frames)')
for x in bad: print('FAIL', x)
print('yoke:', 'ok' if not bad else f'{len(bad)} problems')
sys.exit(1 if bad else 0)
