"""Offline, fixed-panel parameter comparisons. No campaign state in the live lab."""
import json
import math
import re
import sys
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parent
WORKER = ROOT.parent / 'ranked-worker' if (ROOT.parent / 'ranked-worker').is_dir() else ROOT.parent
sys.path.insert(0, str(WORKER))
import formula
import toxin_trial as classic
from worker import key

ENGINE = classic.ENGINE
TIDE24 = 'c24047b07a1b6ea8da68e1de84013675aa440db1ff1c0f8c5cf920d11a8e4402'
PUFFER_OPTIONS = ('rush', 'guard_cap10', 'guard_uncapped')
FIELDS = classic.FIELDS + classic.TIDE_FIELDS + classic.DURATION_FIELDS
LIMIT = 10240
DURATION_V3 = dict(poison_damage=3, poison_seconds=6, tide_per_layer=10,
                   **{'cooldown.toxic_beak': 7.5})
SPECIES = ['common_goldfish', 'shark', 'sunfish', 'swordfish', 'electric_eel', 'pufferfish']
LIMITS = {'attack_factor': (.5, 2), 'defense_factor': (.5, 2),
          'ultimate_factor': (.5, 2), 'poison_damage': (1, 12),
          'poison_seconds': (1, 15), 'tide_per_layer': (0, 40)}


def require(condition, message='Invalid experiment input'):
    if not condition:
        raise ValueError(message)


def unique(items):
    require(len(items) == len(dict(items)), 'Duplicate parameter')
    return dict(items)


def engine_for(plan):
    # Keep old studies on their original referee. Never combine results across pins.
    if 'referee' not in plan:
        return ENGINE
    require(plan['referee'] == 'tide24' and plan['source']['kind'] != 'duration-v3')
    return TIDE24


def params(values):
    require(type(values) is dict)
    for field, value in values.items():
        if field == 'puffer_option':
            require(value in PUFFER_OPTIONS)
            continue
        if field == 'spike_effect':
            require(value in ('damage_only', 'poison_only'))
            continue
        if field == 'guard_reduction':
            require(type(value) is int and value == 25)
            continue
        require(type(value) in (int, float) and math.isfinite(value))
        if field in LIMITS:
            low, high = LIMITS[field]
            if field.startswith(('poison_', 'tide_')):
                require(type(value) is int)
        else:
            require(re.fullmatch(r'(?:cooldown|power)\.[a-z][a-z0-9_]{1,40}', field),
                    'Unsupported change')
            low, high = (1, 60) if field.startswith('cooldown.') else (.1, 4)
        require(low <= value <= high, 'Parameter outside test limits')
    return values


def manifest(path):
    plan = json.loads(Path(path).read_bytes(), object_pairs_hook=unique)
    require(set(plan)-{'referee'} == {'schema', 'id', 'source', 'defaults', 'arms'} and plan['schema'] == 1)
    engine_for(plan)
    require(re.fullmatch('[a-z][a-z0-9-]{1,47}', plan['id']))
    source = plan['source']
    require(type(source['run']) is int and source['run'] > 0)
    require(type(source['attempt']) is int and 1 <= source['attempt'] <= 100)
    kind = source['kind']
    extra = {'duration-v3': set(), 'experiment': {'baseline'},
             'review': {'species', 'subjects', 'opponents', 'start', 'seeds'}}
    require(kind in extra and set(source) == {'kind', 'run', 'attempt'} | extra[kind])
    if kind == 'duration-v3':
        require(source == dict(kind=kind, run=51877963392, attempt=1))
    if kind == 'review':
        require(source['species'] in SPECIES)
        require(type(source['seeds']) is int and 8 <= source['seeds'] <= 256)
        require(type(source['start']) is int and 0 < source['start'] < 2100000000)
        require(len(set(source['subjects'])) == len(source['subjects']) and 1 <= len(source['subjects']) <= 4)
        require(set(source['opponents']) == set(SPECIES) - {source['species']})
        require(all(type(v) is int and v >= 0 for v in [*source['subjects'], *source['opponents'].values()]))
    arms = plan['arms']
    require(type(arms) is dict and 2 <= len(arms) <= 6 and arms.get('A') == {})
    require(sorted(arms) == list('ABCDEF'[:len(arms)]))
    params(plan['defaults'])
    for arm in arms.values():
        params(arm)
    return plan


