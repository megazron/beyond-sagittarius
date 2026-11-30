#!/usr/bin/env python3
"""Phone layout gate: a phone in landscape (844 x 390) and in portrait (390 x 844), touch screen, notch insets, the Mobile
preset. Level jumps (cheat points) into play, then the pause menu, the Ledger and Settings opened by taps on the touch
buttons. Fails when:
  - words on screen in play lie over a touch button (act, items, menu, codex), the minimap or the stick's home ring
    (a thumb covers them there; levels 17 and 20 had the prompt in the stick's corner);
  - a toast lies over the goal's words while the goal flares, or over a touch button;
  - a touch button is smaller than 44 x 44 or off the screen, or something else is drawn over its centre;
  - a menu button cannot be reached: off the screen after scrolling it into view, or covered at its centre;
  - the page scrolls;
  - portrait: a touch button (act, items, menu, codex), the menu's tabs or the Ledger's PATH / QUESTIONS switch outside
    the lower half of the screen (one hand).
Software GL draws slowly, so only the layout is checked here, never frame times (tools/gpu_capture.py on the GPU for those).
  python tools/phone_layout.py [--dist DIR] [--points L1.start,L17.start] [--shots DIR]"""
import argparse, functools, http.server, pathlib, sys, threading, time
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import pw_pin  # noqa: E402,F401
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
ap = argparse.ArgumentParser()
ap.add_argument('--dist', default=str(ROOT / 'dist'))
ap.add_argument('--port', type=int, default=4391)
ap.add_argument('--points', default='L1.start,L17.start,L20.start')
ap.add_argument('--shots', default='')
a = ap.parse_args()

PLAY = """() => {
  const W = innerWidth, H = innerHeight;
  const vis = (e) => { for (let p = e; p && p !== document.body; p = p.parentElement) { if (p.classList.contains('hidden')) return false; const c = getComputedStyle(p); if (c.display === 'none' || c.visibility === 'hidden' || +c.opacity < 0.05) return false; } return true; };
  const box = (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; };
  const out = [];
  const ctl = [];
  for (const id of ['tb-act', 'tb-inv', 'tb-pause', 'tb-codex', 'minimap']) {
    const e = document.getElementById(id); if (!e || !vis(e)) continue;
    const b = box(e); ctl.push([id, b]);
    if (id === 'minimap') continue;
    if (b[2] - b[0] < 44 || b[3] - b[1] < 44) out.push(`${id} is ${Math.round(b[2] - b[0])} x ${Math.round(b[3] - b[1])}, under 44 x 44`);
    if (b[0] < 0 || b[1] < 0 || b[2] > W || b[3] > H) out.push(`${id} off the screen ${b.map(Math.round)}`);
    // held upright, one hand: every touch button in the thumb's reach, the lower half (the menu and codex buttons sat top right)
    if (H > W && b[1] < H * 0.5) out.push(`${id} not in the thumb's reach (top ${Math.round(b[1])} of ${H})`);
    const hit = document.elementFromPoint((b[0] + b[2]) / 2, (b[1] + b[3]) / 2);
    if (hit && hit !== e && !e.contains(hit)) out.push(`${id} covered at its centre by ${hit.id || hit.className}`);
  }
  const j = document.getElementById('joy'), jr = j.getBoundingClientRect(), r = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--joy-r')) || 56;
  const cx = (jr.left + jr.right) / 2, cy = (jr.top + jr.bottom) / 2;
  ctl.push(['the stick', [cx - r - 12, cy - r - 12, cx + r + 12, cy + r + 12]]);
  for (const e of document.querySelectorAll('#hud *, #prompt, #prompt *, .toasts *, #subtitle *, #fork *, #ledger-line, #bonds')) {
    if (e.closest('#touch')) continue;
    let own = ''; for (const n of e.childNodes) if (n.nodeType === 3) own += n.textContent.trim();
    if (!own || !vis(e)) continue;
    const b = box(e); if (b[2] - b[0] < 2 || b[3] - b[1] < 2) continue;
    for (const [c, k] of ctl) { const w = Math.min(b[2], k[2]) - Math.max(b[0], k[0]), h = Math.min(b[3], k[3]) - Math.max(b[1], k[1]); if (w > 3 && h > 3) out.push(`"${own.slice(0, 30)}" (${e.id || e.className}) over ${c}`); }
  }
  const se = document.scrollingElement;
  if (se.scrollWidth > W + 1 || se.scrollHeight > H + 1) out.push(`page scrolls ${se.scrollWidth} x ${se.scrollHeight}`);
  return out;
}"""

