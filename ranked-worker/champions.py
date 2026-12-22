"""Server-side challenger tournament. Selection, sizing and validation use disjoint seeds."""
import itertools
import math

from parallel_review import Review, LANES
from worker import paired, score, rate, clock, detail, key

FRESH = 45
METHOD = 'champions-v1'
MAIN = 256
EXPANDED = 768
CONFIRM = 192


def estimate(p, sizes, comparisons):
    """Hoeffding bound for a weighted mean of independent mirrored seed pairs.

    Each matchup has equal weight regardless of its sample size. Adjust over
    this entire report, including the selected alternative-counter hypotheses.
    """
    if not sizes or min(sizes) <= 0 or comparisons < 1:
        raise ValueError('No validation sample')
    variance_bound = sum(1 / n for n in sizes) / len(sizes)**2
    half = math.sqrt(math.log(2 * comparisons / .05) * variance_bound / 2)
    lo, hi = max(0, p-half), min(1, p+half)
    return dict(rate=round(p, 6), low=round(lo, 6), high=round(hi, 6), games=2*sum(sizes),
                counter=p >= .6 and lo > .5)


def evaluate_pairs(data, a, b, seeds):
    return rate([(score(data[a,b,i],0)+score(data[b,a,i],1))/2 for i in seeds])


def distinct(values):
    return list(dict.fromkeys(values))


def incumbents(species, history):
    """Carry recipes only. Recreate all cards with the current edition's own pack."""
    result = {}
    for s in species:
        winners = distinct([row['leaders'][s] for row in history if s in row['leaders']])
        others = [v for row in history[:3] for v in row.get('reserves',{}).get(s, [])]
        # Keep three prior winners, one previous veteran, and the best recent alternatives.
        ids = distinct(winners[:3]+winners[-1:]+others)[:6]
        if any(type(v) is not int or not 0 <= v < 450000100 for v in ids):
            raise ValueError('Invalid previous entry')
        result[s] = ids
    return result


def allocate(pilot, roster):
    # This entirely separate pilot fixes the budget BEFORE any scored seed runs.
    difficult, unresolved = [], []
    for s in roster:
        rates = [pilot[s,t] for t in roster if t != s]
        if abs(rate(rates)-.4) <= .065:
            difficult.append(s)
        if min(rates) > .38:
            unresolved.append(s)
    return difficult, unresolved


