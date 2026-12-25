"""Constrained proposals, verified witnesses and a separate fixed-size confirmation.
Only lane zero reads the recipe archive. No variant is eligible for ranked games here.
"""
import base64
import collections
import itertools
import json
import math
import random
import time
import zlib

from champions import Tournament, distinct, estimate, evaluate_pairs, incumbents
from worker import encoded, key, digest, paired, rate
import shared_pool
import size_trial
import bite_trial

ARCHIVE = {60:'9b8451466c0022dc3b316e324eca077e8ba3fb32f57b7768c8a0216b1ada98db',
           58:'66c818f9cc66bea4dab4fdf40de10256d88324cebef59823aee987c05cf3aa52',
           59:'21f1ffbc39cd5c6ce84584da0729c63d8f06efe1575d6fd9168fe7784f8be874'}
BUILDS = 45
QUOTAS = (18, 14, 13)
MAX_GAIN = 3.9 * 1.74 * 1.045 * 2
EPS = .0005
BASE = [[50]*4, [70,60,40,30], [40,90,25,45], [60,30,80,30], [30,40,50,80]]


def possible(species, birth, stats, turns=None):
    """Necessary conditions, not a guarantee. Allocate at most 12 actions and
    four growth multipliers with sum 4, each between .65 and 1.35.
    An optimistic relaxation allows the best teachers and a double each time.
    """
    if len(birth)!=4 or len(stats)!=4 or sum(birth)!=200:
        return False
    if any(abs(b-x)>5 or not math.isfinite(v) or v>120+EPS or v+EPS<b
           for b,x,v in zip(birth,BASE[species],stats)):
        return False
    costs={0:0.}
    for i,(v,b) in enumerate(zip(stats,birth)):
        delta=max(0,v-b-EPS)
        nxt={}
        for used,cost in costs.items():
            limit=12-used if turns is None else min(12-used,turns.count(i))
            for n in range(math.ceil(delta/(MAX_GAIN*1.35)),limit+1):
                m=max(.65,delta/(MAX_GAIN*n)) if n else .65
                if m>1.35+EPS or cost+m>4+EPS:continue
                k=used+n
                nxt[k]=min(nxt.get(k,math.inf),cost+m)
        costs=nxt
    return bool(costs)


def pack(obj):
    return base64.b64encode(zlib.compress(encoded(obj).encode(),6)).decode()


def unpack(blob,signature=None):
    dec=zlib.decompressobj()
    raw=dec.decompress(base64.b64decode(blob,validate=True),18000000)
    if not dec.eof or dec.unused_data or signature and digest(raw)!=signature:
        raise ValueError('Wrong recipe archive')
    return json.loads(raw)


def fingerprint(entry):
    c=entry['card']
    return key([c[x] for x in ('rules','species','attributes','size','color','ultimate_id','skill_ids')]
               +[entry.get('shape',''),entry.get('fin','')])


def validate_entry(lab,index,item):
    c=item['card']
    if (c['rules']!=lab.rules or c['species']!=lab.species[index] or len(set(c['skill_ids']))!=2
            or len(item['actions'])!=12 or len(set(item['partners']))!=5 or
            not possible(index,item['birth'],[100*x for x in c['attributes']],item['actions'])):
        raise ValueError('Invalid growth witness')


def direction(actions):
    major=max(range(4),key=actions.count)
    return major+1 if actions.count(major)>=5 else 0


def choices(archive):
    """Build direct combinations from known stat vectors and selectable moves.
    Ordinal position in the original sample gives no priority to an ability.
    """
    result=collections.defaultdict(list)
    seen=set()
    rejected=0
    for ident,row in archive['rows'].items():
        rec=row['recipe']
        i=rec['species']
        if not possible(i,row['birth'],row['stat'],rec['actions']):
            rejected+=1
            continue
        for pair in itertools.combinations(sorted(set(row['pool'])),2):
            best=row['best'] and set(pair)==set(rec['skills'])
            ids=rec['skills'] if best else list(pair)
            sig=key([i,row['size'],row['stat'],row['passive'],row['ult'],pair,
                     (row['shape'],row['fin']) if not i else None])
            if sig in seen and not best:continue
            seen.add(sig)
            token=ident+'/'+'/'.join(ids)
            tags=['moves:'+','.join(pair),'passive:'+row['passive'],'ult:'+row['ult'],
                  'size:'+str(min(5,int((row['size']-1)*10))),'team:'+str(rec['team']),
                  'route:'+str(direction(rec['actions']))]+['skill:'+a for a in pair]
            if i==0:tags.append('look:'+row['shape']+row['fin'])
            result[i].append(dict(token=token,origin=ident,skills=ids,best=best,tags=tags,
                                  stat=row['stat'],size=row['size'],sig=sig))
    return result,rejected


