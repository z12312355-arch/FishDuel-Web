"""One private, paired coordination study per pinned edition. No ranked writes."""
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
import itertools
import math
import random
import time

from worker import EditionClosed, key

VERSION='size-only-v1'
PINNED={58:'ca5608e344c223c59bffdf015fd10f0f887ce375d2a98848b7e0ba0ed7850730',
        59:'01906d2a77e4ddbfa43825e547baffec732c6abda985079ddaa1268426f51d31'}
BANDS=('小型','偏小','普通','偏大','大型')
ARMS=('current','3','5','7')
SHARK='shark'
BLOCKS=60
LANES=10
BATCH=10
MAX_SECONDS=750
DRAWS=3000
MAX_ATTEMPTS=2


def panel(lab,seq,verified,bank):
    """Draw existing whole cards, never synthesize another size or skill set."""
    pools=defaultdict(lambda:defaultdict(dict))
    entries=itertools.chain(verified.values(),*(b.values() for b in bank.values()))
    for entry in entries:
        if entry.get('source')=='legacy':continue
        c=entry['card']
        s=c['species']
        if c['rules']!=lab.rules or s not in lab.species:
            raise ValueError('Wrong study pack')
        i=BANDS.index(c['body'])
        if s==SHARK and (i<2 or c['size']<1.30):continue
        identity=key([c['id'],c['size'],c.get('tail'),c['color'],c['attributes'],c['ultimate_id']])
        pools[s,i][identity][key(c['skill_ids'])]=dict(c,affection=c.get('affection',0))
    # Sample a fish first and a verified skill pair second to keep highly
    # flexible fish from receiving extra weight. The resulting panel is sealed.
    rng=random.Random(key([VERSION,lab.sha,seq,'panel']))
    grid={}
    stock={}
    for s in lab.species:
        grid[s]=[[] for _ in BANDS]
        stock[s]=[0]*5
        for i in range(2 if s==SHARK else 0,5):
            options=pools[s,i]
            stock[s][i]=len(options)
            if len(options)<3:raise ValueError('Sparse size panel')
            # Independent draws with replacement. Share the same focal fish
            # across rival species within a block, then resample complete blocks.
            ids=sorted(options)
            for _ in range(BLOCKS):
                moves=options[rng.choice(ids)]
                grid[s][i].append(moves[rng.choice(sorted(moves))])
    return dict(version=VERSION,series=seq,rules=lab.rules,engine=lab.sha,
                species=lab.species,stock=stock,grid=grid)


def prepare(lab,seq,cache,verified,bank):
    state=cache.get('size_trial') or {}
    if lab.sha!=PINNED.get(lab.rules):return state,None
    if state.get('version')!=VERSION:state=dict(version=VERSION,attempts=0)
    if state.get('done') or state['attempts']>=MAX_ATTEMPTS:return state,None
    mark=dict(state,attempts=state['attempts']+1)
    try:
        return mark,panel(lab,seq,verified,bank)
    except Exception as exc:
        print('Size panel withheld:',type(exc).__name__,flush=True)
        return mark,None