MENU = """() => {
  const W = innerWidth, H = innerHeight, out = [];
  const card = document.getElementById('modal-card'); if (!card) return ['no menu card'];
  for (const e of card.querySelectorAll('button, .btn, .tab')) {
    if (e.closest('.hidden') || e.offsetParent === null || getComputedStyle(e).visibility === 'hidden') continue;
    e.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const r = e.getBoundingClientRect(); if (r.width < 1 || r.height < 1) continue;
    const x = (r.left + r.right) / 2, y = (r.top + r.bottom) / 2, name = (e.textContent || e.getAttribute('aria-label') || e.id).trim().slice(0, 24);
    if (x < 0 || y < 0 || x > W || y > H) { out.push(`"${name}" off the screen after scrolling (${Math.round(x)}, ${Math.round(y)})`); continue; }
    const hit = document.elementFromPoint(x, y);
    if (hit && hit !== e && !e.contains(hit)) out.push(`"${name}" covered at its centre by ${hit.id || hit.className}`);
  }
  return out;
}"""

# a toast while the goal flares (its description open): the toast's words clear of the goal's and of the touch controls
# ("The ground trembles" lay over level 10's goal at 844 x 390, GPU take phone9 pl9)
TOAST_ON = """() => {
  const q = document.querySelector('#hud .quest'), tc = document.querySelector('#hud .toasts');
  if (!q || !tc) return false;
  q.classList.add('flare');
  const d = document.createElement('div'); d.className = 'toast'; d.id = 'pl-toast'; d.style.animation = 'none';
  d.textContent = 'The ground trembles. Far-off footsteps.'; tc.appendChild(d); return true;
}"""
TOAST_CHECK = """() => {
  const out = [], d = document.getElementById('pl-toast'); if (!d) return ['no toast'];
  const t = d.getBoundingClientRect();
  const hit = (b, name) => { const w = Math.min(t.right, b.right) - Math.max(t.left, b.left), h = Math.min(t.bottom, b.bottom) - Math.max(t.top, b.top); if (w > 2 && h > 2) out.push(`the toast over ${name}`); };
  for (const e of document.querySelectorAll('#hud .quest *')) { let own = ''; for (const n of e.childNodes) if (n.nodeType === 3) own += n.textContent.trim(); if (!own) continue; const b = e.getBoundingClientRect(); if (b.width > 2 && b.height > 2 && getComputedStyle(e).opacity > 0.05) hit(b, `the goal's "${own.slice(0, 24)}"`); }
  for (const id of ['tb-act', 'tb-inv', 'tb-pause', 'tb-codex', 'minimap']) { const e = document.getElementById(id); if (e && e.offsetParent !== null) hit(e.getBoundingClientRect(), id); }
  if (t.right > innerWidth || t.left < 0) out.push('the toast off the screen');
  d.remove(); document.querySelector('#hud .quest').classList.remove('flare');
  return out;
}"""

# a phone held upright, one hand: the menu's tabs and the Ledger's PATH / QUESTIONS switch in the thumb's reach (the lower
# half of the screen) as the menu opens, without scrolling (at the top of an 844-high screen they were a stretch)
THUMB = """() => {
  const H = innerHeight, out = [];
  const els = [...document.querySelectorAll('#modal-card .main-tabs .tab, #modal-card .my-switch button')].filter((e) => e.offsetParent !== null);
  if (!els.some((e) => e.closest('.main-tabs'))) out.push('no menu tabs');
  for (const e of els) {
    const r = e.getBoundingClientRect(), name = (e.textContent || e.id).trim().slice(0, 24);
    if (r.top < H * 0.5 || r.bottom > H) out.push(`"${name}" not in the thumb's reach (top ${Math.round(r.top)} of ${H})`);
    if (r.height < 40) out.push(`"${name}" is ${Math.round(r.height)} high, under 40`);
  }
  return out;
}"""

class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *x): pass


handler = functools.partial(Quiet, directory=a.dist)
httpd = http.server.ThreadingHTTPServer(('127.0.0.1', a.port), handler)
threading.Thread(target=httpd.serve_forever, daemon=True).start()
fails = []
shots = pathlib.Path(a.shots) if a.shots else None
if shots: shots.mkdir(parents=True, exist_ok=True)

