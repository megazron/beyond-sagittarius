#!/usr/bin/env python3
"""Language coverage of BEYOND SAGITTARIUS: what a Hindi, Urdu or Hinglish player would still see or hear in English.

  python3 tools/l10n_audit.py               counts per language and per kind of problem
  python3 tools/l10n_audit.py --list        every problem, one per line
  python3 tools/l10n_audit.py --json OUT    the whole report as JSON
  python3 tools/l10n_audit.py --strict      exit 1 if there is any problem (the CI job l10n_check)

(a) TEXT. Every key a player can be shown: src/i18n/en.json, the fight's words (src/combat/strings.ts) and the
    "strings" of the sealed story files (src/game/branch/*.sealed, read here, never printed in full). Per language:
    missing, empty, the same as English, or in the wrong script (Hindi in Devanagari, Urdu in Nastaliq, Hinglish in
    Roman letters). Keys that are rightly the same as English (names, numbers, symbols) are listed with a reason in
    tools/l10n_allow.json "same".
(b) VOICE. Every take English has for a voiced line (src/i18n/voice.json and the sealed "voice" maps, with their ~f
    and ~anon variants), and every variant the language's own text asks for, must have a take in hi and ur
    (public/audio/vo/<lang>/index.json or a recorded override) and a mouth track (lipsync.json). Hinglish is heard in
    the Hindi takes, so it is covered when Hindi is.
(c) CODE. String literals in src/ that read as English words and are not looked up through t()/tIn(): reported with
    file and line, unless tools/l10n_allow.json "code" says why the player never sees them (a log line, a test hook, a
    dev page). Also any code that picks English on its own: tIn('en', ...), audio paths with /en/, a hard 'en'
    default where the game language should be used.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
I18N = ROOT / 'src' / 'i18n'
VO = ROOT / 'public' / 'audio' / 'vo'
OVERRIDE = ROOT / 'public' / 'audio' / 'voice' / 'override' / 'index.json'
ALLOW = ROOT / 'tools' / 'l10n_allow.json'
LANGS = ('hi', 'ur', 'hl')

LATIN = re.compile(r'[A-Za-z]')
DEVA = re.compile(r'[ऀ-ॿ]')
ARAB = re.compile(r'[؀-ۿݐ-ݿﭐ-﷿ﹰ-﻿]')
PLACE = re.compile(r'\{[^}]*\}|<[^>]*>|&[a-z]+;')

sys.path.insert(0, str(ROOT / 'tools'))
from story_seal import unseal  # noqa: E402


def load(p: Path):
    return json.loads(p.read_text(encoding='utf-8'))


# --------------------------------------------------------------------------- the text
def combat_strings() -> dict[str, dict[str, str]]:
    """The fight's words: rows of [key, English, Hindi, Urdu] in src/combat/strings.ts."""
    src = (ROOT / 'src' / 'combat' / 'strings.ts').read_text(encoding='utf-8')
    out = {'en': {}, 'hi': {}, 'ur': {}}
    s = r"'((?:[^'\\]|\\.)*)'"
    for m in re.finditer(r"\[\s*" + r"\s*,\s*".join([s] * 4) + r"\s*\]", src):
        k, *vals = (x.replace("\\'", "'") for x in m.groups())
        for l, v in zip(('en', 'hi', 'ur'), vals):
            out[l][k] = v
    return out


def sealed_files():
    for f in sorted((ROOT / 'src' / 'game' / 'branch').glob('*.sealed')):
        d = unseal(f.read_text())
        if isinstance(d, dict):
            yield f, d


def all_text():
    """{lang: {key: text}} as the game has it after every addStrings, and {key: where it comes from}."""
    texts = {l: dict(load(I18N / f'{l}.json')) for l in ('en', *LANGS)}
    where = {k: 'i18n' for k in texts['en']}
    cb = combat_strings()
    for l in cb:
        for k, v in cb[l].items():
            texts[l].setdefault(k, v) if l != 'en' else texts[l].__setitem__(k, v)
    for k in cb['en']:
        where[k] = 'combat'
    for f, d in sealed_files():
        st = d.get('strings') or {}
        for l, kv in st.items():
            if l in texts:
                texts[l].update(kv)
        for k in st.get('en', {}):
            where[k] = f'sealed:{f.name}'
    return texts, where