class Tournament(Review):
    balanced = True
    select_rounds = 8

    def qualify(self,s,ranks):
        return distinct(self.old[s]+[v for v in ranks if v in self.fresh_ids][:6])

    def challengers(self,s,t):
        return []

    def precision_plan(self,picks):
        return []

    def precision_result(self,data):
        pass

    def __init__(self, lab, lane, batch, call, encode, restore, state):
        super().__init__(lab, lane, batch, call, encode, restore)
        self.identity['method'] = METHOD
        seq = state['series']
        if type(seq) is not int or not 0 < seq <= 10000000 or lab.bank:
            raise ValueError('Invalid series or nonempty worker')
        self.seq = seq
        self.day = state['day']
        self.start = 100000000 + seq*100000
        self.fresh_ids = list(range(90+FRESH*(seq-1),90+FRESH*seq))
        self.sp = lab.species
        self.old = incumbents(self.sp, state['history'])
        self.ids = {s:distinct(self.old[s]+self.fresh_ids) for s in self.sp}
        self.duels = list(itertools.combinations(self.sp,2))
        self.card = lab.build

    def screen(self):
        lab = self.lab
        refs = {s:distinct(self.old[s]+self.fresh_ids)[:2] for s in self.sp}
        lab.train_entries([(i,s,v) for i,s in enumerate(self.sp) for v in refs[s]])
        plan = [(i,s,v) for i,s in enumerate(self.sp) for v in self.ids[s]]
        assigned = plan[self.lane::LANES]
        before, stats = self.offset(), (lab.fresh, lab.hits)
        lab.train_entries([(i,s,v) for i,s,v in assigned if (s,v) not in lab.bank])
        seeds = range(self.start, self.start+1)
        def jobs(items):
            return [j for _,s,v in items for t in self.sp if t!=s for u in refs[t]
                    for j in paired(self.card(s,v),self.card(t,u),seeds)]
        # Reference-versus-reference games would otherwise be simulated twice.
        def unique(items):
            return [(i,s,v) for i,s,v in items if v not in refs[s]]
        # Assign the complete reference block to lane zero. The common cards are
        # generated locally in every lane and checked through the plan digest.
        ref_games = [j for s,t in self.duels for v in refs[s] for u in refs[t]
                     for j in paired(self.card(s,v),self.card(t,u),seeds)]
        lab.play(jobs(unique(assigned))+(ref_games if self.lane==0 else []))
        self.publish(0, [plan,self.seq,ref_games], before, stats)
        if set(lab.bank)!={(s,v) for _,s,v in plan}:
            raise ValueError('Incomplete bank')
        looks = {(lab.bank['common_goldfish',v]['shape'],lab.bank['common_goldfish',v]['fin'],v%5)
                 for v in self.fresh_ids}
        if len(looks)!=45 or len({self.card(s,v) for _,s,v in plan})!=len(plan):
            raise ValueError('Incomplete coverage or duplicate cards')
        data = self.checked(jobs(plan))
        return self.rank(self.ids,refs,seeds,data)

    def rank(self, choices, refs, seeds, data):
        ranking = {}
        for s in self.sp:
            def points(v):
                return rate([evaluate_pairs(data,self.card(s,v),self.card(t,u),seeds)
                             for t in self.sp if t!=s for u in refs[t]])
            ranking[s] = sorted(choices[s],key=lambda v:(-points(v),v))
        return ranking

    def select(self, ranks):
        # All retained champions qualify even when their quick screen was unlucky.
        finalists = {s:self.qualify(s,ranks[s]) for s in self.sp}
        refs = {s:distinct(self.old[s][:1]+ranks[s])[:2] for s in self.sp}
        seeds = range(self.start+10,self.start+10+self.select_rounds)
        data = self.assign(1, (j for s in self.sp for v in finalists[s] for t in self.sp if s!=t
                               for u in refs[t] for j in paired(self.card(s,v),self.card(t,u),seeds)))
        ranking = self.rank(finalists,refs,seeds,data)
        self.pool = {s:ranking[s][:4] for s in self.sp}
        self.finalists = {s:len(v) for s,v in finalists.items()}
        self.leader = {s:self.card(s,self.pool[s][0]) for s in self.sp}

    def pilot(self):
        seeds = range(self.start+100,self.start+196)
        main = [j for s,t in self.duels for j in paired(self.leader[s],self.leader[t],seeds)]
        # Probe every nonwinner against every opposing champion, not just top builds.
        probes = range(self.start+200,self.start+202)
        candidates = {(s,t):[v for v in self.ids[t] if v!=self.pool[t][0]]
                      for s,t in itertools.permutations(self.sp,2)}
        trials = [j for (s,t),vs in candidates.items() for v in vs
                  for j in paired(self.card(t,v),self.leader[s],probes)]
        # Descriptive training metrics use all 45 fresh variants, independently of wins.
        general = [j for s,t in self.duels for i,v in enumerate(self.fresh_ids)
                   for j in paired(self.card(s,v),self.card(t,self.fresh_ids[(i+7)%FRESH]),
                                   [self.start+300+i])]
        log = self.assign(2,main+trials+general)
        self.general = {k:log[k] for k in general}
        pilot = {(s,t):evaluate_pairs(log,self.leader[s],self.leader[t],seeds) for s,t in candidates}
        self.focus, self.unresolved = allocate(pilot,self.sp)
        self.pilot_rates = pilot
        self.screened = {s:sum(len(vs) for (a,_),vs in candidates.items() if a==s) for s in self.sp}
        short = {}
        for (s,t),vs in candidates.items():
            def points(v):
                return evaluate_pairs(log,self.card(t,v),self.leader[s],probes)
            # Tie-breaking rotates by target and series; give generalists a second chance.
            vs = sorted(vs,key=lambda v:(-points(v),key([self.seq,s,t,v])))
            n = 6 if s in self.unresolved else 3
            short[s,t] = distinct(vs[:n]+self.pool[t][1:3]+self.old[t][:2]+self.challengers(s,t))
            short[s,t] = [v for v in short[s,t] if v != self.pool[t][0]]
        return short

    def counter_selection(self, short):
        probes = range(self.start+500,self.start+516)
        data = self.assign(3,(j for (s,t),vs in short.items() for v in vs
                             for j in paired(self.card(t,v),self.leader[s],probes)))
        picks = []
        self.probe_rates = {}
        for s in self.sp:
            options = []
            for t in self.sp:
                if t==s: continue
                def points(v):
                    return evaluate_pairs(data,self.card(t,v),self.leader[s],probes)
                best = max(short[s,t],key=points)
                self.probe_rates[s,t,best]=points(best)
                options.append((points(best),t,best))
            # A potential absence of counters merits a confirmation from each rival.
            chosen = sorted(options,reverse=True)[:len(options) if s in self.unresolved else 1]
            picks.extend((s,t,v) for _,t,v in chosen)
        return picks

    def validate(self, picks):
        # All sample sizes and candidates are locked now. Never peek at a validation
        # score to decide whether to extend it. Each test uses a unique seed block.
        samples, tasks = {}, []
        for i,(s,t) in enumerate(self.duels):
            near_counter = ((s in self.unresolved or t in self.unresolved) and
                            abs(abs(self.pilot_rates[s,t]-.5)-.1) <= .075)
            count = EXPANDED if s in self.focus or t in self.focus else (512 if near_counter else MAIN)
            base = self.start+1000*(i+1)
            seeds = range(base,base+count)
            samples[s,t] = samples[t,s] = seeds
            tasks.extend(paired(self.leader[s],self.leader[t],seeds))
        for i,(s,t,v) in enumerate(picks):
            base = self.start+20000+500*i
            seeds = range(base,base+CONFIRM)
            samples[s,t,v] = seeds
            tasks.extend(paired(self.card(t,v),self.leader[s],seeds))
        tasks.extend(self.precision_plan(picks))
        data = self.assign(4,tasks)
        self.precision_result(data)
        comparisons = len(self.duels)+len(self.sp)+len(picks)
        summary, matrix, counters, checks = {}, {}, {}, {}
        for s in self.sp:
            matrix[s], counters[s], checks[s] = {}, [], []
            rates, sizes = [], []
            for t in self.sp:
                if s==t: continue
                seeds = samples[s,t]
                p = evaluate_pairs(data,self.leader[s],self.leader[t],seeds)
                rates.append(p)
                sizes.append(len(seeds))
                matrix[s][t] = estimate(p,[len(seeds)],comparisons)
            x = estimate(rate(rates),sizes,comparisons)
            del x['counter']
            v = self.pool[s][0]
            entry = self.lab.bank[s,v]
            summary[s] = dict(x,variant=v,card=entry['card'],below40=rate(rates)<.4,
                              look=entry.get('shape','')+entry.get('fin',''))
        for s,t in itertools.permutations(self.sp,2):
            if matrix[t][s]['counter']:
                counters[s].append(dict(species=t,variant=self.pool[t][0],**matrix[t][s]))
        for s,t,v in picks:
            seeds = samples[s,t,v]
            p = evaluate_pairs(data,self.card(t,v),self.leader[s],seeds)
            entry = self.lab.bank[t,v]
            check = dict(species=t, variant=v, card=entry['card'],
                         look=entry.get('shape','')+entry.get('fin',''),
                         **estimate(p,[len(seeds)],comparisons))
            checks[s].append(check)
            if check['counter']:
                counters[s].append(check)
        for s,x in summary.items():
            x['status'] = ('weak' if x['high']<.4 else 'watch' if x['low']<=.4 else
                           'strong' if not counters[s] and x['rate']>=.5 else
                           'watch' if not counters[s] else 'ok')
        lab = self.lab
        return dict(ed=lab.edition, rules=lab.rules, engine=lab.sha, review_id=self.identity['review_id'],
                    method=METHOD,series=self.seq,day=self.day,as_of=clock().isoformat(),
                    source='runner',workers=LANES,reviewed=True,builds=len(lab.bank),
                    new_variants=FRESH,first_variant=self.fresh_ids[0],retained=self.old,
                    finalists=self.finalists, pool=self.pool,summary=summary,matrix=matrix,
                    counters=counters,checks=checks,screened=self.screened,focus=self.focus,
                    unresolved=self.unresolved, comparisons=comparisons, samples=len(self.general),
                    metrics=detail(lab,self.general),matches=sum(2*len(samples[s,t]) for s,t in self.duels),
                    verification=len(picks)*2*CONFIRM,
                    cached=lab.db.execute('select count(*) from bouts where pack=?',(lab.sha,)).fetchone()[0])

    def run(self):
        self.select(self.screen())
        picks = self.counter_selection(self.pilot())
        report = self.validate(picks)
        if len(self.counts)!=5 or self.lab.fresh!=self.counts[-1]:
            raise ValueError('Unexpected local work')
        if self.lane == 0:
            reply = self.send('commit',5,report=report)
            if not reply.get('done') or reply['simulated']!=report['cached']:
                raise RuntimeError('Unverified publication')
            print('Tournament committed.',reply['simulated'],'new bouts.')
        return report
