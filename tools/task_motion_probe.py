"""The work-motion probe in the game: plays levels from their cheat checkpoints with the work-motion check on
(src/characters/lapqa.ts) and lists every stay of a hand at the lap, or low while standing, with three or more strokes,
by level, mode and what the hands were doing (the task's kind or 'hold' for a scene's own hold).

Serves dist/. Usage: python tools/task_motion_probe.py [--points L1.start,L4.start,...] [--levels 1-21] [--out probe.json]
[--rounds 900] [--fail]: with --fail it exits 1 when any stay has three or more strokes (the rule anim_qa holds the task
scenarios to).
"""
import argparse
import json
import pathlib
import sys
import time

from playwright.sync_api import sync_playwright

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from smoke import launch, serve  # noqa: E402
from cheat_play import drive  # noqa: E402

LABEL = """(() => { const q = __bs.lapqa; if (!q || q._lab) return; q._lab = true; q.on = true;
  const f = () => { q.ctx = 'L' + (__bs.level ?? 0) + ':' + (__bs.mode ?? __bs.state); requestAnimationFrame(f); }; f(); })()"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=4767)
    ap.add_argument("--points", default="")
    ap.add_argument("--levels", default="1-21")
    ap.add_argument("--rounds", type=int, default=900)
    ap.add_argument("--out", default="task_motion_probe.json")
    ap.add_argument("--fail", action="store_true")
    ap.add_argument("--scenes", type=float, default=40, help="seconds each scene is played before it is skipped")
    a = ap.parse_args()
    if a.points:
        pts = a.points.split(",")
    else:
        lo, hi = (int(x) for x in a.levels.split("-"))
        pts = [f"L{n}.start" for n in range(lo, hi + 1)]
    log = lambda *x: print(*x, flush=True)
    serve(a.port)
    base = f"http://127.0.0.1:{a.port}/index.html?prologue=0&quality=web"
    out = {"points": {}, "events": []}
    with sync_playwright() as pw:
        b = launch(pw)
        ctx = b.new_context(viewport={"width": 960, "height": 540})
        ctx.add_init_script("localStorage.setItem('bs-settings-v1', JSON.stringify({lang: 'en', sensitivity: 1, invertY: false, volume: 0, subtitles: true, showFps: false}))")
        ctx.add_init_script("localStorage.setItem('bs-consent-v1', '1')")
        page = ctx.new_page()
        page.set_default_timeout(120000)
        ev = page.evaluate
        for tid in pts:
            t0 = time.time()
            page.goto(base + f"&cheat={tid}&cgo=1&cpick=a&cnodmg=1", wait_until="domcontentloaded", timeout=180000)
            try:
                page.wait_for_function("window.__bs && window.__bs.ready", timeout=300000)
                page.wait_for_function("__bs.state === 'game' || __bs.state === 'narrator' || __bs.state === 'flashback' || __bs.state === 'cinematic'", timeout=240000)
            except Exception as e:
                log(f"{tid}: did not come up: {str(e)[:120]}")
                continue
            ev("__bs.lapqa.reset()")
            ev(LABEL)
            if tid.startswith("open."):
                stop = lambda st: st["state"] == "game" and st["mode"] == "play"
            else:
                L = int(tid[1:].split(".")[0])
                stop = lambda st, L=L: (st["level"] or 0) > L
            try:
                why = drive(page, ev, lambda *x: None, stop, rounds=a.rounds, scenes=a.scenes)
            except Exception as e:
                why = f"error: {str(e)[:160]}"
            res = ev("({worst: __bs.lapqa.worst, events: __bs.lapqa.events})")
            out["points"][tid] = {"why": why, "worst": res["worst"]}
            for e in res["events"]:
                e["point"] = tid
                out["events"].append(e)
            bad = [e for e in res["events"] if e["strokes"] >= 3]
            log(f"{tid}: {why} in {time.time() - t0:.0f}s, {len(bad)} stays of 3+ strokes")
            for e in bad[:30]:
                log(f"   {e['ctx']:14s} {e['who']:9s} {e['hand']} {e['kind']:3s} strokes {e['strokes']:3d} {e['secs']:5.1f}s task={e['task']} kneel={e['kneel']} at={e['at']}")
        b.close()
    json.dump(out, open(a.out, "w"), indent=1)
    n = sum(1 for e in out["events"] if e["strokes"] >= 3)
    log(f"task_motion_probe: {n} stays of 3+ strokes over {len(out['points'])} points")
    if a.fail and n:
        sys.exit(1)


if __name__ == "__main__":
    main()