with sync_playwright() as pw:
    b = pw.chromium.launch(headless=True, args=['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'])
    for tag, (W, H), inset in (('landscape', (844, 390), {'left': 44, 'right': 44, 'bottom': 21}), ('portrait', (390, 844), {'top': 47, 'bottom': 34})):
        for pt in a.points.split(','):
            ctx = b.new_context(viewport={'width': W, 'height': H}, device_scale_factor=1, is_mobile=True, has_touch=True)
            page = ctx.new_page(); errs = []
            page.on('pageerror', lambda e: errs.append(str(e)[:200]))
            page.add_init_script("localStorage.setItem('bs-consent-v1', '1');")
            cdp = ctx.new_cdp_session(page)
            try: cdp.send('Emulation.setSafeAreaInsetsOverride', {'insets': inset})
            except Exception as e: print(f'[{tag}] no safe-area emulation: {str(e)[:80]}')
            name = f'{tag} {pt}'; t0 = time.time()
            try:
                page.goto(f'http://127.0.0.1:{a.port}/index.html?quality=mobile&cheat={pt}&cgo=1&cdiff=normal', wait_until='domcontentloaded', timeout=120000)
                page.wait_for_function("window.__bs && __bs.ready && __bs.state === 'game' && __bs.mode !== 'wake' && !__bs.arrival", timeout=600000, polling=1000)
                # a level can open on a scene: the touch controls show once it hands over to play
                page.wait_for_function("!document.getElementById('touch').classList.contains('hidden')", timeout=240000, polling=500)
                time.sleep(3)
                for m in page.evaluate(PLAY): fails.append(f'[{name}] play: {m}')
                if page.evaluate(TOAST_ON):
                    time.sleep(0.8)  # (the goal's description opens over 0.4 s)
                    for m in page.evaluate(TOAST_CHECK): fails.append(f'[{name}] play: {m}')
                if shots: page.screenshot(path=str(shots / f'{tag}_{pt}_play.jpg'), type='jpeg', quality=80, timeout=60000)
                tap = lambda sel: (lambda bb: (cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': bb['x'] + bb['width'] / 2, 'y': bb['y'] + bb['height'] / 2}]}), time.sleep(0.06), cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})))(page.locator(sel).bounding_box())
                tap('#tb-pause')
                page.wait_for_function("!document.getElementById('modal').classList.contains('hidden')", timeout=30000, polling=300)
                time.sleep(0.8)
                for m in page.evaluate(MENU): fails.append(f'[{name}] pause menu: {m}')
                if pt == a.points.split(',')[0]:
                    for tab, label in (('#tab-ledger', 'Ledger'), ('#tab-map', 'Map'), ('#tab-pause', 'Game'), ('#p-set', 'Settings')):
                        loc = page.locator(tab).first
                        if loc.count() == 0:
                            fails.append(f'[{name}] no {label} button'); continue
                        page.evaluate("(s) => document.querySelector(s).scrollIntoView({block: 'nearest', inline: 'nearest'})", tab); tap(tab)
                        time.sleep(1.0)
                        if tag == 'portrait' and label != 'Settings':
                            for m in page.evaluate(THUMB): fails.append(f'[{name}] {label} one-handed: {m}')
                        for m in page.evaluate(MENU): fails.append(f'[{name}] {label}: {m}')
                        if shots and label != 'Game': page.screenshot(path=str(shots / f'{tag}_{pt}_{label}.jpg'), type='jpeg', quality=80, timeout=60000)
                        if label == 'Map':
                            # Close by a tap on the map's page (the GPU take's tap on Close there left the map up)
                            tap('#m-close')
                            try: page.wait_for_function("document.getElementById('modal').classList.contains('hidden')", timeout=8000, polling=200)
                            except Exception: fails.append(f'[{name}] Map: Close did not close the menu')
                            page.wait_for_function("(() => { const e = document.getElementById('tb-pause'); return !document.getElementById('touch').classList.contains('hidden') && e && e.getBoundingClientRect().width > 0; })()", timeout=30000, polling=300)
                            tap('#tb-pause'); page.wait_for_function("!document.getElementById('modal').classList.contains('hidden')", timeout=30000, polling=300); time.sleep(0.8)
                print(f'[{name}] checked in {time.time() - t0:.0f} s')
            except Exception as e:
                fails.append(f'[{name}] did not finish: {str(e)[:200]} (state {page.evaluate("window.__bs ? [__bs.state, __bs.mode] : null")})')
            for e in errs: fails.append(f'[{name}] page error: {e}')
            ctx.close()
    b.close()
httpd.shutdown()
print('\n'.join(fails) if fails else 'phone layout ok')
sys.exit(1 if fails else 0)
