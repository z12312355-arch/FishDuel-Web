"""Four short-lived Godot processes at most. No production requests or rating calls."""
import os
import subprocess as sp
import sys
import tempfile
import time
import json
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
from study import ROOT, TIDE24, engine_for, Comparison, manifest, reference, require
from worker import encoded, digest
from private_exchange import open_referee
from report import report

PLAN = ROOT/'active.json'


def reduced_guard(directory):
    # The guard reduction is a compile-time constant. Only the disposable,
    # verified referee copy in RUNNER_TEMP is varied. Never modify the cache.
    import struct
    import hashlib
    raw = (directory/'engine.pck').read_bytes()
    require(digest(raw) == TIDE24)
    base, index = struct.unpack_from('<QQ', raw, 24)
    pos = index + 4
    for _ in range(struct.unpack_from('<I',raw,index)[0]):
        width, = struct.unpack_from('<I', raw, pos)
        pos += 4
        path = raw[pos:pos+width].rstrip(b'\0')
        pos += width
        offset, size, check, flags = struct.unpack_from('<QQ16sI', raw, pos)
        if path == b'scripts/config/battle_config.gd':
            start = base + offset
            config = raw[start:start+size]
            old = b'const PUFFER_GUARD_REDUCTION := 0.35'
            require(not flags and config.count(old) == 1 and hashlib.md5(config).digest() == check)
            config = config.replace(old, b'const PUFFER_GUARD_REDUCTION := 0.25')
            variant = bytearray(raw)
            variant[start:start+size] = config
            variant[pos+16:pos+32] = hashlib.md5(config).digest()
            require(digest(variant) == '8e9d0d1303cc6fa08103a83089756bc8fdd0527a9faee5c3d47dcbb5d33309e1')
            (directory/'guard25.pck').write_bytes(variant)
            return
        pos += 36
    raise ValueError('Missing guard configuration')


def names(source):
    if source['kind'] == 'experiment':
        return [f"comparison-{source['run']}-{source['attempt']}"]
    prefix = f"lab-{source['run']}-{source['attempt']}-60-"
    return [prefix+'roster']+([prefix+'part-1-'+str(i) for i in range(10)]
                             if source['kind'] == 'duration-v3' else [])


def download(plan, directory):
    src = plan['source']
    require(os.environ['GITHUB_REPOSITORY'] == 'z12312355-arch/FishDuel-Web')
    ids = names(src)
    for n in range(3):
        dest = directory/f'source-{n}'
        command = ['gh', 'run', 'download', str(src['run']), '-R', os.environ['GITHUB_REPOSITORY'],
                   '--dir', str(dest)] + [x for name in ids for x in ('--name', name)]
        try:
            sp.run(command, stdin=sp.DEVNULL, capture_output=True, timeout=130, check=True)
            for name in ids:
                folder = dest/name if len(ids)>1 or (dest/name).is_dir() else dest
                f = folder/('bundle.bin' if name.startswith('comparison-') else 'segment.bin')
                require(f.is_file() and not f.is_symlink() and 0 < f.stat().st_size <= 4000000)
                (directory/(name+'.sealed')).write_bytes(f.read_bytes())
            return
        except (OSError, ValueError, sp.SubprocessError):
            if n == 2:
                raise RuntimeError('Pinned input artifact unavailable') from None
            time.sleep(8*(n+1))


def archive(mode, name, data):
    return sp.run(['node', str(ROOT/'archive.cjs'), mode, name], input=data, capture_output=True,
                  timeout=20, check=True).stdout


def prepare(plan, directory):
    src = plan['source']
    records = {}
    for name in names(src):
        item = json.loads(archive('open', name, (directory/(name+'.sealed')).read_bytes()))
        label = 'experiment' if name.startswith('comparison-') else name.split('-60-')[-1]
        records[label] = item
    panel, baseline = reference(plan, records)
    c = Comparison(plan, panel, baseline)
    open_referee(directory/'engine.pck', engine_for(plan))
    (directory/'task.json').write_text(encoded([plan, panel, baseline]), encoding='utf-8')
    print('Validated reference and paired seeds. New games:', c.new,
          'Reused:', c.count*len(c.settings)-c.new, flush=True)


