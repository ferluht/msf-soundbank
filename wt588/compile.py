"""Compile a WT VoiceChip project (.winproj + WAVs) or a simple spec into a WT588D flash image.

    python3 -m wt588.compile project.winproj out.bin
    python3 -m wt588.compile --wav 00:a.wav --wav 01:b.wav,c.wav out.bin
"""
import argparse
import glob
import os
import sys

if __package__ in (None, ''):
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import flashimg, mdpcm, winproj  # noqa: E401
else:
    from . import flashimg, mdpcm, winproj


def _stub(event_threshold):
    return flashimg.STUB_SILENCE_EVENT if (event_threshold is not None and event_threshold <= 40) \
        else flashimg.STUB_SILENCE


def compile_wavs(wav_paths, addresses, opts=flashimg.OPTIONS_CROSSOVER, event_threshold=None):
    """wav_paths: phrase WAVs in import order; addresses: {addr: [phrase indices]}."""
    records = [mdpcm.encode_wav(p, event_threshold=event_threshold) for p in wav_paths]
    return flashimg.build(records, addresses, opts, _stub(event_threshold))


def _find_wav(proj_path, item, search_dirs=()):
    """WT_App keeps a copy of every imported WAV in <project>.sound/; fall back to extra search
    dirs, then the stored (Windows) path."""
    for root in (os.path.dirname(os.path.abspath(proj_path)),) + tuple(search_dirs):
        hits = glob.glob(os.path.join(root, '**', item['name']), recursive=True)
        if hits:
            return hits[0]
    p = item['path'].replace('\\', '/')
    if os.path.exists(p):
        return p
    raise FileNotFoundError(item['name'])


def compile_winproj(path, event_threshold=None, search_dirs=()):
    p = winproj.parse(open(path, 'rb').read())
    flash_index = 0
    if os.path.exists(path + 'flash'):
        flash_index = winproj.parse_flash(open(path + 'flash', 'rb').read())
    opts = flashimg.Options.from_coptions(p['options'], p['key_types'], p['key_addrs'], flash_index)
    names = [x['name'] for x in p['phrases']]
    wavs = [_find_wav(path, x, search_dirs) for x in p['phrases']]
    addresses = {}
    for a, items in p['addresses'].items():
        addresses[a] = [names.index(x['name']) if x['kind'] == 1 else ('silence', x['dur_ms'])
                        for x in items]
    return compile_wavs(wavs, addresses, opts, event_threshold)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('project', nargs='?', help='.winproj file')
    ap.add_argument('out', help='output .bin')
    ap.add_argument('--wav', action='append', default=[],
                    help='ADDR:file.wav[,file2.wav...] (hex address, 0-based); phrases are imported in order')
    ap.add_argument('--search', action='append', default=[], help='extra directory to look for WAVs')
    g = ap.add_argument_group('chip options (for --wav builds; a .winproj carries its own)')
    g.add_argument('--mode', default='key', choices=[m for m in flashimg.MODES if m != 'extended'],
                   help='control mode (default: key)')
    g.add_argument('--output', default='pwm', choices=['pwm', 'dac'], help='sound output (default: pwm)')
    g.add_argument('--busy', default='low', choices=['low', 'high'], help='BUSY pin active level')
    g.add_argument('--no-pull-high', action='store_true', help='disable the pull-high resistor option')
    g.add_argument('--flash', type=int, default=32, choices=flashimg.FLASH_MBIT, help='flash size, Mbit')
    g.add_argument('--key', action='append', default=[], metavar='N:TYPE:ADDR',
                   help='key N (1-24) -> trigger TYPE (index or name, e.g. "edge retrigger") playing ADDR (hex)')
    g.add_argument('--windows-defaults', action='store_true',
                   help='three_line + dac: the settings of the images already proven on hardware')
    ap.add_argument('--wine-quirk', action='store_true',
                    help="reproduce WT_App's heap-dependent segmentation as seen under Wine (threshold 0x10008)")
    args = ap.parse_intermixed_args()
    thr = mdpcm.WINE_GARBAGE if args.wine_quirk else None
    if args.project:
        img = compile_winproj(args.project, thr, search_dirs=args.search)
    else:
        wavs, addresses = [], {}
        for spec in args.wav:
            a, files = spec.split(':', 1)
            for f in files.split(','):
                addresses.setdefault(int(a, 16), []).append(len(wavs))
                wavs.append(f)
        kt, ka = [1] * 24, list(range(24))
        for spec in args.key:
            n, t, a = spec.split(':')
            kt[int(n) - 1] = int(t) if t.isdigit() else flashimg.TRIGGER_TYPES.index(t.lower())
            ka[int(n) - 1] = int(a, 16)
        if args.windows_defaults:
            args.mode, args.output = 'three_line', 'dac'
        opts = flashimg.Options(mode=args.mode, dac=args.output == 'dac', busy_low=args.busy == 'low',
                                pull_high=not args.no_pull_high, key_types=kt, key_addrs=ka,
                                flash_mbit=args.flash)
        img = compile_wavs(wavs, addresses, opts, event_threshold=thr)
    open(args.out, 'wb').write(img)
    print('wrote %s (%d bytes)' % (args.out, len(img)))


if __name__ == '__main__':
    main()
