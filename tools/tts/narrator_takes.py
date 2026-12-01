#!/usr/bin/env python3
"""MegaZroN's takes, re-directed (v3e; owner, 2026-11-28: "his voice sounds AI").

What made him sound synthetic (measured with ~/megazron/films/v3e/voice_metrics.py against LibriTTS-R readers):
  - every take was pitch-shifted 2.5 semitones down and time-stretched to 0.84-0.95 after synthesis (rubberband): the
    shift smears the consonants and leaves a phasey, metallic edge, the stretch flattens the rhythm;
  - the "room" was two echoes 23 and 41 ms after the voice (aecho): a comb filter, the tin-can colour of a vocoder;
  - low exaggeration (0.35 to 0.5 x intensity) and cfg 0.5: an even, read-out-loud pitch line;
  - one take kept per line as soon as Whisper could read it.
What this does instead:
  - his depth is in the reference, shifted once (refs/megazron_deep_<en|hi>.wav, from the same synthetic Kokoro blend:
    never a real person), so the model speaks low by itself and nothing is shifted afterwards;
  - more varied delivery from the model itself (cfg 0.4, exaggeration 0.62 to 0.9 by the line's emotion, temperature
    0.85; a first pass at cfg 0.3 / 0.55 read flatter than the old takes: pitch spread 2.3 semitones), no time-stretch;
  - several seeds per line, the take kept by a naturalness score: pitch movement near a human reader's, little warble,
    Whisper's character error rate, and a length cap so the films' clocks hold;
  - post: a 50 Hz high-pass, a gentle de-esser, and a short convolution room matching the set it is said in (the Vault's
    stone, a ferry's wheelhouse deck in the open, a small room in Pune), mixed low; loudness -18 LUFS as before.
Run (heavy): python narrator_takes.py --root <tree with src/i18n and public/audio/vo> --lang en --only 'mz.v3.*'
             --room vault [--seeds 5] [--device cuda] [--maxlen 1.15] [--out DIR] [--publish]
"""
import argparse, json, os, sys, tempfile, fnmatch, warnings
from pathlib import Path
import numpy as np
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import generate_voice as G

ROOMS = {  # rt60 (s), wet level (dB under the dry voice), pre-delay (ms), brightness of the tail (low-pass Hz)
    'vault': (0.95, -21.0, 14, 4200),
    'deck': (0.28, -27.0, 6, 6000),
    'room': (0.38, -23.0, 4, 5000),
}
# (owner 2026-11-28: "MegaZroN is very cool and nonchalant": low, dry, relaxed and conversational, a slight smile in it,
# no booming narrator, no drama. The third pass's 0.62 to 0.9 read as acting; these sit at the model's relaxed end)
EMO = {'dry': 0.45, 'calm': 0.42, 'ominous': 0.48, 'warm': 0.5, 'theatrical': 0.55, 'eerie': 0.42, 'cold': 0.42, 'deadpan': 0.4, 'amused': 0.52}
# (v5, owner: less monotone: the v4 takes moved 2.6 semitones against human readers' 3.4; the target can be raised for a
# pass with MZ_F0_SD, the cool, relaxed manner kept by the exaggeration table above)
HUMAN_F0_SD = float(os.environ.get('MZ_F0_SD', 2.9))   # semitones: LibriTTS-R male readers 3.4 (13 utterances, voice_metrics.py); the old takes 3.05


def deep_ref(lang):
    src = HERE / 'refs' / f"megazron_{'en' if lang == 'en' else 'hi'}.wav"
    dst = HERE / 'refs' / f"megazron_deep_{'en' if lang == 'en' else 'hi'}.wav"
    if not dst.exists():
        G._ff(['-i', str(src), '-af', f"rubberband=pitch={2 ** (-2.5 / 12):.5f}:formant=preserved:pitchq=quality", '-ar', '24000', '-ac', '1', str(dst)])
    return dst


def room_ir(name, sr=G.SR, seed=7):
    rt, wet, pre, lp = ROOMS[name]
    rng = np.random.default_rng(seed)
    n = int(sr * rt * 1.2); t = np.arange(n) / sr
    tail = rng.standard_normal(n) * np.exp(-6.91 * t / rt)
    # a few early reflections, then the diffuse tail
    for d, g in ((pre, 0.5), (pre * 1.7 + 3, 0.35), (pre * 2.6 + 5, 0.25)):
        i = int(d * sr / 1000)
        if i < n: tail[i] += g * 6
    from scipy.signal import butter, lfilter
    b, a = butter(2, lp / (sr / 2)); tail = lfilter(b, a, tail)
    tail[: int(pre * sr / 1000)] = 0
    tail /= np.sqrt((tail ** 2).sum()); tail *= 10 ** (wet / 20)
    ir = np.zeros(n); ir[0] = 1.0; ir += tail
    return ir.astype(np.float32)