def execute(jobs, directory):
    reduction = jobs[0]['params'].get('guard_reduction',35)
    require(reduction in (25,35) and all(j['params'].get('guard_reduction',35)==reduction for j in jobs))
    pack = 'guard25.pck' if reduction == 25 else 'engine.pck'
    with tempfile.TemporaryDirectory(dir=directory) as folder:
        wd = Path(folder)
        inp, output = wd/'jobs.json', wd/'scores.jsonl'
        inp.write_text(encoded(jobs), encoding='utf-8')
        cmd = [os.environ['LAB_GODOT'], '--headless', '--audio-driver', 'Dummy', '--path', str(wd),
               '--main-pack', str(directory/pack), '--log-file', str(wd/'engine.log'),
               '-s', str(ROOT/'replay.gd'), '--', str(inp), str(output)]
        env = {k:v for k,v in os.environ.items() if k.upper() in ('PATH','WINDIR','SYSTEMROOT')}
        env.update({k:folder for k in ['HOME','APPDATA','LOCALAPPDATA','XDG_DATA_HOME','TMP','TEMP','TMPDIR']})
        for attempt in range(2):
            try:
                output.unlink(missing_ok=True)
                result = sp.run(cmd, cwd=wd, stdin=sp.DEVNULL, capture_output=True,
                                env=env, timeout=240, check=True)
                require(b'SCRIPT ERROR' not in result.stdout+result.stderr)
                rows = [json.loads(x) for x in output.read_bytes().splitlines()]
                require(len(rows)==len(jobs))
                return rows
            except (OSError, ValueError, sp.SubprocessError):
                if attempt:
                    raise RuntimeError('Failed isolated replay batch') from None


def simulate(plan, directory):
    require('LAB_PRIVATE_KEY' not in os.environ and 'GH_TOKEN' not in os.environ)
    require(digest((directory/'engine.pck').read_bytes()) == engine_for(plan))
    archived, panel, baseline = json.loads((directory/'task.json').read_bytes())
    require(plan == archived)
    c = Comparison(plan, panel, baseline)
    if any('guard_reduction' in v for v in c.settings.values()):
        reduced_guard(directory)
    with ThreadPoolExecutor(max_workers=min(4, os.cpu_count() or 1)) as pool:
        data = c.run(lambda batches: pool.map(lambda batch: execute(batch, directory), batches))
    data.update(run=int(os.environ['GITHUB_RUN_ID']), attempt=int(os.environ['GITHUB_RUN_ATTEMPT']))
    text = report(data)
    require(len(text) > 250)
    (directory/'report.md').write_bytes(text.encode('utf-8'))
    data['report'] = text
    (directory/'bundle.json').write_text(encoded(data), encoding='utf-8')


def finalize(plan, directory):
    run, attempt = int(os.environ['GITHUB_RUN_ID']), int(os.environ['GITHUB_RUN_ATTEMPT'])
    label = f'comparison-{run}-{attempt}'
    raw = (directory/'bundle.json').read_bytes()
    data = json.loads(raw)
    require(data['id']==plan['id'] and data['run']==run and data['attempt']==attempt)
    require(data['report'].encode() == (directory/'report.md').read_bytes())
    sealed = archive('seal', label, raw)
    require(archive('open', label, sealed)==raw)
    dest = directory/'publish'
    dest.mkdir()
    # A report-only recipient does not get the workspace secret or the fish cards.
    sp.run(['openssl','cms','-encrypt','-binary','-aes-256-gcm','-in',str(directory/'report.md'),
            '-outform','DER','-out',str(dest/'report.cms'),'-recip',str(ROOT/'reader.pem'),
            '-keyopt','rsa_padding_mode:oaep','-keyopt','rsa_oaep_md:sha256'],
           check=True, capture_output=True, timeout=20)
    require((dest/'report.cms').stat().st_size > len(data['report'].encode()))
    (dest/'bundle.bin').write_bytes(sealed)
    print('Verified encrypted report. No player data or rating changes.')


if __name__ == '__main__':
    step = sys.argv[1]
    folder = Path(os.environ['RUNNER_TEMP']).resolve()/'lab-comparison'
    os.umask(0o077)
    folder.mkdir(exist_ok=True)
    try:
        plan = manifest(PLAN)
        {'download':download, 'prepare':prepare, 'simulate':simulate,
         'finalize':finalize}[step](plan, folder)
        if step == 'download':
            with open(os.environ['GITHUB_OUTPUT'], 'a', encoding='utf-8') as f:
                print('referee=' + engine_for(plan), file=f)
    except Exception as exc:
        print('Stopped without publishing partial results.', step, type(exc).__name__, flush=True)
        sys.exit(1)
