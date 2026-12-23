"""Exchange proven recipes only. Never use the other edition's wins in selection."""
import itertools

from worker import key, paired
from champions import evaluate_pairs

COMMON = ('common_goldfish','shark','sunfish','swordfish')
EEL = 'electric_eel'
PARTNERS = 4
EEL_SEEDS = 512


def identity(entry):
    # Include the source fish and both goldfish traits. Captions and version
    # numbers can differ even when a recipe has identical combat inputs.
    card=entry['card']
    return key([card[k] for k in ('species','id','size','color','passive','attributes','skill_ids','ultimate_id')]
               +[card.get('tail'),entry.get('shape',''),entry.get('fin','')])


def proposals(peer,rules,archive):
    from formula import unpack
    from server_worker import ENGINES
    other={58:59,59:58}[rules]
    frozen=unpack(peer['roster'])
    if (peer['rules']!=other or peer['engine']!=ENGINES[other][1] or
            frozen['engine']!=peer['engine'] or frozen['series']!=peer['series']):
        raise ValueError('Stale cross-edition source')
    items=[]
    for index,s in enumerate(COMMON):
        ids=peer['pool'][s]
        if len(ids)!=PARTNERS or len(set(ids))!=PARTNERS or ids[0]!=peer['summary'][s]['variant']:
            raise ValueError('Invalid shared finalists')
        for v in ids:
            entry=frozen['bank'][s][str(v)]
            if (entry['card']['species']!=s or entry['card']['rules']!=other or entry['variant']!=v or
                    (v==ids[0] and entry['card']!=peer['summary'][s]['card'])):
                raise ValueError('Shared candidate does not match its origin')
            recipe=entry.get('recipe')
            if recipe is None and entry['source']!='legacy':
                # Catalog rows are common to both signed archives for these
                # four species. Keep the exact submitted skill order.
                origin,*skills=entry['token'].split('/')
                row=archive['rows'].get(origin)
                if row and len(skills)==2 and set(skills)==set(entry['card']['skill_ids']):
                    recipe=dict(row['recipe'],skills=skills)
            if recipe and (recipe['species']!=index or recipe['actions']!=entry['actions']):
                raise ValueError('Shared recipe mismatch')
            items.append((s,v,entry,recipe))
    return items


def admit(lab,peer,archive,bank,old,seq,recent=None):
    """Replay up to sixteen portable recipes on lane zero before freezing the roster."""
    from formula import validate_entry, direction
    if not peer:
        return None
    if not 0<peer['series']<seq:
        raise ValueError('Future shared roster')
    items=proposals(peer,lab.rules,archive)
    # 90 and higher are generated in non-overlapping blocks of 45. Never
    # overwrite a local incumbent, a recent recipe or another visitor's ID.
    reserved={s:set(old[s]) | set(peer['pool'][s]) | set(map(int,bank[s])) |
              set(map(int,(recent or {}).get(s,{}))) for s in COMMON}
    trials=[dict(recipe=r) for _,_,_,r in items if r]
    if trials:
        trials[0]['catalog']=dict(stock=archive['stock'],teams=archive['teams'])
        results=iter(lab.run_engine(trials,script='formula.gd'))
    shared={s:[] for s in COMMON}
    added=0
    for s,v,entry,recipe in items:
        if type(v) is not int or not 0<=v<90+45*(seq-1):
            raise ValueError('Invalid shared variant')
        # Legacy random builds without a portable recipe stay in their own edition.
        if not recipe: continue
        item=next(results)
        if not item or identity(item)!=identity(entry) or item['actions']!=recipe['actions']:
            continue
        validate_entry(lab,COMMON.index(s),item)
        local=next((int(k) for k,x in bank[s].items() if identity(x)==identity(item)),None)
        if local is None:
            local=v
            prior=(recent or {}).get(s,{}).get(str(v))
            if str(v) in bank[s] or (prior and identity(prior)!=identity(item)):
                local=next(n for n in range(89,-1,-1) if n not in reserved[s])
                reserved[s].add(local)
            bank[s][str(local)]=dict(item,variant=local,source='shared',target='',token=entry['token'],
                                     route=direction(item['actions']),recipe=recipe)
            old[s].append(local)
            added+=1
        shared[s].append([v,local])
    # The two screening references are the local and visiting champions when distinct.
    # All admitted challengers also get the full selection round on this engine.
    ready=True
    for s,pairs in shared.items():
        if not pairs or pairs[0][0]!=peer['pool'][s][0]:
            ready=False
        elif old[s] and pairs[0][1]!=old[s][0]:
            visitor=pairs[0][1]
            old[s].remove(visitor)
            old[s].insert(1,visitor)
    # Ship only the seed counts for common pairs to the workers, never peer scores.
    species=COMMON+((EEL,) if peer['rules']==59 else ())
    plan=[]
    if ready:
        for i,(s,t) in enumerate(itertools.combinations(species,2)):
            if t==EEL: continue
            n=peer['matrix'][s][t]['games']
            if n not in (512,1024,1536): raise ValueError('Bad paired sample')
            plan.append([s,t,100000000+peer['series']*100000+(i+1)*1000,n])
    return dict(peer=peer['series'],rules=peer['rules'],shared=shared,added=added,plan=plan)


def schedule(review):
    meta=review.frozen.get('exchange')
    if not meta or not meta['plan']: return []
    jobs=[]
    plan=[list(x) for x in meta['plan']]
    if review.lab.rules==59:
        # Independent of the incumbent selection, daily proof and the other engine.
        for i,s in enumerate(COMMON):
            plan.append([s,EEL,review.start+60000+1000*i,2*EEL_SEEDS])
    def fixed(s):
        v=review.pool[s][0] if s==EEL else meta['shared'][s][0][1]
        return review.card(s,v)
    review.fixed_pairs=[]
    for s,t,first,n in plan:
        a,b=fixed(s),fixed(t)
        seeds=range(first,first+n//2)
        review.fixed_pairs.append((s,t,a,b,seeds))
        jobs.extend(paired(a,b,seeds))
    return jobs


def result(review,data):
    meta=review.frozen.get('exchange')
    if not meta: return None
    pairs=[dict(a=s,b=t,first=seeds.start,games=2*len(seeds),
                rate=round(evaluate_pairs(data,a,b,seeds),6))
           for s,t,a,b,seeds in getattr(review,'fixed_pairs',[])]
    return dict(peer=meta['peer'],rules=meta['rules'],shared=meta['shared'],added=meta['added'],
                games=sum(p['games'] for p in pairs),pairs=pairs)
