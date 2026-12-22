"""Server and isolated test runs share selection, seed hold-outs and hourly accounting."""
import datetime as dt
import json

from worker import choose, clock, evaluate, load, screen, paired, snapshot


def completed(lab, kind, stamp):
    return lab.db.execute(
        "select 1 from runs where pack=? and kind=? and stamp=?",
        (lab.sha, kind, stamp)).fetchone() is not None


def finish(lab, kind, stamp):
    with lab.db:
        lab.db.execute('insert or replace into runs values(?,?,?,?)',
                       (lab.sha, kind, stamp, clock().isoformat()))


def reselect(lab, wide, distribute=None, shift=0):
    # The opponent set is fixed across hours, keeping initial scores comparable.
    variants = sorted({v for _, v in lab.bank})
    refs = {s: lab.build(s, variants[0]) for s in lab.species}
    scores = screen(lab, variants, refs, base=54010000+shift, n=2)
    pool = choose(lab, scores)
    # Re-rank finalists against other species' leaders, with new seeds. Hold
    # evaluation seeds back entirely from training and challenger selection.
    opponents = {s: lab.build(s, pool[s][0]) for s in lab.species}
    size = 8 if wide else 4
    by_species = {}
    for sp in lab.species:
        finalists = sorted(variants, key=lambda v: (-scores[sp, v], v))[:size]
        jobs = {}
        for v in finalists:
            jobs[v] = [key for s, other in opponents.items() if s != sp
                       for key in paired(lab.build(sp, v), other, range(54300001+shift, 54300001+shift+size))]
        by_species[sp] = jobs
    tasks = (k for jobs in by_species.values() for group in jobs.values() for k in group)
    records = distribute(tasks) if distribute else lab.play(tasks)
    for sp, jobs in by_species.items():

        def points(v):
            total = 0
            for i, key in enumerate(jobs[v]):
                winner = records[key]['winner']
                total += .5 if winner == -1 else int(winner == i % 2)
            return total
        best = max(jobs, key=points)
        scores[sp, best] = 2
    return choose(lab, scores)


def sample_hour(lab, now):
    hour = now.strftime('%Y-%m-%dT%H')
    # Derive a stable variant per time slot. A crash before "finish" resumes the
    # same cards and orders. Sleeping PCs never accumulate a backlog of jobs.
    start = dt.date.fromisoformat(lab.cfg['epoch'])
    variant = 12 + (now.date() - start).days * 24 + now.hour
    if variant < 12:
        raise ValueError('Check the clock and lab epoch')
    if not completed(lab, 'hour', hour):
        lab.train([0, variant])
        refs = {s: lab.build(s, 0) for s in lab.species}
        screen(lab, [variant], refs, n=2)
        finish(lab, 'hour', hour)


def tick(lab, now, review=False, weekly=True):
    day = now.date().isoformat()
    lab.train(range(12))
    sample_hour(lab, now)
    row = lab.db.execute('select report from results where pack=? and stamp=?',
                         (lab.sha, day)).fetchone()
    current = json.loads(row[0]) if row else None
    wide = review or (weekly and now.weekday() == 6)
    if (current is None or not current.get('finalists')
            or (wide and not current['reviewed'])):
        pool = reselect(lab, wide)
        current = evaluate(lab, pool, day, wide=wide)
        current['finalists'] = 8 if wide else 4
        snapshot(lab, pool, current)
    # Repair a missing disk export from the transactional local copy.
    path = lab.work / ('deploy-' + lab.edition + '.json')
    expected = { (s,i): lab.bank[s,v]['card'] for s,vs in current['pool'].items()
                 for i,v in enumerate(vs) }
    try:
        packet = load(path)
        cards = packet['cards']
        if (packet['report'] == current and len(cards) == len(expected)
                and {(e['species'], e['lane']): e['card'] for e in cards} == expected):
            return packet
    except (FileNotFoundError, json.JSONDecodeError, KeyError, TypeError):
        pass
    return snapshot(lab, current['pool'], current)