def letters(s: str):
    s = PLACE.sub(' ', s)
    return len(LATIN.findall(s)), len(DEVA.findall(s)), len(ARAB.findall(s))


def text_problems(texts, where, allow):
    en = texts['en']
    names = {v.strip() for k, v in en.items() if re.fullmatch(r'crew\.[a-z]+\.name', k)}
    same_ok = {k: v['langs'] for k, v in allow.get('same', {}).items()}
    skip = allow.get('skip', {})
    neutral = allow.get('neutral', {})
    out = {l: [] for l in LANGS}
    # Hinglish follows Hindi grammar: every feminine form Hindi has, Hinglish needs too
    keys = list(en) + [k for k in texts['hi'] if k.startswith('g.f.') and k not in en]
    for key in keys:
        ev = en.get(key) or texts['hi'][key]
        if key.startswith('_') or key in skip:
            continue
        for l in LANGS:
            if key.startswith('vo.') and l == 'hl':
                continue  # what a take reads, not what is shown: Hinglish is heard in the Hindi takes
            v = texts[l].get(key)
            src = where.get(key, 'i18n')
            if v is None:
                if key.startswith('g.f.'):
                    # a feminine form: missing is right where this language says it the same way for both
                    if texts[l].get(key[4:]) is not None and l in neutral.get(key, []):
                        continue
                    out[l].append(('gender', key, src))
                else:
                    out[l].append(('missing', key, src))
                continue
            if key not in en:
                continue
            if not v.strip() and ev.strip():
                out[l].append(('empty', key, src))
                continue
            lat, dev, ar = letters(v)
            ok = l in same_ok.get(key, [])
            if v == ev and LATIN.search(PLACE.sub('', ev)) and not ok:
                # the same text as English is fine for a name, a number or a symbol; Hinglish shares many short words
                # Hinglish keeps short English labels as people say them (Health, Inventory, Settings): up to three
                # words with no sentence in them; anything longer the same as English is a line nobody translated
                short = l == 'hl' and len(re.findall(r'[A-Za-z]+', PLACE.sub(' ', ev))) <= 3 and not re.search(r'[.!?…]\s*\S', ev.strip())
                if not (ev.strip() in names or len(LATIN.findall(PLACE.sub('', ev))) < 2 or short):
                    out[l].append(('same', key, src))
                    continue
            if l == 'hi' and lat > 0 and lat > 0.5 * (lat + dev) and lat >= 6 and not ok:
                out[l].append(('script', key, src))
            elif l == 'ur' and lat > 0 and lat > 0.5 * (lat + ar) and lat >= 6 and not ok:
                out[l].append(('script', key, src))
            elif l == 'ur' and dev > 0:
                out[l].append(('script', key, src))
            elif l == 'hl' and (dev or ar):
                out[l].append(('script', key, src))
    return out


# --------------------------------------------------------------------------- the voice
def voiced_lines():
    vm = load(I18N / 'voice.json')['lines']
    for _, d in sealed_files():
        vm.update(d.get('voice') or {})
    return vm


def voice_problems(texts):
    vm = voiced_lines()
    ov = load(OVERRIDE) if OVERRIDE.exists() else {}
    idx = {l: load(VO / l / 'index.json') for l in ('en', 'hi', 'ur')}
    lips = {l: (load(VO / l / 'lipsync.json') if (VO / l / 'lipsync.json').exists() else {}) for l in ('en', 'hi', 'ur')}
    have = {l: set(idx[l]) | set(ov.get(l, {})) for l in idx}
    out = {'hi': [], 'ur': []}
    for l in ('hi', 'ur'):
        s = texts[l]
        want = set()
        for key, speaker in vm.items():
            want.add(key)
            want |= {t for t in have['en'] if t.split('~')[0] == key and not t.endswith('~f')}
            if f'g.f.{key}' in s or f'vo.f.{key}' in s or speaker == 'scientist':
                want.add(f'{key}~f')
            if f'vo.anon.{key}' in s and re.search(r'\{[nf]:', s.get(key, '')):
                want.add(f'{key}~anon')
        for take in sorted(want):
            if take not in have[l]:
                out[l].append(('no take', take, 'english plays' if take in have['en'] else 'silent'))
            elif take in idx[l] and take not in lips[l]:
                out[l].append(('no lips', take, ''))
    return out


