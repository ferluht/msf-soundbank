"""Generate golden vectors from the Python reference for the TypeScript port: python3 web/test/gen_golden.py"""
import json, math, os, random, struct, sys, io, wave
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..'))
from wt588 import mdpcm, flashimg

rnd = random.Random(588)
def sig(n, kind):
    if kind == 0: return [max(0, min(4095, int(2048 + 1800 * math.sin(i * 0.05)))) for i in range(n)]
    if kind == 1: return [rnd.randrange(4096) for _ in range(n)]
    if kind == 2: return [4095 if (i // 7) % 2 else 0 for i in range(n)]
    return [2048 + rnd.randrange(-20, 20) for _ in range(n)]

codec = []
for n in [1, 2, 16, 17, 18, 33, 64, 65, 66, 82, 100, 129, 130, 131, 200, 500, 1234, 5000]:
    for kind in range(4):
        pcm = sig(n, kind)
        codec.append({'rate': rnd.choice([8000, 16000, 22050]), 'pcm': pcm,
                      'rec': mdpcm.encode_pcm12(pcm, 8000).hex()})
        codec[-1]['rec'] = mdpcm.encode_pcm12(pcm, codec[-1]['rate']).hex()

wavs = []
for bits, ch in [(16, 1), (16, 2), (8, 1), (8, 2)]:
    n = 300
    b = io.BytesIO(); w = wave.open(b, 'wb'); w.setnchannels(ch); w.setsampwidth(bits // 8); w.setframerate(16000)
    if bits == 16:
        data = struct.pack('<%dh' % (n * ch), *[rnd.randrange(-32768, 32768) for _ in range(n * ch)])
    else:
        data = bytes(rnd.randrange(256) for _ in range(n * ch))
    w.writeframes(data); w.close()
    open('/tmp/_g.wav', 'wb').write(b.getvalue())
    pcm, rate = mdpcm.wav_to_pcm12('/tmp/_g.wav')
    wavs.append({'wav': b.getvalue().hex(), 'pcm': pcm, 'rate': rate})

images = []
recs = [bytes.fromhex(c['rec']) for c in codec if c['rate'] in (8000, 16000)][:12]
for mode in ['key', 'three_line', 'one_line', 'parallel', 'matrix']:
    for dac in (True, False):
        o = flashimg.Options(mode=mode, dac=dac, busy_low=dac, pull_high=not dac,
                             key_types=[(i * 3) % 16 for i in range(24)], key_addrs=[(i * 11) % 230 for i in range(24)])
        addrs = {0: [0], 1: [1, 2, 3], 5: [11], 125: [4], 126: [5, 6], 219: [7, ('silence', 1500)]}
        img = flashimg.build(recs, addrs, o)
        images.append({'mode': mode, 'dac': dac, 'busyLow': dac, 'pullHigh': not dac,
                       'keyTypes': o.key_types, 'keyAddrs': o.key_addrs,
                       'addresses': {str(k): [{'phrase': x} if isinstance(x, int) else {'silenceMs': x[1]} for x in v] for k, v in addrs.items()},
                       'records': [r.hex() for r in recs], 'img': img.hex()})
# full address use + all rates
o = flashimg.Options()
addrs = {a: [a % len(recs)] for a in range(220)}
images.append({'mode': 'key', 'dac': False, 'busyLow': True, 'pullHigh': True,
               'keyTypes': o.key_types, 'keyAddrs': o.key_addrs,
               'addresses': {str(k): [{'phrase': x} for x in v] for k, v in addrs.items()},
               'records': [r.hex() for r in recs], 'img': flashimg.build(recs, addrs, o).hex()})
json.dump({'codec': codec, 'wavs': wavs, 'images': images}, open(os.path.join(os.path.dirname(__file__), 'golden.json'), 'w'))
print(len(codec), 'codec,', len(wavs), 'wav,', len(images), 'images')