def reference(plan, records):
    """Read only authenticated runner inputs. Never request a live roster."""
    source = plan['source']
    kind = source['kind']
    if kind == 'experiment':
        prior = records['experiment']
        require(prior['engine'] == engine_for(plan) and prior['schema'] == 1)
        require(prior['run'] == source['run'] and prior['attempt'] == source['attempt'])
        tag = source['baseline']
        require(prior['settings'][tag] == plan['defaults'], 'Changed baseline')
        return prior['panel'], prior['results'][tag]
    roster = formula.unpack(records['roster']['roster'])
    require(roster['engine'] == engine_for(plan))
    if kind == 'review':
        def get_card(s, v):
            entry = roster['bank'][s][str(v)]
            require(entry['variant'] == v and entry['card']['species'] == s)
            return entry['card']
        species = source['species']
        rivals = [s for s in SPECIES if s != species]
        return dict(subjects=[get_card(species, v) for v in source['subjects']],
                    opponents=[get_card(s, source['opponents'][s]) for s in rivals],
                    ids=source['subjects'] + [source['opponents'][s] for s in rivals],
                    start=source['start'], seeds=source['seeds']), None
    require(plan['defaults'] == DURATION_V3 and roster['series'] == 15)
    p = roster['toxin_trial']
    require(p['version'] == 3 and p['arms'][2] == [3, 6] and p['tide'] == 10)
    lab = SimpleNamespace(rules=60, edition='trial-c', sha=ENGINE, species=SPECIES)
    parts = []
    for i in range(10):
        part = records[f'part-1-{i}']
        require(part['review_id'] == '51877963392-1' and part['lane'] == i and
                part['engine'] == ENGINE and part['phase'] == 1)
        parts.append(part['toxin_extra'])
    groups = classic.collect(lab, 15, p, parts, classic.EXTRA)
    cells = [{s: dict(totals=c['totals'][0], pairs=[a[0] for a in c['pairs']])
              for s, c in group.items()} for group in groups]
    # Pin the actual A totals and every mirrored seed pair to the reviewed report.
    require(key(cells) == '12df1a310e80075b47edc1530b3b52da64a8d0e5d3f04b9468947e55ac749a09',
            'Archived baseline does not match the approved review')
    return dict(subjects=p['cards'][:2], opponents=p['cards'][2:], ids=[154, 130, 170, 163, 170, 90, 90],
                start=classic.START, seeds=classic.SEEDS), cells


def effective(values, card):
    applicable = {}
    for k, v in values.items():
        if '.' in k and k.split('.')[1] not in card['skill_ids']:
            continue
        if k.startswith(('poison_', 'tide_')) and card['species'] != 'pufferfish':
            continue
        if k == 'tide_per_layer' and card['ultimate_id'] != 'toxic_tide':
            continue
        applicable[k] = v
    return applicable


def validate_cell(c, n, settings, engine=ENGINE):
    if 'puffer_option' in settings:
        validate_spikes(c['spikes'], settings['puffer_option'], settings.get('spike_effect'))
    pairs, totals = c['pairs'], c['totals']
    require(len(pairs) == n and all(type(x) is int and 0 <= x <= 4 for x in pairs))
    require(len(totals) == len(FIELDS) and all(type(x) is int and x >= 0 for x in totals))
    (pts, draws, stacks, ticks, cents, used, _, casts, poisoned, hits, one, two,
     lethal, blocked, expired, double, rejected, attempts) = totals
    require(sum(pairs) == pts and draws <= pts <= 4*n-draws and (pts-draws) % 2 == 0)
    require(ticks <= settings.get('poison_seconds', 8 if engine == TIDE24 else 3)*stacks and
            cents <= ticks*settings.get('poison_damage', 3 if engine == TIDE24 else 2)*100)
    require(hits <= casts and poisoned <= casts and one+two+expired <= hits and expired <= poisoned)
    require(lethal+blocked <= one+two and one+two-lethal-blocked <= used <= one+2*two-lethal-blocked)
    require(rejected <= double <= n*2 and attempts >= rejected and bool(attempts) == bool(rejected))
    require(stacks >= 2*double and (not two or double))


def validate_spikes(row, option, effect=None):
    require(len(row) == 3 and all(type(v) is int and v >= 0 for v in row))
    count, cents, over = row
    require(over <= count and (count > 0 or cents == 0))
    if effect == 'poison_only':
        require(cents == over == 0)
    if option == 'rush':
        require(count == 0)
    if option != 'guard_uncapped':
        require(over == 0 and cents <= 1000*count)


