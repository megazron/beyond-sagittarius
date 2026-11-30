#!/usr/bin/env python3
"""Walk programs gate: no shader program is built after play starts. A program linked in view freezes the picture (on
the A500 at the Web preset, 1.2 to 2.7 s a few seconds into play at levels 2 to 21: the people out of range and the
props shown when you come near, compiled only when first seen; GPU take phone1 web1). For each level: a cheat jump
(the Continue path, its warm-up under the black), wait until play and the black is gone, count the programs, walk
towards the objective (__bs.autoWalk) for --walk seconds of the game's clock, count again. Fails on any new program and
prints its name and the fields of its key that differ from the nearest key built before (what changed: lights, a
define, the atmosphere). Software GL is slow: the walk is measured on the game's clock, not the wall's.
  python tools/walk_programs.py [--dist DIR] [--quality web] [--levels 4,10,16,18] [--walk 12]"""
import argparse, functools, http.server, json, pathlib, sys, threading, time
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import pw_pin  # noqa: E402,F401
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
ap = argparse.ArgumentParser()
ap.add_argument('--dist', default=str(ROOT / 'dist'))
ap.add_argument('--port', type=int, default=4393)
ap.add_argument('--quality', default='web')
ap.add_argument('--levels', default='4,10,16,18')
ap.add_argument('--walk', type=float, default=12, help='seconds of game clock walked after play starts')
ap.add_argument('--out', default='')
a = ap.parse_args()

PLAY = "window.__bs && __bs.ready && __bs.state === 'game' && __bs.mode === 'play' && !__bs.arrival"
COVER = "(() => { const f = document.getElementById('fade'); return f ? +getComputedStyle(f).opacity || 0 : 0; })()"


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *x): pass


def nearest(key, before):
    f = key.split(',')
    if not before: return []
    best = min(before, key=lambda w: sum(1 for x, y in zip(w.split(','), f) if x != y) + abs(len(w.split(',')) - len(f)) * 5)
    g = best.split(',')
    n = max(len(f), len(g))
    return [(i, g[i] if i < len(g) else None, f[i] if i < len(f) else None) for i in range(n) if (g[i] if i < len(g) else None) != (f[i] if i < len(f) else None)][:8]


httpd = http.server.ThreadingHTTPServer(('127.0.0.1', a.port), functools.partial(Quiet, directory=a.dist))
threading.Thread(target=httpd.serve_forever, daemon=True).start()
fails, report = [], {}
with sync_playwright() as pw:
    b = pw.chromium.launch(headless=True, args=['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'])
    for lv in [x.strip() for x in a.levels.split(',') if x.strip()]:
        ctx = b.new_context(viewport={'width': 480, 'height': 270}, device_scale_factor=1)
        page = ctx.new_page(); errs = []
        page.on('pageerror', lambda e: errs.append(str(e)[:200]))
        page.add_init_script("localStorage.setItem('bs-consent-v1', '1');")
        ev = page.evaluate; name = f'L{lv}'; t0 = time.time()
        try:
            page.goto(f'http://127.0.0.1:{a.port}/index.html?quality={a.quality}&cheat=L{lv}.start&cgo=1&cdiff=normal&recap=never', wait_until='domcontentloaded', timeout=120000)
            # a level can open on a scene: play is when it hands over, the black gone
            page.wait_for_function(PLAY, timeout=900000, polling=500)
            page.wait_for_function(f"{COVER} < 0.02", timeout=120000, polling=300)
            before = ev('__bs.programKeys()')
            ev('__bs.builtInViewReset()')
            g0 = ev('__bs.clock')
            ev('__bs.autoWalk(true); 1')
            # the walk on the game's clock (software GL draws a frame every few seconds at the Web preset); a scene that starts on the way plays
            # (its programs count too: they are in play), the walk goes on after it
            limit = time.time() + max(240, a.walk * 25)
            while time.time() < limit:
                time.sleep(1)
                if ev('__bs.clock') - g0 >= a.walk: break
            ev('__bs.autoWalk(false); 1')
            after = ev('__bs.programKeys()')
            seen = set(before)
            new = [k for k in after if k not in seen]
            # (programs built under the black on the way, a stage's arrival, are not in view: only those in seen frames fail)
            seen_built = ev('__bs.builtInView')
            walked = ev('__bs.clock') - g0
            report[name] = {'before': len(before), 'new': len(new), 'in_view': seen_built, 'walked': round(walked, 1), 'keys': new}
            print(f'[{name}] {len(before)} programs when play started; in {walked:.1f} s of walking {len(new)} built, {len(seen_built)} of them in view ({time.time() - t0:.0f} s)', flush=True)
            for x in seen_built:
                k = x['key']; nm = k.split('|', 1)[0] or k.split(',')[0]
                fails.append(f"[{name}] a program built in view at {x['where']}: {nm} ..{k[-60:]} differs from the nearest built before at {nearest(k, before)}")
        except Exception as e:
            fails.append(f'[{name}] did not finish: {str(e)[:200]}')
        for e in errs: fails.append(f'[{name}] page error: {e}')
        ctx.close()
    b.close()
httpd.shutdown()
if a.out: pathlib.Path(a.out).write_text(json.dumps(report, indent=1))
print('\n'.join(fails) if fails else 'walk programs ok: nothing compiled in play')
sys.exit(1 if fails else 0)
