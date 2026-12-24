"""Ten hosted workers exchange only private, versioned checkpoints.
No artifacts, raw match inputs or results are printed to Actions.
"""
import itertools
import time

from cycle import reselect
from worker import evaluate, key, screen

LANES = 10
MIN_VARIANTS = 45  # covers 5 training paths x all 9 goldfish shape/tail pairs


class Review:
    def __init__(self, lab, lane, batch, call, encode, restore, replicate=False):
        if (lab.rules, len(lab.species)) not in ((58,4), (59,5), (60,6)) or lane not in range(LANES):
            raise ValueError('Invalid review worker')
        self.shift = 10000 if replicate else 0
        self.first = MIN_VARIANTS if replicate else 0
        self.lab, self.lane = lab, lane
        self.call, self.encode, self.restore = call, encode, restore
        self.identity = dict(review_id=batch, engine=lab.sha, lane=lane)
        self.pairs = {frozenset(p): i for i, p in enumerate(itertools.combinations(lab.species, 2))}
        self.counts = []
        self.started = time.monotonic()

    def send(self, op, phase, **data):
        result = self.call(self.lab.rules, op, dict(self.identity, phase=phase, **data))
        if result.get('skip'):
            raise RuntimeError('Worker offline')
        return result

    def receive(self, phase):
        after, seen, waits = -1, set(), 0
        deadline = time.monotonic() + 900
        while True:
            page = self.send('load', phase, after=after)
            if page.get('pending'):
                if time.monotonic() >= deadline:
                    raise TimeoutError('Incomplete review')
                time.sleep(min(30,6+waits*4) + self.lane * .4)
                waits += 1
                continue
            for seq, blob in page['rows']:
                if seq <= after or seq in seen:
                    raise ValueError('Out of order result')
                after = seq
                seen.add(seq)
                if phase < 0 or seq != self.lane:
                    self.restore(self.lab, blob)
            if not page.get('more'):
                break
        if not seen or (phase >= 0 and seen != set(range(LANES))):
            raise ValueError('Missing partition')

    def offset(self):
        return [self.lab.db.execute(f'select coalesce(max(rowid),0) from {t}').fetchone()[0]
                for t in ('bank','bouts')]

    def publish(self, phase, plan, before, stats):
        fresh = self.lab.fresh - stats[0]
        cached = self.lab.hits - stats[1]
        blob = self.encode(self.lab, *before)
        if len(blob) > 2000000:
            raise ValueError('Oversized part')
        reply = self.send('commit', phase, plan=key(plan), payload=blob,
                          simulated=fresh, reused=cached)
        if not reply.get('done'):
            raise RuntimeError('Missing commit receipt')
        print('Partition', self.lane, 'phase', phase, 'computed', fresh, 'reused', cached,
              'elapsed', round(time.monotonic()-self.started, 2), flush=True)
        self.receive(phase)
        self.counts.append(self.lab.fresh)

    def checked(self, jobs):
        # Only explicitly assigned work may be simulated. A gap after exchange is an error.
        before = self.lab.fresh
        rows = self.lab.play(jobs)
        if self.lab.fresh != before:
            raise ValueError('Missing shared results')
        return rows

    def prepare(self):
        lab = self.lab
        if lab.rules == 58:
            # Each replication starts with an independent reference and empty battle cache.
            lab.train([self.first])
        else:
            self.receive(-1)
        base = sorted(set(range(self.first, self.first + MIN_VARIANTS)) | {v for _,v in lab.bank})
        if not all((sp,self.first) in lab.bank for sp in lab.species):
            raise ValueError('No reference cards')
        lanes = base[self.lane::LANES]
        before, stats = self.offset(), (lab.fresh,lab.hits)
        lab.train(lanes)
        screen(lab, lanes, {sp:lab.build(sp,self.first) for sp in lab.species}, base=54010000+self.shift, n=2)
        self.publish(0, base, before, stats)
        if set(lab.bank) != set(itertools.product(lab.species,base)):
            raise ValueError('Incomplete training')
        looks = {(v['shape'],v['fin']) for (s,_),v in lab.bank.items() if s=='common_goldfish'}
        if len(looks) != 9:
            raise ValueError('Missing goldfish phenotype')

    def assign(self, phase, jobs):
        lab = self.lab
        if self.counts[-1] != lab.fresh:
            raise ValueError('Unassigned work')
        plan = list(dict.fromkeys(jobs))
        def owner(item):
            a,b,_ = item
            return self.pairs[frozenset((lab.cards[a]['species'],lab.cards[b]['species']))]
        # Each main matrix pair remains together. Distribute confirmations
        # evenly because several counter picks can target the same species.
        if lab.rules in (58,60) or getattr(self, 'balanced', False):
            # Distribute non-ten-pair groups evenly. Keep each seed and its mirror together.
            tasks = [k for i,k in enumerate(plan) if (i // 2) % LANES == self.lane]
        else:
            tasks = [k for i,k in enumerate(plan)
                     if (i % LANES if phase==3 and k[2]>=54900001 else owner(k)) == self.lane]
        before, stats = self.offset(), (lab.fresh,lab.hits)
        lab.play(tasks)
        self.publish(phase, plan, before, stats)
        return self.checked(plan)

    def preview(self, jobs):
        self.assign(2,jobs)

    def verify(self, jobs):
        self.assign(3,jobs)

    def run(self, day):
        lab = self.lab
        self.prepare()
        pool = reselect(lab, True, lambda tasks: self.assign(1,tasks), shift=self.shift)
        report = evaluate(lab,pool,day,wide=True,distribute=self,shift=self.shift)
        if len(self.counts) != 4 or lab.fresh != self.counts[-1]:
            raise ValueError('Unexpected local work')
        if self.lane == 0:
            # The database fills in totals from unique per-part counters.
            report.update(finalists=8, source='runner', review_id=self.identity['review_id'],
                          workers=LANES, new=0, reused=0)
            reply = self.send('commit',4,report=report)
            if not reply.get('done'):
                raise RuntimeError('Report not confirmed')
            print('Full review committed.', reply['simulated'], 'new,', reply['reused'], 'reused.')
        print('Review complete.', self.lane, round(time.monotonic()-self.started,2), flush=True)
        return report