# --------------------------------------------------------------------------- the code
STR = re.compile(r"""'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`""", re.S)
WORDS = re.compile(r"[A-Za-z][a-z']+(?:[  ]+[A-Za-z][a-z']*){1,}[.!?…:]?|[A-Z][a-z]{3,}[.!?…]")
NOT_TEXT = re.compile(r'^[\w.\-/#:@?=&%+*,()\[\]>~|^$]*$')   # keys, paths, selectors without spaces
GLSL = re.compile(r'\b(?:uniform|varying|attribute|void main|gl_\w+|[biu]?vec[234]|float|mat[234]|texture2D|smoothstep|discard)\b|#include|#ifdef|#define|\bmix\(|[+*]=|sans-serif|cursive|monospace|\bserif\b')
CSS_LIKE = re.compile(r'(?:^|[;{ ])[a-z-]+\s*:\s*[^;]+;|\b\d+(?:px|%|em|rem|vh|vw|deg|ms|s)\b|rgba?\(|var\(--|translate|cubic-bezier')
ENGLISH_PICK = [
    (re.compile(r"\btIn\(\s*['\"]en['\"]"), "tIn('en', ...) shows English whatever the language"),
    (re.compile(r"""['"`][^'"`]*audio/(?:vo|voice/override)/en/"""), 'an English audio path'),
    (re.compile(r"""\?\s*[\w.]+\s*:\s*['"]en['"]"""), "a choice that falls back to English (it must be logged)"),
    (re.compile(r"""(?:lang|subLang|voiceLang)\s*(?::\s*\w+\s*)?=\s*['"]en['"]\s*[),]"""), "an 'en' default where the game language should be used"),
]


def strip_comments(src: str) -> str:
    """Comments out, strings kept, line numbers kept."""
    out, i, n = [], 0, len(src)
    while i < n:
        c = src[i]
        if c in '\'"`':
            m = STR.match(src, i)
            if m:
                out.append(m.group(0)); i = m.end(); continue
        if src.startswith('//', i):
            j = src.find('\n', i); j = n if j < 0 else j
            i = j; continue
        if src.startswith('/*', i):
            j = src.find('*/', i + 2); j = n if j < 0 else j + 2
            out.append('\n' * src.count('\n', i, j)); i = j; continue
        if c == '/' and out and re.search(r'[=(,:!&|?;{}\[]\s*$', ''.join(out[-3:])):
            m = re.compile(r'/(?:[^/\\\n\[]|\\.|\[(?:[^\]\\\n]|\\.)*\])+/[a-z]*').match(src, i)
            if m:
                out.append('/' * 2 + ' ' * (len(m.group(0)) - 2)); i = m.end(); continue
        out.append(c); i += 1
    return ''.join(out)


def literal_text(lit: str) -> str:
    body = lit[1:-1]
    if lit[0] == '`':
        depth, b, i = 0, [], 0
        while i < len(body):
            if body.startswith('${', i):
                depth += 1; i += 2; b.append(' '); continue
            if depth and body[i] == '{':
                depth += 1
            elif depth and body[i] == '}':
                depth -= 1; i += 1; continue
            if not depth:
                b.append(body[i])
            i += 1
        body = ''.join(b)
    body = re.sub(r'<[^>]*>', ' ', body)        # html tags and their attributes
    body = re.sub(r'&[a-z]+;', ' ', body)
    return body