class Comparison:
    def __init__(self, plan, panel, baseline):
        self.plan, self.panel = plan, panel
        self.subjects, self.opponents = panel['subjects'], panel['opponents']
        self.names = [c['species'] for c in self.opponents]
        self.n = panel['seeds']
        require(len(self.names) == 5 and len(set(self.names)) == 5 and 1 <= len(self.subjects) <= 4)
        require(8 <= self.n <= 256 and len(panel['ids']) == len(self.subjects)+5)
        require(all(c['rules'] == 60 and len(c['skill_ids']) == 2 for c in self.subjects+self.opponents))
        require(all(set(self.names) == set(SPECIES)-{c['species']} for c in self.subjects))
        require((baseline is None) == (plan['source']['kind'] == 'review'))
        self.settings = {a: params({**plan['defaults'], **plan['arms'][a]}) for a in sorted(plan['arms'])}
        self.engine = engine_for(plan)
        if any('puffer_option' in v for v in self.settings.values()):
            require(self.engine == TIDE24 and all('puffer_option' in v for v in self.settings.values()))
            require(all(c['species'] == 'pufferfish' and c['skill_ids'] == ['puff_guard','toxic_beak']
                        and c['ultimate_id'] == 'toxic_tide' for c in self.subjects))
            require(all(not any(k.endswith('.committed_rush') or
                            (k.endswith('.puff_guard') and k != 'cooldown.puff_guard') for k in v)
                        for v in self.settings.values()))
        for v in self.settings.values():
            if any(k in v for k in ('guard_reduction', 'cooldown.puff_guard', 'spike_effect')):
                require(self.engine == TIDE24 and v.get('puffer_option') == 'guard_uncapped')
                require(v.get('cooldown.puff_guard', 7) == 7)
        self.results = {a: [] for a in self.settings}
        self.schedule, self.origin = [], {}
        seen = []
        for arm, values in self.settings.items():
            fingerprint = []
            self.origin[arm] = []
            for i, card in enumerate(self.subjects):
                applied = effective(values, card)
                fingerprint.append(applied)
                match = next((a for a in self.settings if len(self.results[a]) > i and
                              effective(self.settings[a], card) == applied), None)
                if arm == 'A' and baseline is not None:
                    row, origin = baseline[i], 'archive'
                    require(set(row) == set(self.names))
                    for c in row.values():
                        validate_cell(c, self.n, applied, self.engine)
                elif match:
                    row, origin = self.results[match][i], match
                else:
                    row, origin = {}, 'new'
                    for j, s in enumerate(self.names):
                        row[s] = dict(totals=[0]*len(FIELDS), pairs=[0]*self.n)
                        if 'puffer_option' in applied:
                            row[s]['spikes'] = [0, 0, 0]
                        self.schedule.append((arm, i, j, applied))
                self.results[arm].append(row)
                self.origin[arm].append(origin)
            require(fingerprint not in seen, 'Arm has no distinct applicable change')
            seen.append(fingerprint)
            require(set(values) == set().union(*(set(x) for x in fingerprint)), 'Unused parameter')
        self.new = len(self.schedule)*self.n*2
        self.count = self.n*2*len(self.subjects)*len(self.names)
        require(0 < self.new <= LIMIT, 'Campaign over budget')

    def batches(self):
        for index, (arm, i, j, values) in enumerate(self.schedule):
            home, away = self.subjects[i], self.opponents[j]
            start = self.panel['start'] + (i*len(self.names)+j)*self.n
            for offset in range(0, self.n, 16):
                jobs = []
                for seed_idx in range(offset, min(self.n, offset+16)):
                    for side in (0, 1):
                        serial = (index*self.n+seed_idx)*2+side
                        jobs.append(dict(serial=serial, home=away if side else home, away=home if side else away,
                                         seed=start+seed_idx, side=side, params=values))
                yield jobs

    def run(self, execute):
        # Results must correspond to the original ordered pairs, including mirrors.
        done = 0
        for jobs, results in zip(self.batches(), execute(self.batches()), strict=True):
            for job, result in zip(jobs, results, strict=True):
                option = job['params'].get('puffer_option')
                require(result[:3] == [done, job['seed'], job['side']] and
                        len(result) == (5 if option else 4), 'Unpaired result')
                index, seed_idx = divmod(done//2, self.n)
                arm, i, j, values = self.schedule[index]
                seconds = values.get('poison_seconds', 8 if self.engine == TIDE24 else 3)
                require(result[3][2] <= seconds*result[3][1])
                power = values.get('poison_damage', 3 if self.engine == TIDE24 else 2)
                metrics = classic.scores(result[3], job['side'], 1, power,
                                         details=True, seconds=max(4, seconds))
                cell = self.results[arm][i][self.names[j]]
                if option:
                    validate_spikes(result[4], option, values.get('spike_effect'))
                    cell['spikes'] = [x+y for x,y in zip(cell['spikes'], result[4], strict=True)]
                cell['pairs'][seed_idx] += metrics[0]
                cell['totals'] = [x+y for x,y in zip(cell['totals'],metrics,strict=True)]
                done += 1
        require(done == self.new, 'Incomplete campaign')
        for arm, rows in self.results.items():
            for group in rows:
                for c in group.values():
                    validate_cell(c, self.n, self.settings[arm], self.engine)
        return dict(schema=1, id=self.plan['id'], engine=self.engine, source=self.plan['source'], panel=self.panel,
                    settings=self.settings, fields=FIELDS, games=done, per_arm=self.count,
                    reused=self.count*len(self.settings)-done, origin=self.origin, results=self.results)
