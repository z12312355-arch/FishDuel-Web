"""Independent, bounded rematches of confirmed prior leaders. Never enter Lab.play."""
from concurrent.futures import ThreadPoolExecutor
from itertools import combinations
from time import monotonic

from worker import EditionClosed, key, paired
from private_exchange import LANES

ROSTER = ('common_goldfish','shark','sunfish','swordfish','electric_eel')
EDITIONS = {58:'0.5.6',59:'0.6.0',60:'trial-c'}
SEEDS = 64
BUDGET = 105


def schedule(lab, seq, lineup):
    if lab.edition != EDITIONS.get(lab.rules) or not 1 <= seq <= 19999:
        raise ValueError('Invalid benchmark edition')
    # The non-public sixth identity comes only from the verified trial state.
    species = tuple(lab.species)
    if len(species)!=lab.rules-54 or species[:5]!=ROSTER[:len(species)] or len(set(species))!=len(species):
        raise ValueError('Invalid edition species')
    if set(lineup)!=set(species):
        raise ValueError('Invalid benchmark roster')
    for s in species:
        entry = lineup[s]
        card = entry['card']
        if (card['rules']!=lab.rules or card['species']!=s or
                not 0 < entry['series'] < seq or type(entry['variant']) is not int or
                not 0 <= entry['rate'] <= 1 or len(card['skill_ids'])!=2 or
                (s=='common_goldfish' and not entry['look'])):
            raise ValueError('Unverified prior champion')
    # Separate from screening, confirmation and cross-edition seeds (offsets < 65000).
    start = 100000000 + seq*100000 + 80000
    lineup_id = key([[s,lineup[s]['card'],lineup[s]['look']] for s in species])
    return list(combinations(species,2)),start,lineup_id,key([lab.sha,seq,lineup,SEEDS])


def partition(lab, seq, lineup, lane):
    pairs,start,_,plan = schedule(lab,seq,lineup)
    if lane not in range(LANES):
        raise ValueError('Invalid lane')
    jobs = []
    for i,(s,t) in enumerate(pairs):
        seeds = range(start+i*SEEDS+lane,start+(i+1)*SEEDS,LANES)
        jobs.extend(dict(home=a,away=b,seed=n)
                    for a,b,n in paired(lineup[s]['card'],lineup[t]['card'],seeds))
    stop = monotonic()+BUDGET
    def play(batch):
        left = stop-monotonic()
        if left<=0: raise TimeoutError('Benchmark deadline')
        rows=lab.run_engine(batch,budget=left)
        if len(rows)!=len(batch): raise ValueError('Missing battle')
        return [x['winner'] for x in rows]
    # The same process limit and private referee as the main lab, in a separate batch.
    with ThreadPoolExecutor(max_workers=min(4,lab.workers)) as pool:
        results=[x for chunk in pool.map(play,[jobs[i:i+36] for i in range(0,len(jobs),36)]) for x in chunk]
    return dict(plan=plan,lane=lane,results=results)


def collect(lab, seq, lineup, parts):
    pairs,start,signature,plan = schedule(lab,seq,lineup)
    if len(parts)!=LANES: raise ValueError('Incomplete benchmark')
    totals=[0]*len(pairs)
    for i,p in enumerate(parts):
        rows=p['results']
        width=2*len(range(i,SEEDS,LANES))
        if (p['plan']!=plan or p['lane']!=i or len(rows)!=len(pairs)*width or
                any(type(v) is not int or v not in (-1,0,1) for v in rows)):
            raise ValueError('Mismatched benchmark partition')
        # Each win is two half-points, each draw one. Home alternates every bout.
        for j,winner in enumerate(rows):
            totals[j//width] += 1 if winner==-1 else 2*int(winner==j%2)
    games=2*SEEDS
    points={s:0 for s in lineup}
    for (s,t),total in zip(pairs,totals):
        points[s]+=total
        points[t]+=games*2-total
    return dict(version=1,series=seq,lineup=lineup,signature=signature,
                first_seed=start,per_pair=games,games=len(pairs)*games,
                per_species=(len(lineup)-1)*games,half_points=points)


def run_optional(lab,seq,lineup,lane):
    try:
        return partition(lab,seq,lineup,lane)
    except EditionClosed:
        raise
    except Exception as exc:
        print('Optional rematch omitted',lane,type(exc).__name__,flush=True)
        return None


def finish(lab,seq,lineup,exchange,report):
    try:
        report['benchmark']=collect(lab,seq,lineup,exchange.benchmark_parts)
        print('Independent rematches',report['benchmark']['games'],flush=True)
    except Exception as exc:
        print('Incomplete rematches omitted',type(exc).__name__,flush=True)