def code_problems(allow):
    code_ok = {**allow.get('code', {}), **allow.get('pending', {})}
    files_ok = allow.get('files', {})
    out = []
    for f in sorted((ROOT / 'src').rglob('*.ts')):
        rel = f.relative_to(ROOT).as_posix()
        if any(rel.startswith(p) for p in files_ok):
            continue
        src = strip_comments(f.read_text(encoding='utf-8'))
        lines = src.split('\n')
        for m in STR.finditer(src):
            lit = m.group(0)
            ln = src.count('\n', 0, m.start()) + 1
            line = lines[ln - 1]
            if re.search(r'\b(?:console\.\w+|log|warn|debug|assert|throw new \w*Error|new Error)\s*\(', line):
                continue
            if re.search(r'className|classList|querySelector|closest\(|\.matches\(|customProgramCacheKey|KEY\(', line):
                continue
            body = literal_text(lit)
            if body.strip()[:1] in '.#' or NOT_TEXT.match(body.strip()) or CSS_LIKE.search(body) or GLSL.search(body):
                continue
            w = WORDS.search(body)
            # a single word or a capitalised heading drawn as text (ink, a canvas, a sign) counts too
            if not w and re.search(r'\b(?:text|label|title|head|caption)\s*[:(]\s*$|fillText\(\s*$|strokeText\(\s*$', src[max(0, m.start() - 40):m.start()]):
                w = re.search(r'[A-Za-z]{3,}', body)
            if not w:
                continue
            snippet = re.sub(r'\s+', ' ', body.strip())[:80]
            if f'{rel}:{snippet}' in code_ok or any(snippet.startswith(k.split(':', 1)[1]) for k in code_ok if k.startswith(rel + ':')):
                continue
            out.append(('literal', f'{rel}:{ln}', snippet))
        for ln, line in enumerate(lines, 1):
            for pat, why in ENGLISH_PICK:
                if pat.search(line) and f'{rel}:pick:{line.strip()[:80]}' not in code_ok:
                    out.append(('english pick', f'{rel}:{ln}', why + ': ' + line.strip()[:100]))
    return out


# --------------------------------------------------------------------------- report
def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--list', action='store_true')
    ap.add_argument('--json')
    ap.add_argument('--strict', action='store_true')
    ap.add_argument('--only', choices=('text', 'voice', 'code'), action='append')
    a = ap.parse_args()
    allow = load(ALLOW) if ALLOW.exists() else {}
    parts = a.only or ['text', 'voice', 'code']
    texts, where = all_text()
    rep = {}
    if 'text' in parts:
        rep['text'] = text_problems(texts, where, allow)
    if 'voice' in parts:
        rep['voice'] = voice_problems(texts)
    if 'code' in parts:
        rep['code'] = code_problems(allow)
    total = 0
    if 'text' in rep:
        print(f"TEXT: {len(texts['en'])} player-visible keys (i18n, combat, sealed)")
        for l, ps in rep['text'].items():
            by = {}
            for kind, _, src in ps:
                by.setdefault(kind, {}).setdefault(src.split(':')[0], 0)
                by[kind][src.split(':')[0]] += 1
            print(f'  {l}: {len(ps)} problems ' + ', '.join(f'{k} {sum(v.values())} ({", ".join(f"{s} {n}" for s, n in v.items())})' for k, v in by.items()))
            total += len(ps)
    if 'voice' in rep:
        print('VOICE: takes per voiced line (hl is heard in the hi takes)')
        for l, ps in rep['voice'].items():
            by = {}
            for kind, _, why in ps:
                by[f'{kind} ({why})' if why else kind] = by.get(f'{kind} ({why})' if why else kind, 0) + 1
            print(f'  {l}: {len(ps)} problems ' + ', '.join(f'{k} {n}' for k, n in by.items()))
            total += len(ps)
    if 'code' in rep:
        by = {}
        for kind, *_ in rep['code']:
            by[kind] = by.get(kind, 0) + 1
        print(f"CODE: {len(rep['code'])} places " + ', '.join(f'{k} {n}' for k, n in by.items()))
        total += len(rep['code'])
    if a.list:
        for part, v in rep.items():
            items = v.items() if isinstance(v, dict) else [('', v)]
            for l, ps in items:
                for p in ps:
                    # sealed story text is never printed: its keys only
                    print('\t'.join([part, l, *p]))
    if a.json:
        Path(a.json).write_text(json.dumps(rep, ensure_ascii=False, indent=1))
    for k, why in allow.get('pending', {}).items():
        print(f'PENDING (not counted, someone else\'s file): {k}: {why}')
    print(f'TOTAL {total}')
    if a.strict and total:
        sys.exit(1)


if __name__ == '__main__':
    main()