def design(p):
    # Five bins per species except sharks, which have only the upper three.
    # Each legal pairing of sizes appears equally often per species pair.
    rng=random.Random(key([VERSION,p['engine'],p['series'],'orders']))
    for pair,(s,t) in enumerate(itertools.combinations(p['species'],2)):
        if s==SHARK:s,t=t,s
        low=2 if t==SHARK else 0
        width=5-low
        shifts=list(range(width))*(BLOCKS//width)
        rng.shuffle(shifts)
        for b,shift in enumerate(shifts):
            for i in range(5):
                j=low+(i+shift)%width
                idx=(pair*BLOCKS+b)*5+i
                yield idx,b,s,i,t,j


def execute(lab,p,lane):
    if (p['engine']!=lab.sha or p['rules']!=lab.rules or p['version']!=VERSION
            or p['species']!=lab.species or lane not in range(LANES)):
        raise ValueError('Unpinned panel')
    jobs=[]
    for idx,b,s,i,t,j in design(p):
        if b%LANES!=lane:continue
        seed=100000000+p['series']*100000+72000+idx
        jobs.append(dict(a=p['grid'][s][i][b],b=p['grid'][t][j][b],seed=seed))
    # Use the existing process limit and direct offline subprocesses. These
    # outcomes never enter the SQLite cache, league metrics or selection.
    deadline=time.monotonic()+MAX_SECONDS
    def play(batch):
        left=deadline-time.monotonic()
        if left<=0:raise TimeoutError('Size budget exhausted')
        return lab.run_engine(batch,script='size_trial.gd',budget=left)
    batches=[jobs[k:k+BATCH] for k in range(0,len(jobs),BATCH)]
    with ThreadPoolExecutor(max_workers=lab.workers) as pool:
        data=[x for batch in pool.map(play,batches) for x in batch]
    if len(data)!=len(jobs):raise ValueError('Size observations missing')
    return dict(lane=lane,panel=key(p),results=data)


def paired_scores(outcome):
    if (not isinstance(outcome,list) or len(outcome)!=2 or
        any(not isinstance(row,list) or len(row)!=4 or any(type(w)!=int or w not in (-1,0,1)
            for w in row) for row in outcome)):
        raise ValueError('Missing mirrored arm')
    return [((.5 if a==-1 else int(a==0))+(.5 if b==-1 else int(b==1)))/2
            for a,b in zip(*outcome)]


def reduce_parts(p,parts):
    token=key(p)
    if len(parts)!=LANES or any(not part or part['lane']!=n or part['panel']!=token
                               for n,part in enumerate(parts)):
        raise ValueError('Inconsistent size panel')
    inputs=[iter(part['results']) for part in parts]
    # Block rows store one denominator and four score totals for each body size.
    blocks=[[[0.]*5 for _ in BANDS] for _ in range(BLOCKS)]
    common=[[0.]*5 for _ in BANDS]
    counts=Counter()
    observed=0
    for _,block,s,i,t,j in design(p):
        vals=paired_scores(next(inputs[block%LANES]))
        for species,k,wins in ((s,i,vals),(t,j,[1-v for v in vals])):
            counts[species,k]+=2
            # Sharks receive 5/3 as many matches per eligible size. Correct
            # this to give every eligible species the same weight per bin.
            weight=3 if species==SHARK else 5
            for column,value in enumerate([1]+wins):
                blocks[block][k][column]+=weight*value
                if species!=SHARK:common[k][column]+=value
        observed+=1
    if any(list(stream) for stream in inputs):raise ValueError('Extra observation')
    for s in p['species']:
        for i in range(5):
            expected=2*BLOCKS*(len(p['species'])-1)
            if s==SHARK:expected=0 if i<2 else expected*5//3
            if counts[s,i]!=expected:raise ValueError('Unequal support')
    return blocks,common,[sum(counts[s,i] for s in p['species']) for i in range(5)],observed

def rates(table):
    return [[row[col]/row[0] for row in table] for col in range(1,5)]


def all_rates(blocks):
    return rates([[sum(cell) for cell in zip(*bucket)] for bucket in zip(*blocks)])


def gaps(rows):
    return [max(row)-min(row) for row in rows]


def summarize(p,parts):
    blocks,common,counts,observed=reduce_parts(p,parts)
    base=all_rates(blocks)
    matched=rates(common)
    widths=gaps(base)
    # All arms use the same fish, opponents, seeds and seat swaps. Resample
    # panels together, never treat the two sides as independent observations.
    rng=random.Random(key([VERSION,p['series'],'resample']))
    draws=[gaps(all_rates(rng.choices(blocks,k=BLOCKS))) for _ in range(DRAWS)]
    def interval(i,j):
        delta=sorted(v[i]-v[j] for v in draws)
        return [round(delta[k],6) for k in (int(DRAWS*.025),int(DRAWS*.975)-1)]
    arms={}
    for i,label in enumerate(ARMS):
        arms[label]=dict(rates=[round(v,6) for v in base[i]],gap=round(widths[i],6),
            common=[round(v,6) for v in matched[i]],common_gap=round(gaps(matched)[i],6),
            gap_minus={k:interval(i,j) for j,k in enumerate(ARMS) if i!=j})
    best=min(widths[1:])
    return dict(version=VERSION,series=p['series'],rules=p['rules'],panel=key(p),bands=BANDS,
        populations=p['stock'],blocks=BLOCKS,observations=counts,games=8*observed,
        per_arm=2*observed,parity_checks=2*math.ceil(observed/LANES/BATCH)*LANES,
        arms=arms,leaders=[ARMS[i] for i in range(1,4) if abs(widths[i]-best)<1e-10])


def run_optional(lab,study,lane):
    try:
        item=execute(lab,study,lane)
        print('Size trial partition complete.',lane,len(item['results']),flush=True)
        return item
    except EditionClosed:
        raise
    except Exception as exc:
        print('Size trial partition withheld:',lane,type(exc).__name__,flush=True)
        return None


def finish(study,exchange,report):
    """A failed optional panel must not invalidate the standard tournament."""
    from formula import unpack,pack
    try:
        # The temporary draw goes to the encrypted relay only, not into the
        # site's accepted roster. The original tournament inputs remain intact.
        roster=unpack(exchange.frozen['roster'])
        if roster.pop('size_trial')!=study:raise ValueError('Panel changed')
        exchange.frozen['roster']=pack(roster)
        result=summarize(study,exchange.study_parts)
        cache=unpack(exchange.frozen['cache'])
        cache['size_trial']['done']=study['series']
        encoded=pack(cache)
        if len(encoded)>1800000:raise ValueError('Oversized size marker')
        exchange.frozen['cache']=encoded
        report['size_trial']=result
        print('Size trial complete.',result['games'],'offline games',flush=True)
    except Exception as exc:
        print('Size trial result withheld:',type(exc).__name__,flush=True)