def post(y, sr, room):
    """High-pass, de-ess, the set's room, loudness, limiter (no pitch shift, no stretch)."""
    import soundfile as sf, pyloudnorm as pyln
    from scipy.signal import fftconvolve
    y = np.asarray(y, np.float32)
    if sr != G.SR:
        import librosa; y = librosa.resample(y, orig_sr=sr, target_sr=G.SR); sr = G.SR
    y = G._trim(y, sr)
    with tempfile.TemporaryDirectory() as td:
        a, b = Path(td, 'a.wav'), Path(td, 'b.wav')
        sf.write(a, y, sr, subtype='FLOAT')
        G._ff(['-i', str(a), '-af', 'highpass=f=50,deesser=i=0.35:m=0.5:f=0.5', '-c:a', 'pcm_f32le', str(b)])
        y, _ = sf.read(b, dtype='float32')
    y = np.concatenate([y, np.zeros(int(0.5 * sr), np.float32)])
    if room:
        y = fftconvolve(y, room_ir(room, sr))[: len(y)].astype(np.float32)
    y = G._fade(G._trim(y, sr, head_db=-48.0, pad_head=0.02, pad_tail=0.12), sr)
    meter = pyln.Meter(sr, block_size=min(0.4, max(0.1, len(y) / sr - 0.01)))
    try: lufs = meter.integrated_loudness(y.astype(np.float64))
    except Exception: lufs = -30.0
    if not np.isfinite(lufs): lufs = -30.0
    y = y * 10 ** ((G.TARGET_LUFS - lufs) / 20)
    pk = np.abs(y).max()
    if pk > G.PEAK_LIMIT: y = np.tanh(y / pk * 1.2) / np.tanh(1.2) * G.PEAK_LIMIT
    return y


