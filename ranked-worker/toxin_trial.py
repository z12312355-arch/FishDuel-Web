"""A bounded, private comparison. The official review never consumes these outcomes."""
from concurrent.futures import ThreadPoolExecutor
from time import monotonic
from private_exchange import LANES, read_inputs
from worker import EditionClosed, key

ENGINE='2e878c037ffeb2a35c66e59eff22aa32f388cc345ec1666b0a9955da1194e652'
PINS=(
    'fdb4dc5f1ff788fbaa5291230fbf6eaa7b4b8dbfa1dc8c6aec61727217a69693',
    '594b1c2f15ebc291674b9bf831b75d3c08b15c82261aaeed57054b42e6ac0d4f',
    '3bec59b50a781f68ba359298901086e4a1599f85356b24ec21cd2c141e67c478',
    '3eaaf7dc8bb86c1257a1b2ae8b526bbe73296796e5a4c0878e25a6557f7e9776',
    '311050a20b4b50b1cb75c4721c1cc932a874a553b0a255938a14d217f813d7fa',
    'e4ca800f7739cb80709ccedda7e993b8d5af04106e1831f3b7ccf502f2e1e361',
    '8c57f7e12af6a4acfc2ae2c2a535224a71e43cdc99d6fadc804c4fbe60835ccd',
)
# Panel hashes identify two verified subjects and the same five frozen rivals.
VERSION=1
FOUR_VERSION=2
DURATION_VERSION=3
DURATION_ARMS=[[2,6],[3,5],[3,6]]
DURATION_FIRST=14
DURATION_LAST=19
ANCHOR=4
START=1765100000
SEEDS=128
BASE=3
EXTRA=4
FIELDS='points draws stacks ticks damage_cents consumed beak_hits'.split()
TIDE_FIELDS='tide_casts poisoned_casts tide_hits one_layer two_layers bonus_ko bonus_blocked expired_hits'.split()
DURATION_FIELDS=['double_games','capped_games','capped_attempts']


def eligible(lab,seq):
    return (lab.rules==60 and lab.edition=='trial-c' and lab.sha==ENGINE and len(lab.species)==6
            and (3<=seq<=8 or DURATION_FIRST<=seq<=DURATION_LAST))


def prepare(lab,seq,cache,verified,state):
    for name in ('toxin_done','toxin_four_done','toxin_duration_done'):
        if cache.get(name):state[name]=cache[name]
    if cache.get('toxin_duration_done'):return
    if not eligible(lab,seq):return
    duration=seq>=DURATION_FIRST
    if duration:
        if cache.get('toxin_four_done')!=5:return
    elif cache.get('toxin_four_done'):return
    followup=seq>ANCHOR
    if followup and cache.get('toxin_done')!=ANCHOR:return
    if not followup and cache.get('toxin_done'):return
    try:
        source=cache
        if duration:
            # Same engine, same coordinator. Read only the pinned second review.
            # Never merge its cache, variant IDs or statistics into the live bank.
            from formula import unpack
            prior=read_inputs(ENGINE,'.lab-sealed/duration-reference.bin')
            if not prior:return
            source=unpack(prior[1])
            if source['engine']!=ENGINE:return
            verified=source['verified']
        pool={key(e['card']):e['card'] for e in verified.values()}
        for recent in source.get('recent',{}).values():
            pool.update({key(e['card']):e['card'] for e in recent.values()})
        if duration:
            return dict(version=DURATION_VERSION,series=seq,cards=[pool[k] for k in PINS],
                        arms=DURATION_ARMS,tide=10)
        return dict(version=FOUR_VERSION if followup else VERSION,series=seq,cards=[pool[k] for k in PINS])
    except Exception:
        print('Optional panel unavailable',flush=True)


def validate(lab,seq,p):
    expected=DURATION_VERSION if seq>=DURATION_FIRST else (FOUR_VERSION if seq>ANCHOR else VERSION)
    if not eligible(lab,seq) or p['series']!=seq or p['version']!=expected:
        raise ValueError('Wrong review')
    if expected==DURATION_VERSION and (p.get('arms')!=DURATION_ARMS or p.get('tide')!=10):
        raise ValueError('Unexpected duration arms')
    cards=p['cards']
    if (tuple(map(key,cards))!=PINS or [c['species'] for c in cards]!=[lab.species[-1]]*2+list(lab.species[:-1])
            or any(c['rules']!=60 or len(c['skill_ids'])!=2 for c in cards)):
        raise ValueError('Wrong panel')
    return key([ENGINE,p,START,SEEDS])


