"""One server-selected, paired comparison. No access to the ranking pool or cache."""
from concurrent.futures import ThreadPoolExecutor
from time import monotonic
from math import isfinite
from worker import EditionClosed, key
from private_exchange import LANES

SEEDS = 256
SECONDS = 240
FIELDS = ('guard guard_hit guard_water move move_hit basic_hit basic_dmg move_dmg ult ult_hit '
          'ult_dmg counter_dmg dot_dmg applied received water water_dmg incoming_ult blocked').split()


def schedule(lab,seq,source):
    if (lab.rules!=60 or lab.edition!='trial-c' or len(lab.species)!=6 or source['version']!=1
            or source['anchor']>=seq or not 1<=seq<=19999):
        raise ValueError('Wrong review')
    roster=source['lineup']
    group=lab.species[-1]
    subjects=[roster[group],source['alternative']]
    if set(roster)!=set(lab.species) or subjects[0]['variant']==subjects[1]['variant']:
        raise ValueError('Wrong roster')
    for s,e in list(roster.items())+[(group,subjects[1])]:
        if (e['card']['species']!=s or e['card']['rules']!=60 or type(e['variant']) is not int
                or len(e['card']['skill_ids'])!=2 or s=='common_goldfish' and not e.get('look')):
            raise ValueError('Wrong card')
    # Separate from screening, independent validation and the record-holder block.
    start=100000000+seq*100000+90000
    return subjects,start,key([lab.sha,source,seq,SEEDS])


def partition(lab,seq,source,lane):
    subjects,start,plan=schedule(lab,seq,source)
    if lane not in range(LANES):raise ValueError('Wrong lane')
    jobs=[]
    for i,s in enumerate(lab.species[:-1]):
        peer=source['lineup'][s]['card']
        for j in range(lane,SEEDS,LANES):
            for item in subjects:
                card=item['card']
                seed=start+i*SEEDS+j
                jobs.extend([dict(home=card,away=peer,side=0,seed=seed),
                             dict(home=peer,away=card,side=1,seed=seed)])
    stop=monotonic()+SECONDS
    def run(chunk):
        left=stop-monotonic()
        if left<=0:raise TimeoutError('Probe deadline')
        rows=lab.run_engine(chunk,script='pair_probe.gd',budget=left)
        if len(rows)!=len(chunk):raise ValueError('Truncated batch')
        for x,req in zip(rows,chunk):
            if x['side']!=req['side'] or x['seed']!=req['seed'] or x['winner'] not in (-1,0,1):
                raise ValueError('Misordered batch')
        return rows
    with ThreadPoolExecutor(max_workers=min(4,lab.workers)) as pool:
        rows=iter([x for part in pool.map(run,[jobs[k:k+36] for k in range(0,len(jobs),36)]) for x in part])
    results=[]
    for s in lab.species[:-1]:
        hist=[0]*25
        totals=[[0.0]*len(FIELDS) for _ in subjects]
        draws=[0,0]
        for j in range(lane,SEEDS,LANES):
            score=[0,0]
            for k in range(2):
                for side in (0,1):
                    row=next(rows)
                    if row['winner']==-1:draws[k]+=1
                    score[k]+=1 if row['winner']==-1 else 2*int(row['winner']==side)
                    for p,name in enumerate(FIELDS): totals[k][p]+=row['stats'][name]
            hist[5*score[0]+score[1]]+=1
        results.append([hist,totals,draws])
    return dict(plan=plan,lane=lane,results=results)


def collect(lab,seq,source,parts):
    subjects,start,plan=schedule(lab,seq,source)
    if len(parts)!=LANES:raise ValueError('Missing lanes')
    for i,p in enumerate(parts):
        if p['plan']!=plan or p['lane']!=i or len(p['results'])!=5:raise ValueError('Mixed lanes')
    duels={}
    for j,s in enumerate(lab.species[:-1]):
        hist=[0]*25
        totals=[[0.0]*len(FIELDS) for _ in subjects]
        draws=[0,0]
        for i,p in enumerate(parts):
            h,t,d=p['results'][j]
            n=len(range(i,SEEDS,LANES))
            if (len(h)!=25 or sum(h)!=n or any(type(x)!=int or x<0 for x in h)
                    or len(t)!=2 or len(d)!=2 or any(type(x)!=int or not 0<=x<=2*n for x in d)):
                raise ValueError('Missing comparison')
            hist=[x+y for x,y in zip(hist,h)]
            for k in range(2):
                if len(t[k])!=len(FIELDS) or any(not isfinite(x) or x<0 for x in t[k]):
                    raise ValueError('Bad metrics')
                totals[k]=[x+y for x,y in zip(totals[k],t[k])]
                draws[k]+=d[k]
        points=[sum(n*(i//5) for i,n in enumerate(hist)),sum(n*(i%5) for i,n in enumerate(hist))]
        if any((p-d)%2 or p<d or p+d>4*SEEDS for p,d in zip(points,draws)):
            raise ValueError('Inconsistent scores')
        duels[s]=dict(variant=source['lineup'][s]['variant'],paired=hist,half_points=points,
                      draws=draws,totals=[[round(v,3) for v in t] for t in totals])
    return dict(version=1,series=seq,anchor=source['anchor'],plan=plan,start=start,seeds=SEEDS,
                variants=[e['variant'] for e in subjects],games=20*SEEDS,fields=FIELDS,duels=duels)


def run_optional(lab,seq,source,lane):
    try:
        return partition(lab,seq,source,lane)
    except EditionClosed:
        raise
    except Exception as exc:
        print('Optional paired batch skipped',lane,type(exc).__name__,flush=True)
        return None


def finish(lab,seq,source,relay,report):
    try:
        result=collect(lab,seq,source,relay.study_parts)
    except Exception as exc:
        print('Incomplete paired comparison skipped',type(exc).__name__,flush=True)
        return
    report['pair_probe']=result
    print('Paired comparison complete',result['games'],flush=True)