def score(y, sr, cer, maxdur):
    sys.path.insert(0, os.path.expanduser('~/megazron/films/v3e'))
    from voice_metrics import metrics
    import soundfile as sf
    with tempfile.NamedTemporaryFile(suffix='.wav') as f:
        sf.write(f.name, y, sr); m = metrics(f.name)
    if not m: return 99, {}
    s = 1.2 * abs(m['f0_sd'] - HUMAN_F0_SD) + 0.03 * max(0, m['jit'] - 30) + 6 * cer + 0.15 * max(0, m['flat'] - 12)
    # (one man: keep each sentence near his own pitch; the third pass wandered 96 to 120 Hz from line to line)
    s += 0.12 * abs(12 * np.log2(max(m['f0_med'], 40) / 102.0))
    if maxdur and len(y) / sr > maxdur: s += 5 + 4 * (len(y) / sr - maxdur)
    return s, m


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--root', required=True); ap.add_argument('--lang', default='en'); ap.add_argument('--only', action='append', default=[])
    ap.add_argument('--room', default='vault', choices=list(ROOMS) + ['none']); ap.add_argument('--seeds', type=int, default=5)
    ap.add_argument('--device', default='cuda'); ap.add_argument('--maxlen', type=float, default=1.15)
    ap.add_argument('--out', default=''); ap.add_argument('--publish', action='store_true')
    a = ap.parse_args(); warnings.filterwarnings('ignore')
    root = Path(a.root).expanduser(); i18n = root / 'src' / 'i18n'
    voice_map = G.load_json(i18n / 'voice.json'); voices = G.load_json(HERE / 'voices.json')
    tdir = root / 'tools' / 'tts'
    direction = G.load_json(tdir / 'direction.json') if (tdir / 'direction.json').exists() else G.load_json(HERE / 'direction.json')
    lexicon = {k: v for k, v in G.load_json(HERE / 'pronunciations.json').items() if not k.startswith('_')}
    only = [o for s in a.only for o in s.split(',') if o]
    hi = G.load_json(i18n / 'hi.json')
    eng = G.Engine(8, a.device); room = None if a.room == 'none' else a.room
    import soundfile as sf
    report = {}
    for lang in [l for l in a.lang.split(',') if l]:
        jobs = G.build_jobs(lang, voice_map, voices, direction, G.load_json(i18n / f'{lang}.json'), hi, lexicon, only, False)
        vo = root / 'public' / 'audio' / 'vo' / lang
        idx = G.load_json(vo / 'index.json') if (vo / 'index.json').exists() else {}
        out = Path(a.out or vo) / lang if a.out else vo
        out.mkdir(parents=True, exist_ok=True)
        for j in jobs:
            if j['speaker'] != 'megazron': continue
            d = j['dir']
            j = {**j, 'ref': os.environ.get('MZ_REF') or deep_ref(lang).stem, 'cfg': 0.45, 'temperature': 0.8,
                 'exaggeration': round(min(0.6, EMO.get(d['emotion'], 0.45) + 0.1 * (d['intensity'] - 0.4)), 3)}
            old = idx.get(j['key']); maxdur = (old * a.maxlen + 0.3) if (old and a.maxlen) else None
            # sentence by sentence (owner: "slower and more varied"; the old takes got their slowness from a time-stretch):
            # each sentence its own best take, joined with a breath's pause, the room put on the whole line
            import re
            sents = [x.strip() for x in re.split(r'(?<=[.!?\u0964\u06d4])\s+', j['text']) if x.strip()]
            parts, info = [], []
            for si, sent in enumerate(sents):
                js = {**j, 'text': sent}; best = None
                seed0 = int(G.hashlib.sha1(f"{j['key']}#{si}".encode()).hexdigest()[:6], 16)
                for n in range(a.seeds):
                    y, sr = eng.synth(js, seed0 + n)
                    cer = eng.cer(y, sr, js)
                    # (a one-word sentence is often misheard by the reader: a looser bar there)
                    if cer > (0.25 if lang == 'en' else 0.45) + (0.2 if len(sent) < 9 else 0): continue
                    yy = post(y, sr, None); sc, m = score(yy, G.SR, cer, None)
                    # (v4: a sentence take far longer than its text needs is a stall or a dragged tail, never a delivery:
                    # the Hindi "abhi tak ek hi aankh khuli hai" came back at 6.3 s and was kept, so the line ran into the next)
                    if len(yy) / G.SR > 1.35 * (0.6 + len(sent) * (0.075 if lang == 'en' else 0.09)): continue
                    print(f"  {lang} {j['key']}#{si} seed {n} cer {cer:.2f} dur {len(yy) / G.SR:.2f} f0_sd {m.get('f0_sd', 0):.2f} flat {m.get('flat', 0):.1f} score {sc:.2f}", flush=True)
                    if best is None or sc < best[0]: best = (sc, y, sr, cer, n, m)
                if best is None: break
                parts.append(best); info.append({'seed': best[4], 'cer': round(best[3], 3), 'score': round(best[0], 2)})
            if len(parts) != len(sents): print(f"  {lang} {j['key']}: a sentence did not read cleanly; kept the old take", flush=True); continue
            import librosa
            segs = []
            for k, (sc, y, sr, cer, n, m) in enumerate(parts):
                y = np.asarray(y, np.float32)
                if sr != G.SR: y = librosa.resample(y, orig_sr=sr, target_sr=G.SR)
                segs.append(G._trim(y, G.SR, pad_head=0.03, pad_tail=0.06))
            def joined(gap):
                out = []
                for k, y in enumerate(segs):
                    if k: out.append(np.zeros(int(gap[k - 1] * G.SR), np.float32))
                    out.append(y)
                return np.concatenate(out)
            rng = np.random.default_rng(len(j['key']))
            gaps = [0.36 + 0.14 * rng.random() for _ in segs[1:]]  # (unhurried, not slow motion)
            yy = post(joined(gaps), G.SR, room)
            while maxdur and len(yy) / G.SR > maxdur and gaps and max(gaps) > 0.28:
                gaps = [max(0.28, g - 0.08) for g in gaps]; yy = post(joined(gaps), G.SR, room)
            s, m = score(yy, G.SR, max(p[3] for p in parts), None); cer = max(p[3] for p in parts); n = [p[4] for p in parts]
            post_s = 0.25 + float(d.get('post', 0.3))
            yy = np.concatenate([np.zeros(int(d.get('pre', 0) * G.SR), np.float32), yy, np.zeros(int(post_s * G.SR), np.float32)])
            with tempfile.TemporaryDirectory() as td:
                w = Path(td, 'o.wav'); sf.write(w, yy, G.SR, subtype='FLOAT')
                G.opus(w, out / f"{j['key']}.ogg")
            dur = round(len(yy) / G.SR, 2); idx[j['key']] = dur
            report[f"{lang}.{j['key']}"] = {'dur': dur, 'old': old, 'cer': round(cer, 3), 'seed': n, 'score': round(s, 2), **{k: round(v, 2) for k, v in m.items() if isinstance(v, float)}}
            print(f"  KEPT {lang} {j['key']} seed {n} {dur:.2f}s (old {old})", flush=True)
        if a.publish or not a.out:
            json.dump(dict(sorted(idx.items())), open(out / 'index.json', 'w'), ensure_ascii=False, indent=0, separators=(',', ':'))
            # generate_voice.py leaves these keys alone (its cache still holds the old takes and would put them back)
            kp = root / 'tools' / 'tts' / 'narrator_keys.json'
            keys = set(json.load(open(kp))) if kp.exists() else set()
            keys |= {r.split('.', 1)[1] for r in report if r.startswith(lang + '.')}
            if kp.parent.exists(): json.dump(sorted(keys), open(kp, 'w'), indent=0)
    rp = Path(os.path.expanduser('~/megazron/films/v3e/voice')); rp.mkdir(parents=True, exist_ok=True)
    json.dump(report, open(rp / f"takes_{root.name}_{'_'.join(a.lang.split(','))}.json", 'w'), indent=1)


if __name__ == '__main__':
    main()
