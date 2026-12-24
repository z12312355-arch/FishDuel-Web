"""One paired offline panel per referee, carried only by the existing private relay."""
from concurrent.futures import ThreadPoolExecutor
import time

from worker import EditionClosed, key

VERSION = 'natural-bite-v1'
ARMS = [100, 105, 110]
LANES = 10
BATCH = 10
LIMIT = 750
# Only opaque tags for verified choices. No private fish, outcomes or referee
# files are shipped with these scripts. Only the previous lab inputs are read.
PINNED = {58: '0ec0f013ee39397caf1984985dc6b92b1cf42e1965b62ac82a30e55ac0911f34', 59: '9021374df790fd653bc224871ab75fbfbe275823c90f11a2a1b7491f388e9c15'}
PANEL = {'shark': ['f8c2bfc6126d0439616ca55c', '1dcb7ef9992a79adb8364914', '0b88b1da0d9ced8165cf7b26', 'ab2de733478788086c4cb8a3'], 'swordfish': ['e27c0970570381daebad3ba8', '85c8af229c92f984c69c1f69', '319515b37a9360c20a404566'], 'common_goldfish': ['8bf0f6637d44586a949f926b', '7df460d06741b2cd17e9816e', '6a9bd32d7cf35bb19e17759a'], 'sunfish': ['b1252b77c5118b3e6f1afd52', 'e6afb21f870337614ab29a37'], 'electric_eel': ['82607910f2bde6a5b44dff5f', '197cdfa06f5f5db865d6ff9d'], 'backup': ['e5868127826c91a0b56f4ed6']}


def signature(e):
    c = e['card']
    return key([c[k] for k in ('species','id','size','color','attributes','skill_ids','ultimate_id')]
               + [c.get('tail'),e.get('shape',''),e.get('fin','')])[:24]


def panel(lab,seq,cache,verified,bank):
    entries = list(verified.values())
    for source in (cache.get('recent',{}),bank):
        for group in source.values():
            entries.extend(group.values())
    lookup = {signature(x): x for x in entries if x.get('source')!='legacy'}
    cards = {}
    tags = {}
    for s in lab.species:
        tags[s] = list(PANEL[s])
        if s=='shark' and tags[s][2] not in lookup:
            # Both are verified large sharks with the same technique pair and ultimate.
            tags[s][2] = PANEL['backup'][0]
        cards[s] = []
        for token in tags[s]:
            c = lookup[token]['card']
            if c['species']!=s or c['rules']!=lab.rules or len(c['skill_ids'])!=2:
                raise ValueError('Invalid study entry')
            cards[s].append(dict(c,affection=c.get('affection',0)))
    if [c['ultimate_id'] for c in cards['swordfish']] != ['flash_thrust','flash_thrust','sea_split']:
        raise ValueError('Wrong swordfish panel')
    return dict(version=VERSION,engine=lab.sha,rules=lab.rules,series=seq,tags=tags,cards=cards)


def prepare(lab,seq,cache,verified,bank):
    if PINNED.get(lab.rules)!=lab.sha:
        return None,None
    mark = cache.get('bite_trial') or {}
    if mark.get('version')!=VERSION:
        mark = dict(version=VERSION,attempts=0)
    if mark.get('done') or mark['attempts']>=2:
        return mark,None
    mark = dict(mark,attempts=mark['attempts']+1)
    try:
        return mark,panel(lab,seq,cache,verified,bank)
    except Exception as exc:
        print('Bite panel unavailable',type(exc).__name__,flush=True)
        return mark,None


def cells(p):
    for i in range(4):
        for species in ('swordfish','common_goldfish','sunfish','electric_eel'):
            if species not in p['cards']:
                continue
            for j in range(len(PANEL[species])):
                # The recurrent flash opponent has four times as many seeds.
                yield i,species,j,200 if (species,j)==('swordfish',0) else 50


