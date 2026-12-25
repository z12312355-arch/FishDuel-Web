"""Private one-off replay experiment. Only verified cards, never the match cache."""
from concurrent.futures import ThreadPoolExecutor
from time import monotonic
from private_exchange import LANES
from worker import EditionClosed, key

ENGINE='14f68406a4c66e38405440b23ce49e4d2795690f0cd83253152189d04b046ac9'
# The same focal card, opponents in roster order, and seed blocks as the
# reference comparison. Bind every field, including the appearance of card 1.
PINS=(
    'a15c19a44bbb0541f6bae1e25bcb239bdf691e861a3815585c0687a4bcdfa8ee',
    'e4a14be4a8f30fd8681039c1c3e0ffe40b8c25c8d1534b13142fc59b7e3aedbd',
    '9bf1160b226cb1bc3d095ed74b05b78edbab546a417743e1d81a3842d68b53ee',
    '8aaf5412ddd330121a76cf24dfcc8eb3867f2d3a6b94337b84591bdc19560520',
    'e4ca800f7739cb80709ccedda7e993b8d5af04106e1831f3b7ccf502f2e1e361',
    '8c57f7e12af6a4acfc2ae2c2a535224a71e43cdc99d6fadc804c4fbe60835ccd',
)
VERSION=1
START=101190000
SEEDS=256
BUDGET=240
FIELDS='points draws casts hits reach arc evaded roll unresolved'.split()


def eligible(lab,seq):
    return (lab.rules==60 and lab.sha==ENGINE and lab.edition=='trial-c'
            and len(lab.species)==6 and 12<=seq<=15)


def prepare(lab,seq,cache,verified,state):
    if not eligible(lab,seq):return
    if cache.get('contact_done'):
        state['contact_done']=cache['contact_done']
        return
    try:
        pool={key(x['card']):x['card'] for x in verified.values()}
        cards=[pool[pin] for pin in PINS]
        return dict(version=VERSION,series=seq,cards=cards)
    except (ValueError,TypeError,KeyError):
        print('Optional reference panel unavailable',flush=True)


def validate(lab,seq,p):
    if not eligible(lab,seq) or p['series']!=seq or p['version']!=VERSION:
        raise ValueError('Invalid trial')
    cards=p['cards']
    if (tuple(map(key,cards))!=PINS or any(c['rules']!=60 or len(c['skill_ids'])!=2 for c in cards)
            or [c['species'] for c in cards]!=[lab.species[-1],*lab.species[:-1]]):
        raise ValueError('Wrong contact panel')
    return key([ENGINE,p,START,SEEDS])


def offsets(lane):
    if lane not in range(LANES):raise ValueError('Bad lane')
    for i in range(5):
        for j in range(lane,SEEDS,LANES):
            for side in (0,1):
                yield i,START+i*SEEDS+j,side


def partition(lab,seq,p,lane):
    plan=validate(lab,seq,p)
    cards=[dict(c,affection=c.get('affection',0)) for c in p['cards']]
    jobs=[]
    for i,seed,side in offsets(lane):
        a,b=cards[0],cards[i+1]
        jobs.append(dict(home=b if side else a,away=a if side else b,seed=seed,side=side))
    deadline=monotonic()+BUDGET
    def run(batch):
        remaining=deadline-monotonic()
        if remaining<=0:raise TimeoutError()
        rows=lab.run_engine(batch,script='contact_trial.gd',budget=remaining)
        if len(rows)!=len(batch):raise ValueError('Missing comparisons')
        return rows
    with ThreadPoolExecutor(max_workers=min(lab.workers,4)) as pool:
        rows=[row for block in pool.map(run,[jobs[i:i+18] for i in range(0,len(jobs),18)]) for row in block]
    return dict(plan=plan,lane=lane,rows=rows)


def scores(row,side):
    if (len(row)!=7 or any(type(x)!=int for x in row) or row[0] not in (-1,0,1)
            or min(row[1:])<0 or sum(row[2:])>row[1]):
        raise ValueError('Invalid contact metrics')
    points=1 if row[0]<0 else 2*int(row[0]==side)
    return [points,int(row[0]<0),*row[1:],row[1]-sum(row[2:])]


def collect(lab,seq,p,parts):
    from formula import pack
    plan=validate(lab,seq,p)
    if len(parts)!=LANES:raise ValueError('Incomplete trial')
    sets={s:dict(totals=[[0]*len(FIELDS) for _ in range(2)],early=0,early_hits=0,
                 pairs=[[0]*6 for _ in range(SEEDS)]) for s in lab.species[:-1]}
    for lane,part in enumerate(parts):
        requests=list(offsets(lane))
        if part['plan']!=plan or part['lane']!=lane or len(part['rows'])!=len(requests):
            raise ValueError('Mixed trial')
        for (i,seed,side),row in zip(requests,part['rows']):
            if len(row)!=6 or row[:2]!=[seed,side]:raise ValueError('Unpaired game')
            a,b=[scores(arm,side) for arm in row[2:4]]
            early,hits=row[4:]
            if (type(early)!=int or type(hits)!=int or not 0<=hits<=early<=b[2]
                    or hits>b[3] or early-hits>b[6]+b[7] or (not early and a!=b)):
                raise ValueError('Invalid contact counters')
            group=sets[lab.species[i]]
            group['early']+=early
            group['early_hits']+=hits
            group['totals']=[[x+y for x,y in zip(old,new)] for old,new in zip(group['totals'],(a,b))]
            bucket=group['pairs'][(seed-START)%SEEDS]
            for k,v in enumerate([a[0],a[2],a[3],b[0],b[2],b[3]]):bucket[k]+=v
    for group in sets.values():
        group['pairs']=pack(group['pairs'])
    return dict(version=VERSION,series=seq,start=START,seeds=SEEDS,plan=plan,fields=FIELDS,
                games=SEEDS*20,duels=sets)


def optional(lab,seq,p,lane):
    try:return partition(lab,seq,p,lane)
    except EditionClosed:raise
    except Exception as exc:
        print('Optional contact panel skipped',lane,type(exc).__name__,flush=True)
        return None


def finish(lab,seq,p,relay,report):
    from formula import pack,unpack
    try:
        frozen=unpack(relay.frozen['roster'])
        if frozen.pop('contact_trial')!=p:raise ValueError('Panel changed')
        relay.frozen['roster']=pack(frozen)
        result=collect(lab,seq,p,relay.study_parts)
        state=unpack(relay.frozen['cache'])
        state['contact_done']=seq
        updated=pack(state)
        if len(updated)>1800000:raise ValueError('Oversize')
        # The exchange adds the completion marker and report atomically,
        # and discards both first if the ordinary transfer needs the space.
        relay.contact_cache=updated
        report['contact_trial']=result
    except Exception as exc:
        print('Incomplete contact panel withheld',type(exc).__name__,flush=True)