def offsets(lane):
    if lane not in range(LANES):raise ValueError('Bad lane')
    for k in range(2):
        for i in range(5):
            for j in range(lane,SEEDS,LANES):
                for side in (0,1):
                    yield k,i,START+(k*5+i)*SEEDS+j,side


def partition(lab,seq,p,lane,power):
    plan=validate(lab,seq,p)
    if p['version']==FOUR_VERSION and power!=EXTRA:raise ValueError('Only the missing arm may run')
    if power not in (BASE,EXTRA):raise ValueError('Invalid step')
    cards=[dict(c,affection=c.get('affection',0)) for c in p['cards']]
    durations=(DURATION_ARMS[:2] if power==BASE else DURATION_ARMS[2:]) if p['version']==DURATION_VERSION else []
    jobs=[]
    for k,i,seed,side in offsets(lane):
        a,b=cards[k],cards[i+2]
        jobs.append(dict(home=b if side else a,away=a if side else b,seed=seed,side=side,power=power,
                         tide_details=p['version']==FOUR_VERSION,durations=durations))
    end=monotonic()+(240 if power==BASE else 150)
    def run(batch):
        remaining=end-monotonic()
        if remaining<=0:raise TimeoutError()
        results=lab.run_engine(batch,script='toxin_trial.gd',budget=remaining)
        if len(results)!=len(batch):raise ValueError('Incomplete comparisons')
        return results
    with ThreadPoolExecutor(max_workers=min(4,lab.workers)) as pool:
        rows=[r for block in pool.map(run,[jobs[i:i+16] for i in range(0,len(jobs),16)]) for r in block]
    return dict(plan=plan,lane=lane,rows=rows)


def scores(row,side,k,power,details=False,seconds=3):
    extended=seconds!=3
    if len(row)!=6+int(details)*len(TIDE_FIELDS)+int(extended)*len(DURATION_FIELDS) or any(type(v)!=int for v in row):raise ValueError('Bad counters')
    win,stacks,ticks,cents,consumed,beak=row[:6]
    if (win not in (-1,0,1) or min(row[1:])<0 or ticks>seconds*stacks or consumed>stacks
            or cents>ticks*power*100 or (k==0 and (consumed or beak))):
        raise ValueError('Invalid events')
    if details:
        casts,poisoned,hits,one,two,ko,blocked,expired=row[6:14]
        if extended and (row[14]>1 or stacks<2*row[14] or (two and not row[14])):
            raise ValueError('Inconsistent two-layer indicator')
        if extended and (row[15]>row[14] or row[15]!=int(row[16]>0)):
            raise ValueError('Inconsistent cap counters')
        if ((k==0 and any(row[6:14])) or hits>casts or poisoned>casts or
                one+two+expired>hits or expired>poisoned or ko+blocked>one+two or
                not one+two-ko-blocked<=consumed<=one+2*two-ko-blocked):
            raise ValueError('Inconsistent Tide counters')
    return [1 if win<0 else 2*int(win==side),int(win<0),*row[1:]]


def collect(lab,seq,p,parts,power):
    plan=validate(lab,seq,p)
    if len(parts)!=LANES or power not in (BASE,EXTRA):raise ValueError('Invalid comparison')
    duration=p['version']==DURATION_VERSION
    arms=([(2,3),(3,3)] if power==BASE else [(4,3)])
    if duration:arms=DURATION_ARMS[:2] if power==BASE else DURATION_ARMS[2:]
    details=duration or p['version']==FOUR_VERSION
    width=len(FIELDS)+int(details)*len(TIDE_FIELDS)+int(duration)*len(DURATION_FIELDS)
    groups=[{s:dict(totals=[[0]*width for _ in arms],pairs=[[0]*len(arms) for _ in range(SEEDS)])
             for s in lab.species[:-1]} for _ in range(2)]
    for lane,part in enumerate(parts):
        requests=list(offsets(lane))
        if not part or part['lane']!=lane or part['plan']!=plan or len(part['rows'])!=len(requests):
            raise ValueError('Incomplete lanes')
        for (k,i,seed,side),r in zip(requests,part['rows']):
            if len(r)!=4 or r[:3]!=[seed,side,power] or len(r[3])!=len(arms):
                raise ValueError('Unpaired results')
            group=groups[k][lab.species[i]]
            for index,(arm,seconds) in enumerate(arms):
                metrics=scores(r[3][index],side,k,arm,details,seconds)
                group['pairs'][(seed-START)%SEEDS][index]+=metrics[0]
                group['totals'][index]=[a+b for a,b in zip(group['totals'][index],metrics)]
    return groups