def design(p,lane):
    # Use common seeds across editions for the same fixed configurations.
    for i,s,j,n in cells(p):
        base = 730000000 + int(key([VERSION,PANEL['shark'][i],PANEL[s][j]])[:10],16) % 900000 * 1000
        for k in range(lane,n,LANES):
            yield dict(a=p['cards']['shark'][i],b=p['cards'][s][j],seed=base+k)


def execute(lab,p,lane):
    if (lane not in range(LANES) or p['version']!=VERSION or p['rules']!=lab.rules or
            p['engine']!=lab.sha or PINNED[lab.rules]!=lab.sha):
        raise ValueError('Invalid trial identity')
    jobs = list(design(p,lane))
    deadline = time.monotonic()+LIMIT
    def play(batch):
        left = deadline-time.monotonic()
        if left<=0:
            raise TimeoutError('Study deadline')
        return lab.run_engine(batch,script='bite_trial.gd',budget=left)
    with ThreadPoolExecutor(max_workers=lab.workers) as pool:
        batches = [jobs[i:i+BATCH] for i in range(0,len(jobs),BATCH)]
        results = [x for batch in pool.map(play,batches) for x in batch]
    if len(results)!=len(jobs):
        raise ValueError('Missing mirrored trial')
    return dict(lane=lane,panel=key(p),results=results)


def run_optional(lab,p,lane):
    try:
        return execute(lab,p,lane)
    except EditionClosed:
        raise
    except Exception as exc:
        print('Bite partition withheld',lane,type(exc).__name__,flush=True)
        return None


def scores(rows):
    # Each mirrored seed is one statistical unit, not two independent games.
    if len(rows)!=2 or any(len(x)!=4 or any(type(w)!=int or w not in (-1,0,1)
                            for w in x[:3]) or type(x[3])!=int or x[3] not in (0,1)
                            or (not x[3] and len(set(x[:3]))!=1) for x in rows):
        raise ValueError('Damaged observation')
    return [sum(1 if row[i]==-1 else 2*int(row[i]==seat) for seat,row in enumerate(rows))
            for i in range(3)]


def summarize(p,parts):
    token = key(p)
    if len(parts)!=LANES or any(not part or part['panel']!=token or part['lane']!=i
                               for i,part in enumerate(parts)):
        raise ValueError('Mismatched study inputs')
    streams = [iter(x['results']) for x in parts]
    stats = []
    for i,s,j,n in cells(p):
        total = [0,0,0]
        squared = [0,0,0]
        touches = 0
        for k in range(n):
            rows = next(streams[k%LANES])
            vals = scores(rows)
            touches += rows[0][3]+rows[1][3]
            for a in range(3):
                total[a] += vals[a]
            for a,(lo,hi) in enumerate(((0,1),(0,2),(1,2))):
                squared[a] += (vals[hi]-vals[lo])**2
        stats.append([i,s,j,n,total,squared,touches])
    if any(list(x) for x in streams) or not sum(x[6] for x in stats):
        raise ValueError('Unverified study')
    return dict(version=VERSION,series=p['series'],rules=p['rules'],panel=token,tags=p['tags'],
                arms=ARMS,groups=stats,games=sum(x[3] for x in stats)*2*len(ARMS))


def finish(p,exchange,report):
    from formula import unpack,pack
    try:
        roster = unpack(exchange.frozen['roster'])
        if roster.pop('bite_trial')!=p:
            raise ValueError('Study roster changed')
        exchange.frozen['roster'] = pack(roster)
        stats = summarize(p,exchange.study_parts)
        state = unpack(exchange.frozen['cache'])
        state['bite_trial']['done'] = p['series']
        payload = pack(state)
        if len(payload)>1800000:
            raise ValueError('Bite result too large')
        exchange.frozen['cache'] = payload
        report['bite_trial'] = stats
        print('Paired offline bite panel verified',stats['games'],flush=True)
    except Exception as exc:
        print('Bite study withheld',type(exc).__name__,flush=True)
