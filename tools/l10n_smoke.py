"""Hindi, Urdu and Hinglish in the browser: no English heard and no English text shown for want of a translation.

Serves dist/. For each language, through the cheat menu's points (the real save is never touched): the opening
(MegaZroN's film), a cutscene (the lounge), the start of level 1, a closing beat of the Ledger's questions and the Ledger
itself. The game writes down every line it had to play in English (voice.english) and every key it had to show in
English (englishShown); both must stay empty, and the lines it did speak must have been in the language's own takes.
Nothing of the story is printed (keys and counts only).

Usage: python tools/l10n_smoke.py [--langs hi,ur,hl] [--quality web] [--secs 40]
"""
import argparse
import json
import pathlib
import sys
import time

from playwright.sync_api import sync_playwright

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from smoke import launch, serve  # noqa: E402


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=4768)
    ap.add_argument("--quality", default="web")
    ap.add_argument("--langs", default="hi,ur,hl")
    ap.add_argument("--secs", type=float, default=40, help="game seconds stepped through each moment")
    ap.add_argument("--cine-secs", type=float, default=150, help="wall seconds for the cutscene (software GL plays it slowly)")
    ap.add_argument("--hook", type=int, default=7, help="the level whose closing beat is played")
    a = ap.parse_args()
    log = lambda *x: print(*x, flush=True)
    httpd = serve(a.port)
    fails: list[str] = []
    base = f"http://127.0.0.1:{a.port}/index.html?prologue=0&quality={a.quality}"
    with sync_playwright() as pw:
        b = launch(pw)
        for lang in [x for x in a.langs.split(",") if x]:
            ctx = b.new_context(viewport={"width": 1280, "height": 720})
            ctx.add_init_script("localStorage.setItem('bs-settings-v1', JSON.stringify({lang: '%s', sensitivity: 1, invertY: false, volume: 0, subtitles: true, subLang: 'same', voiceLang: 'same', showFps: false}))" % lang)
            ctx.add_init_script("localStorage.setItem('bs-consent-v1', '1')")
            page = ctx.new_page()
            page.set_default_timeout(120000)
            errors: list[str] = []
            page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
            ev = page.evaluate

            def jump(target: str):
                errors.clear()
                page.goto(base + f"&cheat={target}&cgo=1&cpick=a", wait_until="domcontentloaded", timeout=180000)
                page.wait_for_function("window.__bs && window.__bs.ready", timeout=300000)

            def run(secs: float, state: str, until: str | None = None):
                """Wait for the moment to begin, then let it play: the game's clock is stepped where it allows it (in
                play), cutscenes and films run on their own clock. Every line started is seen through __bs.l10n."""
                page.wait_for_function(f"__bs.state === '{state}'", timeout=240000)
                spoken = set()
                t0 = time.time()
                while time.time() - t0 < secs:
                    if ev("__bs.state === 'game'"):
                        try:
                            ev("__bs.step(0.25)")
                        except Exception:
                            pass
                    k = ev("__bs.l10n.last")
                    if k:
                        spoken.add(k)
                    time.sleep(0.25)
                    if until and ev(until):
                        break
                    if state == "cinematic" and len(spoken) >= 3:
                        break
                return spoken

            def check(moment: str):
                r = ev("__bs.l10n")
                if r["lang"] != lang:
                    fails.append(f"{lang} {moment}: the game is in {r['lang']}")
                for v in r["voice"]:
                    fails.append(f"{lang} {moment}: heard in English: {v['key']}")
                for x in r["text"]:
                    if x["lang"] == lang:
                        fails.append(f"{lang} {moment}: shown in English: {x['key']}")
                if errors:
                    fails.append(f"{lang} {moment}: page errors {errors[:2]}")
                log(f"{lang} {moment}: {r['played']} lines spoken, {len(r['voice'])} in English, {sum(1 for x in r['text'] if x['lang'] == lang)} English keys")
                return r

            moments = [
                ("opening", "open.vault", "narrator", None),
                ("cutscene", "open.lounge", "cinematic", None),
                ("level start", "L1.start", "game", None),
                ("closing beat", f"L{a.hook}.hook", "game", "!!(__bs.mystery && __bs.mystery.playing === false && __bs.save && __bs.save.flags['hook-%d'])" % a.hook),
            ]
            for name, point, state, until in moments:
                try:
                    jump(point)
                    heard = run(a.cine_secs if state == "cinematic" else a.secs, state, until)
                    if state == "cinematic":
                        log(f"  cutscene clock reached {ev('__bs.cineTime()'):.1f} s")
                    r = check(name)
                    if name in ("opening", "cutscene") and not r["played"]:
                        fails.append(f"{lang} {name}: nothing was spoken in {a.secs:.0f} s (the test saw no line)")
                    log(f"  {len(heard)} distinct lines")
                except Exception as e:
                    fails.append(f"{lang} {name}: {str(e)[:200]}")
            # the Ledger, open on the board, from a level 11 checkpoint
            try:
                jump("L11.start")
                page.wait_for_function("__bs.state === 'game' && __bs.mode === 'play'", timeout=240000)
                ev("__bs.mystery.ledger()")
                page.wait_for_selector("#modal-card .my-switch", timeout=20000)
                page.click("#modal-card .my-switch button[data-v=q]")
                time.sleep(0.5)
                txt = ev("document.getElementById('modal-card').innerText")
                if lang in ("hi", "ur"):
                    latin = sum(c.isascii() and c.isalpha() for c in txt)
                    native = sum(not c.isascii() and c.isalpha() for c in txt)
                    if latin > native:
                        fails.append(f"{lang} ledger: mostly Latin letters ({latin} Latin, {native} {lang})")
                check("ledger")
            except Exception as e:
                fails.append(f"{lang} ledger: {str(e)[:200]}")
            ctx.close()
        b.close()
    httpd.shutdown()
    for f in fails:
        log("FAIL", f)
    log("l10n_smoke:", "ok" if not fails else f"{len(fails)} problems")
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