def distance(spec,entry):
    c=entry['card']
    return (sum(abs(a-100*b) for a,b in zip(spec['stat'],c['attributes']))/100
            +abs(spec['size']-c['size'])+.25*len(set(spec['skills'])-set(c['skill_ids'])))


def propose(pool,counts,archive,rng,champ,targets,seq,index):
    """Coverage, local variants and specialists selected against specific opponents."""
    avail=pool[:]
    rng.shuffle(avail)
    picked=[]
    seen=collections.Counter()
    def take(items,fn,kind,target=''):
        if not items:raise ValueError('Insufficient candidates')
        p=max(items,key=fn)
        avail.remove(p)
        r=dict(archive['rows'][p['origin']]['recipe'],skills=p['skills'])
        picked.append(dict(token=p['token'],recipe=r,kind=kind,tags=p['tags'],target=target,origin=p['origin']))
        seen.update(p['tags'])
    def variety(p):
        return (int(p['best']),sum((9 if t.startswith('look:') else 4 if t.startswith('moves:') else 1)
                /((1+seen[t])**2*(1+counts.get(t,0))**.4) for t in p['tags']),
                -counts.get(p['token'],0))
    # Every goldfish phenotype in every tournament, not just across rounds.
    if index==0:
        for look in sorted({p['tags'][-1] for p in avail}):
            take([p for p in avail if p['tags'][-1]==look],variety,'cover')
    while len(picked)<QUOTAS[0]:
        take(avail,variety,'cover')
    # In addition to the direct catalog, introduce real, reproducible new
    # mixed training routes with alternate partners and independent run seeds.
    freq=collections.Counter({t[6:]:v for t,v in counts.items() if t.startswith('skill:')})
    for j in range(QUOTAS[1]+5):
        p=rng.choice(sorted(avail,key=lambda x:distance(x,champ) if champ else -sum(x['stat']))[:35])
        if j%3==0:p=rng.choice(avail)
        r=dict(archive['rows'][p['origin']]['recipe'])
        positions=[x for x,a in enumerate(r['actions']) if a>=0]
        main=max(range(4),key=r['actions'].count)
        second=rng.choice([i for i in range(4) if i!=main])
        actions=r['actions'][:]
        if j%3==1:
            for x in positions:actions[x]=main
        elif j%3==2:
            for x in rng.sample(positions,len(positions)//2):actions[x]=second
        else:
            for x in rng.sample(positions,min(len(positions),2)):actions[x]=rng.randrange(4)
        # Construct a feasible target, then verify how close the actual roll gets.
        birth=archive['rows'][p['origin']]['birth']
        target=[min(120,b+actions.count(i)*(6.5 if i==main else 5.5)) for i,b in enumerate(birth)]
        if not possible(index,birth,target,actions):continue
        team=(main if j%3==1 else (seq+j)%5-1)
        priority=sorted({t for x in pool for t in x['skills']},key=lambda x:(freq[x],x))
        if j%2 and champ:priority=champ['card']['skill_ids']+priority
        r.update(actions=actions,team=team,run=rng.randrange(1,2147483647),priority=priority)
        picked.append(dict(token='new/'+key(r),recipe=r,kind='evolve',target='',goal=target))
    for j in range(QUOTAS[2]):
        opponent,anchor=targets[j%len(targets)]
        def against(p):
            # Prefer configurations close to a proven counter but rotate fresh alternatives.
            diversity=sum(1/(1+seen[t]) for t in p['tags'])
            return diversity-(distance(p,anchor) if anchor else 0)-.5*counts.get(p['token'],0)
        take(avail,against,'counter',opponent)
    if index==0:
        for look in sorted({p['tags'][-1] for p in avail}):
            take([p for p in avail if p['tags'][-1]==look],variety,'reserve')
    for _ in range(12):
        take(avail,variety,'reserve')
    return picked


def matches_recipe(index,entry,proposal,row):
    # The referee stores these two skills in catalog order.
    c=entry['card']
    return (all(abs(a*100-b)<=.002 for a,b in zip(c['attributes'],row['stat']))
            and c['ultimate_id']==row['ult']
            and set(c['skill_ids'])==set(proposal['recipe']['skills'])
            and (index!=0 or (entry['shape'],entry['fin'])==(row['shape'],row['fin'])))


def prepare(lab,state,source):
    if lab.rules==60 and source.get('peer') is not None:
        raise ValueError('Trial must not import peer data')
    seq=state['series']
    archive=unpack(source['base'],ARCHIVE[lab.rules])
    cache=unpack(source['cache']) if source.get('cache') else {}
    if cache and cache['engine']!=lab.sha:raise ValueError('Mixed versions')
    direct,rejected=choices(archive)
    verified=cache.get('verified',{})
    roster=lab.species
    recent=cache.get('recent',{})
    champions=source.get('prior') or {}
    old={s:[] for s in roster}
    bank={s:{} for s in roster}
    if not cache:
        old=incumbents(roster,state['history'])
        # Reconstruct the old baseline once, entirely outside the current bank.
        lab.train_entries([(i,s,v)for i,s in enumerate(roster)for v in old[s]])
        for (s,v),e in lab.bank.items():
            bank[s][str(v)]=dict(e,route=v%5,source='legacy')
        lab.bank.clear()
        lab.cards.clear()
        with lab.db:lab.db.execute('delete from bank')
    else:
        for s in roster:
            wanted=[champions['pool'][s][0]]
            for checks in champions['checks'].values():
                wanted.extend(c['variant'] for c in checks if c['species']==s and c['counter'])
            wanted+=incumbents(roster,state['history'])[s]+champions['pool'][s][1:]
            old[s]=[v for v in distinct(wanted) if str(v) in recent[s]][:6]
            if not old[s]:raise ValueError('Missing previous winner')
            bank[s]={str(v):recent[s][str(v)] for v in old[s]}
    exchange=shared_pool.admit(lab,source.get('peer'),archive,bank,old,seq,recent)
    specs={}
    trials=[]
    by_ref={}
    def lookup(s,v):
        return recent.get(s,{}).get(str(v),bank[s].get(str(v)))
    for i,s in enumerate(roster):
        champ=bank[s].get(str(old[s][0])) if old[s] else None
        targets=[]
        for t in roster:
            if t==s:continue
            hist=[x for x in champions.get('checks',{}).get(t,[]) if x['species']==s]
            best=max(hist,key=lambda x:x['rate']) if hist else None
            targets.append((t,lookup(s,best['variant']) if best else champ))
        rng=random.Random((seq*100+lab.rules)*10+i)
        exclude={e.get('token') for e in bank[s].values()}
        fresh=[p for p in direct[i] if p['token'] not in exclude]
        specs[s]=propose(fresh,cache.get('counts',{}).get(s,{}),archive,rng,champ,targets,seq,i)
        for p in specs[s]:
            if p['token'] not in verified:
                by_ref[p['token']]=len(trials)
                trials.append(dict(recipe=p['recipe']))
    trials[0]['catalog']=dict(teams=archive['teams'],stock=archive['stock'])
    results=lab.run_engine(trials,script='formula.gd')
    info=dict(version=1,library=len(archive['rows']),rejected=rejected,generated=sum(map(len,direct.values())),
              witnesses=len(trials),unconfirmed=0,coverage={},reused=0)
    start=90+BUILDS*(seq-1)
    counts=cache.get('counts',{})
    for i,s in enumerate(roster):
        tally=collections.Counter(counts.get(s,{}))
        taken={fingerprint(e) for e in bank[s].values()}
        groups=collections.defaultdict(list)
        for p in specs[s]:
            token=p['token']
            if token in verified:
                entry=verified[token]
            else:
                entry=results[by_ref[token]]
                if not entry:
                    info['unconfirmed']+=1
                    continue
                validate_entry(lab,i,entry)
                if p['recipe']['actions']!=entry['actions']:raise ValueError('Wrong training route')
                if p['kind']!='evolve':
                    row=archive['rows'][p['origin']]
                    if not matches_recipe(i,entry,p,row):
                        info['unconfirmed']+=1
                        continue
                    verified[token]=entry
            h=fingerprint(entry)
            if h in taken:continue
            taken.add(h)
            item=dict(entry,route=direction(entry['actions']),source=p['kind'],target=p['target'],token=token)
            if p['kind']=='evolve':
                recipe=dict(p['recipe'],skills=entry['card']['skill_ids'])
                del recipe['priority']
                item['recipe']=recipe
            groups[p['kind']].append((p,item))
        def cost(pair):
            p,e=pair
            attrs=e['card']['attributes']
            return (sum(abs(a*100-b) for a,b in zip(attrs,p['goal'])) -
                    4*sum(1/(1+tally['skill:'+x]) for x in e['card']['skill_ids']))
        groups['evolve'].sort(key=cost)
        if i==0:
            have={(e['shape'],e['fin']) for _,e in groups['cover']}
            for g in ('reserve','counter','evolve'):
                for pair in groups[g][:]:
                    e=pair[1]
                    look=(e['shape'],e['fin'])
                    if look not in have:
                        groups[g].remove(pair)
                        groups['cover'].insert(0,pair)
                        have.add(look)
        selection=[]
        for kind,n in zip(('cover','evolve','counter'),QUOTAS):
            selection+=groups[kind][:n]
            groups[kind]=groups[kind][n:]
        fill=groups['reserve']+groups['evolve']+groups['counter']+groups['cover']
        selection+=fill[:BUILDS-len(selection)]
        if len(selection)!=BUILDS:raise ValueError('Insufficient verified entries')
        for j,(p,item) in enumerate(selection):
            if p['token'] not in by_ref:info['reused']+=1
            if p['kind']=='evolve':
                tally.update(['skill:'+a for a in item['card']['skill_ids']])
            else:
                tally.update(p['tags']+[p['token']])
            v=start+j
            item['variant']=v
            bank[s][str(v)]=item
        counts[s]=dict(tally)
        entries=[e for _,e in selection]
        tags=lambda field:len({e['card'][field] for e in entries})
        looks={(e['shape'],e['fin'])for e in entries}
        if i==0 and len(looks)!=9:raise ValueError('Missing goldfish appearances')
        info['coverage'][s]=dict(pairs=len({tuple(sorted(e['card']['skill_ids']))for e in entries}),
            passives=tags('color'),ultimates=tags('ultimate_id'),sizes=tags('body'),
            looks=len(looks) if i==0 else 0,teams=len({tuple(e['partners'])for e in entries}),
            rush=sum('committed_rush' in e['card']['skill_ids'] for e in entries),
            allocation=dict(collections.Counter(e['source'] for e in entries)))
    info['verified_catalog']=len(verified)
    mark,study=size_trial.prepare(lab,seq,cache,verified,bank)
    state=dict(verified=verified,counts=counts,recent=bank,engine=lab.sha,size_trial=mark)
    bite=None
    if not study:
        marker,bite=bite_trial.prepare(lab,seq,cache,verified,bank)
        if marker is not None:state['bite_trial']=marker
    contact=None
    if lab.rules==60 and not (study or bite):
        import contact_trial
        contact=contact_trial.prepare(lab,seq,cache,verified,state)
    toxin=None
    if lab.rules==60 and not (study or bite or contact) and state.get('engine')==lab.sha:
        import toxin_trial
        toxin=toxin_trial.prepare(lab,seq,cache,verified,state)
    saved=pack(state)
    record=dict(series=seq,engine=lab.sha,bank=bank,old=old,info=info,exchange=exchange,due=source['due'],
                previous=source.get('previous'),seen=source.get('seen',[]))
    frozen=pack(dict(record,size_trial=study)) if study else pack(record)
    if bite:frozen=pack(dict(record,bite_trial=bite))
    if contact:frozen=pack(dict(record,contact_trial=contact))
    if toxin:frozen=pack(dict(record,toxin_trial=toxin))
    if (study or bite or contact or toxin) and (len(frozen)>440000 or len(frozen)+len(saved)>1960000):
        frozen=pack(record)
    if len(frozen)+len(saved)>2000000:raise ValueError('Archive exceeds transfer budget')
    print('Prepared formula roster',seq,info['generated'],info['witnesses'],info['unconfirmed'],
          'candidates, witnesses, withheld',flush=True)
    return dict(roster=frozen,cache=saved)


class FormulaReview(Tournament):
    screen_rounds=2
    select_rounds=16

    def __init__(self,lab,lane,batch,call,encode,restore,state):
        super().__init__(lab,lane,batch,call,encode,restore,state)
        if self.lane==0:
            solo=state.get('single_edition',False)
            source=self.send('load',0,formula='source',**({} if solo else {'exchange':1}))
            if solo:source.pop('peer',None)
            payload=prepare(lab,state,source)
            result=self.send('commit',0,formula='freeze',**payload)
            if not result.get('done'):raise ValueError('Freeze failed')
            blob=payload['roster']
        else:
            for attempt in range(24):
                time.sleep(min(30,10+attempt*4)+.5*self.lane)
                response=self.send('load',0,formula='roster')
                if 'roster' in response:break
            else:raise TimeoutError('No verified roster')
            blob=response['roster']
        frozen=unpack(blob)
        if frozen['series']!=self.seq or frozen['engine']!=lab.sha:raise ValueError('Stale roster')
        if state.get('single_edition') and frozen.get('exchange'):
            raise ValueError('Cross-edition roster after launch')
        self.frozen=frozen
        self.old=frozen['old']
        self.ids={s:self.old[s]+self.fresh_ids for s in self.sp}
        for i,s in enumerate(self.sp):
            for v in self.ids[s]:
                e=frozen['bank'][s][str(v)]
                if e['variant']!=v:raise ValueError('Variant mismatch')
                if e['source']!='legacy':validate_entry(lab,i,e)
                lab.bank[s,v]=e
                lab.cards[key(e['card'])]=e['card']
        if len(lab.cards)!=len(lab.bank):raise ValueError('Duplicate competitor')
        self.precision_games=0
        self.precision=frozen['previous']
        self.benchmark = state.get('benchmark') if lab.rules in (58,59,60) else None
        self.probe = None
        if frozen.get('size_trial'):
            self.call.study_part=size_trial.run_optional(lab,frozen['size_trial'],lane)
        elif frozen.get('bite_trial'):
            self.call.study_part=bite_trial.run_optional(lab,frozen['bite_trial'],lane)
        elif self.benchmark:
            import fixed_leaders
            self.call.benchmark_part=fixed_leaders.run_optional(lab,self.seq,self.benchmark,lane)
            if lab.rules==60 and state.get('single_edition') and state.get('pair_probe'):
                import pair_probe
                self.probe=state['pair_probe']
                self.call.study_part=pair_probe.run_optional(lab,self.seq,self.probe,lane)
            elif lab.rules==60 and state.get('single_edition') and frozen.get('contact_trial'):
                import contact_trial
                self.call.study_part=contact_trial.optional(lab,self.seq,frozen['contact_trial'],lane)
        if lab.rules==60 and state.get('single_edition') and frozen.get('toxin_trial'):
            import toxin_trial
            self.call.toxin_part=toxin_trial.optional(lab,self.seq,frozen['toxin_trial'],lane)

    def screen(self):
        refs={s:self.ids[s][:2] for s in self.sp}
        seeds=range(self.start,self.start+self.screen_rounds)
        jobs=[j for s in self.sp for v in self.ids[s] for t in self.sp if t!=s for u in refs[t]
              for j in paired(self.card(s,v),self.card(t,u),seeds)]
        self.counts.append(0)
        data=self.assign(0,jobs)
        self.counts.pop(0)
        if self.lab.rules==60 and self.frozen.get('toxin_trial'):
            import toxin_trial
            self.call.stronger_part=toxin_trial.optional(self.lab,self.seq,self.frozen['toxin_trial'],
                                                         self.lane,self.call.toxin_parts)
        return self.rank(self.ids,refs,seeds,data)

    def qualify(self,s,ranks):
        chosen=[v for v in ranks if v in self.fresh_ids][:6]
        for group in ('cover','counter','evolve'):
            other=next((v for v in ranks if v in self.fresh_ids and self.lab.bank[s,v]['source']==group),None)
            if other is not None:chosen.append(other)
        return distinct(self.old[s]+chosen)

    def challengers(self,s,t):
        return [v for v in self.fresh_ids if self.lab.bank[t,v]['target']==s][:2]

    def validate(self,picks):
        report=super().validate(picks)
        report.update(search=self.frozen['info'],precision=self.precision,extra=self.precision_games)
        if self.fixed is not None:
            report['fixed']=self.fixed
        if self.lane==0 and self.frozen.get('size_trial'):
            size_trial.finish(self.frozen['size_trial'],self.call,report)
        elif self.lane==0 and self.frozen.get('bite_trial'):
            bite_trial.finish(self.frozen['bite_trial'],self.call,report)
        elif self.lane==0 and self.benchmark:
            import fixed_leaders
            fixed_leaders.finish(self.lab,self.seq,self.benchmark,self.call,report)
            if self.probe:
                import pair_probe
                pair_probe.finish(self.lab,self.seq,self.probe,self.call,report)
            elif self.lab.rules==60 and self.frozen.get('contact_trial'):
                import contact_trial
                contact_trial.finish(self.lab,self.seq,self.frozen['contact_trial'],self.call,report)
        if self.lane==0 and self.lab.rules==60 and self.frozen.get('toxin_trial'):
            import toxin_trial
            toxin_trial.finish(self.lab,self.seq,self.frozen['toxin_trial'],self.call,report)
        return report

    def precision_plan(self,picks):
        return self.daily_plan(picks)+shared_pool.schedule(self)

    def daily_plan(self,picks):
        self.locked=[]
        if not self.frozen['due']:return []
        # Each edition receives at most two primary decisions on a Taipei day.
        # Select on independent pilot/probe outcomes only, prior to all scored bouts.
        leaders=[(s,self.pool[s][0]) for s in self.sp]
        pilot_mean={s:rate([self.pilot_rates[s,t] for t in self.sp if t!=s])for s in self.sp}
        questions=[]
        for s,v in sorted(leaders,key=lambda z:abs(.4-pilot_mean[z[0]])):
            questions.append(('overall',(s,v),[(t,w) for t,w in leaders if t!=s]))
        options=[]
        for s,t,v in picks:
            options.append((s,t,v,self.probe_rates[s,t,v]))
        for s,t in itertools.permutations(self.sp,2):
            options.append((s,t,self.pool[t][0],self.pilot_rates[t,s]))
        for s,t,v,_ in sorted(options,key=lambda x:(x[0] not in self.unresolved,-pilot_mean[x[0]],-x[3])):
            questions.append(('counter',(t,v),[(s,self.pool[s][0])]))
        used=set()
        jobs=[]
        for kind,subject,opponents in questions:
            if kind in used:continue
            ids=[fingerprint(self.lab.bank[p])for p in [subject]+opponents]
            signature=key([self.lab.sha,kind,ids])
            if signature in self.frozen['seen']:continue
            used.add(kind)
            per=math.ceil(6400/len(opponents))
            ranges=[]
            a=self.card(*subject)
            for other in opponents:
                b=self.card(*other)
                base=self.start+40000+len(jobs)//2
                seeds=range(base,base+per)
                ranges.append((a,b,seeds))
                jobs.extend(paired(a,b,seeds))
            self.locked.append((kind,subject,opponents,signature,ranges))
        if len(jobs)>25604:raise ValueError('Precision budget')
        return jobs

    def precision_result(self,data):
        self.fixed=shared_pool.result(self,data)
        if not self.locked:return
        report=[]
        def label(who):
            entry=self.lab.bank[who]
            return dict(species=who[0],variant=who[1],card=entry['card'],
                        look=entry.get('shape','')+entry.get('fin',''))
        for kind,subject,opponents,signature,ranges in self.locked:
            rates=[evaluate_pairs(data,a,b,seeds) for a,b,seeds in ranges]
            base=estimate(rate(rates),[len(seeds) for a,b,seeds in ranges],4)
            self.precision_games+=base['games']
            verdict=('weak' if base['high']<.4 else 'watch' if base['low']<=.4 else 'above') if kind=='overall' else (
                'counter' if base['counter'] else 'unconfirmed')
            report.append(dict(kind=kind,signature=signature,subject=label(subject),
                               opponents=list(map(label,opponents)),rates=rates,verdict=verdict,
                               first_seed=ranges[0][2].start,**base))
        self.precision=dict(day=self.day,series=self.seq,questions=report,games=self.precision_games)