def needs_extra(groups):
    # Equal mirror counts: 2 half-points per match. Strictly below 40% for both builds.
    return all(5*sum(cell['totals'][1][0] for cell in panel.values()) < 2*(5*2*SEEDS*2)
               for panel in groups)


def optional(lab,seq,p,lane,parts=None):
    try:
        if p['version']==FOUR_VERSION:
            if parts is None:return partition(lab,seq,p,lane,EXTRA)
            return
        if parts is None:return partition(lab,seq,p,lane,BASE)
        primary=collect(lab,seq,p,parts,BASE)
        if p['version']==DURATION_VERSION or needs_extra(primary):return partition(lab,seq,p,lane,EXTRA)
    except EditionClosed:raise
    except Exception as exc:
        print('Optional comparison skipped',lane,type(exc).__name__,flush=True)


def finish(lab,seq,p,relay,report):
    from formula import pack,unpack
    try:
        roster=unpack(relay.frozen['roster'])
        if roster.pop('toxin_trial')!=p:raise ValueError('Changed roster')
        relay.frozen['roster']=pack(roster)
        followup=p['version']==FOUR_VERSION
        duration=p['version']==DURATION_VERSION
        groups=collect(lab,seq,p,relay.toxin_parts,EXTRA if followup else BASE)
        powers=[EXTRA] if followup else [2,3]
        if duration or (not followup and needs_extra(groups)):
            optional_groups=collect(lab,seq,p,relay.stronger_parts,EXTRA)
            powers.append(EXTRA)
            for primary,extra in zip(groups,optional_groups):
                for s,cell in primary.items():
                    cell['totals']+=extra[s]['totals']
                    for row,more in zip(cell['pairs'],extra[s]['pairs']):row.extend(more)
        for panel in groups:
            for cell in panel.values():cell['pairs']=pack(cell['pairs'])
        state=unpack(relay.frozen['cache'])
        metadata={}
        if duration:
            if state.get('toxin_done')!=4 or state.get('toxin_four_done')!=5 or state.get('toxin_duration_done'):
                raise ValueError('Unverified starting panel')
            original=dict(version=FOUR_VERSION,series=5,cards=p['cards'])
            metadata=dict(anchor=5,anchor_plan=validate(lab,5,original),arms=DURATION_ARMS,tide=10)
            powers=[pair[0] for pair in DURATION_ARMS]
            state['toxin_duration_done']=seq
        elif followup:
            if state.get('toxin_done')!=ANCHOR or state.get('toxin_four_done'):
                raise ValueError('Missing original review or duplicate extension')
            # The old record stays immutable. Cross-check this fingerprint before joining seed pairs.
            original=dict(version=VERSION,series=ANCHOR,cards=p['cards'])
            metadata=dict(anchor=ANCHOR,anchor_plan=validate(lab,ANCHOR,original))
            state['toxin_four_done']=seq
        else:
            state['toxin_done']=seq
        updated=pack(state)
        if len(updated)>1800000:raise ValueError('Oversize')
        relay.toxin_cache=updated
        fields=FIELDS+TIDE_FIELDS if followup else FIELDS
        if duration:fields=FIELDS+TIDE_FIELDS+DURATION_FIELDS
        report['toxin_trial']=dict(version=p['version'],plan=validate(lab,seq,p),series=seq,fields=fields,
            powers=powers,seeds=SEEDS,start=START,panels=groups,games=SEEDS*20*len(powers),**metadata)
    except Exception as exc:
        print('Optional comparison withheld',type(exc).__name__,flush=True)
