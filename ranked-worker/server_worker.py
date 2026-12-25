"""One GitHub-hosted run. Only transient files live on the runner."""
import base64
import datetime as dt
import random
import json
import os
from pathlib import Path
import sys
import tempfile
import time
import urllib.parse
import urllib.request
import zlib

from cycle import sample_hour, tick
from worker import Lab, encoded, key, EditionClosed

GATE = 'https://myfishking.vercel.app/api/ranked-lab'
BUCKET_HOST = 'cpxfavsrpawykhghsydo.supabase.co'
SCHOOLS = ['common_goldfish', 'shark', 'sunfish', 'swordfish', 'electric_eel']
ENGINES = {
    60: ('trial-c', '2e878c037ffeb2a35c66e59eff22aa32f388cc345ec1666b0a9955da1194e652'),
    58: ('0.5.6', '8fbbbb7e6dd4f6e9e3bd110c0405bd022a8bbf1dd40b62764e3c4fca1d882198'),
    59: ('0.6.0', '35e42bfc055fb822b5c941a783dd3bd07c02404e5c81ccc8dcf8f737fb759745'),
}


def checkpoint(lab, bank_after=0, bouts_after=0, compact=False):
    rows = {}
    for table, fields in (('bank', 'species,variant,build'), ('bouts', 'a,b,seed,outcome')):
        after = bank_after if table == 'bank' else bouts_after
        rows[table] = list(lab.db.execute(
            f'select {fields} from {table} where pack=? and rowid>? order by rowid',
            (lab.sha, after)))
    if compact:
        # A full tournament has no subsequent cache readers. Preserve every ordered
        # winner and seed, and retain hit details for the descriptive sample.
        names, games = {}, []
        for a,b,seed,raw in rows.pop('bouts'):
            x=json.loads(raw)
            item=[names.setdefault(a,len(names)),names.setdefault(b,len(names)),seed,x['winner'],x['ticks']]
            if 300 <= seed % 100000 < 345:
                item.append(x['metrics'])
            games.append(item)
        rows.update(names=list(names), games=games)
    return base64.b64encode(zlib.compress(encoded(rows).encode(), level=6)).decode('ascii')


def compact_checkpoint(lab, bank_after=0, bouts_after=0):
    return checkpoint(lab,bank_after,bouts_after,compact=True)


def restore(lab, blob):
    decoder = zlib.decompressobj()
    payload = decoder.decompress(base64.b64decode(blob, validate=True), 24000000)
    if not decoder.eof or decoder.unused_data:
        raise ValueError('Invalid archive')
    rows = json.loads(payload)
    if 'games' in rows:
        names=rows['names']
        rows['bouts']=[]
        for i,j,seed,winner,ticks,*metrics in rows['games']:
            if min(i,j)<0 or i==j or winner not in (-1,0,1) or ticks<=0:
                raise ValueError('Invalid compact outcome')
            outcome=dict(winner=winner,ticks=ticks)
            if metrics:
                outcome['metrics']=metrics[0]
            rows['bouts'].append((names[i],names[j],seed,encoded(outcome)))
    with lab.db:
        for s, v, raw in rows['bank']:
            data = json.loads(raw)
            card = data['card']
            if (s not in lab.species or card['species'] != s or data['variant'] != v
                    or card['rules'] != lab.rules or len(data['actions']) != 12 or 'payload' in data):
                raise ValueError('Invalid cached build')
            if (s, v) in lab.bank and lab.bank[s, v] != data:
                old = lab.bank[s,v]
                # Pre-lab exports omitted these two unused labels on non-goldfish.
                # Never relax card, action, seed, or goldfish appearance equality.
                if (s == 'common_goldfish' or
                        (dict(shape='',fin='') | old) != (dict(shape='',fin='') | data)):
                    raise ValueError('Build conflict')
                data = old
            lab.bank[s, v] = data
            lab.cards[key(card)] = card
        lab.db.executemany('insert or ignore into bank values(?,?,?,?)',
                           ((lab.sha, *row) for row in rows['bank']))
        lab.db.executemany('insert or ignore into bouts values(?,?,?,?,?)',
                           ((lab.sha, *row) for row in rows['bouts']))


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def fetch(url, headers, data=None):
    request = urllib.request.Request(url, data=data, headers=headers)
    with urllib.request.build_opener(NoRedirect).open(request, timeout=90) as resp:
        return resp.read()


def request_once(rules, op, data=None):
    # Each call obtains its own short-lived GitHub identity. The job never has
    # a database credential, and URLs and tokens are excluded from logs.
    uri = os.environ['ACTIONS_ID_TOKEN_REQUEST_URL'] + '&' + urllib.parse.urlencode({'audience': GATE})
    auth = 'Bearer ' + os.environ['ACTIONS_ID_TOKEN_REQUEST_TOKEN']
    body = encoded(dict(op=op, rules=rules, data=data or {})).encode()
    for attempt in range(3):
        try:
            jwt = json.loads(fetch(uri, {'Authorization': auth}))['value']
            result = json.loads(fetch(GATE, {'Authorization': 'Bearer ' + jwt,
                                             'Content-Type': 'application/json'}, body))
            if not isinstance(result, dict):
                raise ValueError('Invalid response type')
            return result
        except (OSError, ValueError, KeyError):
            if attempt == 2:
                raise
            time.sleep(4 * (attempt + 1))


def rpc(rules,op,data=None):
    for attempt in range(9):
        reply=request_once(rules,op,data)
        if not reply.get('throttle'):
            return reply
        if attempt<8:
            time.sleep(random.uniform(35,60))
    raise TimeoutError('Production remains busy')


# Reserve a full review window before starting an optional trial (normally
# 35-36 minutes, plus setup and queueing). No individual games are preempted.
TRIAL_WINDOW = 45 * 60


def continuous_plan(rules, trial_enabled=None, *, after_wait=False):
    if rules not in ENGINES:
        raise ValueError('Unknown edition')
    # Check the public, non-cached version RPC before scheduling compute.
    for attempt in range(3):
        start=time.monotonic()
        try:
            status=json.loads(fetch(GATE.rsplit('/',1)[0]+'/game-content',{}))
            if status.get('version') in ('0.5.0','0.6.0','0.7.0') and time.monotonic()-start<2.5:
                break
        except (OSError, ValueError):
            pass
        if attempt<2:
            time.sleep(15)
    else:
        return 'pause'
    state=None
    if trial_enabled is not None and rules in (58,60):
        # This branch has one workflow-level concurrency slot. A handoff never
        # loads the other stream's cards, referee or encrypted checkpoints.
        if status['version']=='0.5.0':
            four=request_once(58,'state',{'continuous':True,'cached':True})
            if four.get('skip'):
                return ''
            if four.get('throttle') or four.get('in_progress'):
                return 'pause'
            if (four.get('edition'),four.get('engine'))!=ENGINES[58]:
                raise ValueError('Unverified live release')
            delay=four.get('four_wait')
            if type(delay) is not int or not 0<=delay<=7200:
                raise ValueError('Invalid four-species schedule')
            # If the next four-fish start would be after the opening, the
            # isolated trial can continue across it without an idle wait.
            closes=four.get('four_ends_in')
            if delay>=TRIAL_WINDOW or (type(closes) is int and delay>=closes):
                if not trial_enabled:
                    return ''  # Rechecked by scheduled maintenance.
                if rules==58:
                    return 'handoff6'
            elif rules==60:
                return 'handoff4'
            elif delay:
                if after_wait:
                    return 'pause'
                # Only this small plan job waits. Recheck load, engine, clock
                # and the opening gate before allocating ten review workers.
                time.sleep(delay)
                return continuous_plan(rules,trial_enabled,after_wait=True)
            else:
                state=four
        elif rules==58:
            return 'handoff6' if trial_enabled else ''
        if rules==60 and not trial_enabled:
            return ''
    if state is None:
        state=request_once(rules,'state',{'continuous':True,'cached':True})
    if state.get('skip'):
        return ''
    if state.get('throttle') or state.get('in_progress'):
        return 'pause'
    if (state.get('edition'),state.get('engine'))!=ENGINES[rules]:
        raise ValueError('Unverified release')
    return 'review4' if rules==58 else 'review'


def record_failure(rules):
    batch=os.environ['GITHUB_RUN_ID']+'-'+os.environ['GITHUB_RUN_ATTEMPT']
    reply=request_once(rules,'commit',dict(failed_run=batch,engine=ENGINES[rules][1],continuous=True))
    if not reply.get('skip') and not reply.get('done'):
        raise RuntimeError('Failure status not recorded')


def compute(lab, state, call):
    slot = state['slot']
    now = dt.datetime.strptime(slot, '%Y-%m-%dT%H').replace(tzinfo=dt.timezone(dt.timedelta(hours=8)))
    if state['daily']:
        after = ''
        while True:
            chunk = call(lab.rules, 'load', {'after': after})['rows']
            if not chunk:
                break
            for name, blob in chunk:
                if name <= after:
                    raise ValueError('Non-increasing checkpoint cursor')
                restore(lab, blob)
                after = name
    # The base reference in hourly deltas is deterministic. Repeated rows are
    # collapsed at restore. Only new results are checkpointed.
    offsets = [lab.db.execute(f'select coalesce(max(rowid),0) from {table}').fetchone()[0]
               for table in ('bank', 'bouts')]
    if state['daily']:
        packet = tick(lab, now, weekly=lab.rules != 59)
        packet['report']['source'] = 'runner'
        packet['report']['as_of'] = dt.datetime.now(dt.timezone.utc).isoformat()
    else:
        sample_hour(lab, now)
        packet = None
    update = dict(slot=slot, engine=lab.sha, simulated=lab.fresh, reused=lab.hits,
                  builds=len(lab.bank)-offsets[0], payload=checkpoint(lab, *offsets))
    if packet:
        update['packet'] = packet
    if len(encoded(update).encode()) >= 2400000:
        raise ValueError('Result batch too large')
    reply = call(lab.rules, 'commit', update)
    if not reply.get('done'):
        raise RuntimeError('Commit not confirmed')
    return lab.fresh, lab.hits


def plan():
    # The live roster goes first. The preview is picked up by the following tick.
    # Never download a private pack on this lightweight scheduler job.
    for rules in (58,59):
        state = rpc(rules, 'state', {'check_champions': True,'cached':True})
        if state.get('skip'):
            continue
        if (state.get('edition'),state.get('engine')) != ENGINES[rules]:
            raise ValueError('Unverified release')
        if state.get('due'):
            return 'review4' if rules==58 else 'review'
    return ''


def warm(rules=59):
    # Called only by the serialized preflight, never by the ten readers.
    from private_exchange import node
    from worker import digest
    if rules not in (59,60):raise ValueError('Not private')
    expected=ENGINES[rules][1]
    state=rpc(rules,'state',dict(cache_seed=expected,continuous=True))
    if state.get('done') or state.get('skip') or state.get('engine')!=expected:
        raise RuntimeError('Cache warming deferred')
    link=state.pop('url')
    target=urllib.parse.urlsplit(link)
    if (target.scheme!='https' or target.netloc!=BUCKET_HOST
            or not target.path.startswith('/storage/v1/object/sign/')):
        raise ValueError('Invalid pack location')
    with tempfile.TemporaryDirectory() as tmp:
        data=fetch(link,{})
        if digest(data)!=expected:raise ValueError('Unverified pack')
        plain=Path(tmp)/'private.pck'
        plain.write_bytes(data)
        node('seal',['seal',expected,plain,Path('.lab-sealed')/'referee.bin'])
    print('One authorized referee download sealed for reuse.')


def roster_for(rules,state):
    if rules!=60:
        return SCHOOLS[:4 if rules==58 else 5]
    import formula
    import re
    extra=state['trial_species']
    points=state['trial_base']
    if (not state.get('single_edition') or state.get('dual_until') is not None
            or not re.fullmatch('[a-z][a-z_]{1,39}',extra) or extra in SCHOOLS
            or len(points)!=4 or any(type(v)!=int or not 5<=v<=115 for v in points) or sum(points)!=200):
        raise ValueError('Invalid isolated roster')
    formula.BASE[5:]=[points]
    return SCHOOLS+[extra]


def run(rules, lane=None):
    if rules==60 and lane is None:
        raise ValueError('No hourly samples or sparring in the trial')
    from private_exchange import Exchange,open_referee
    version, expected = ENGINES[rules]
    parallel = lane is not None
    if parallel:
        # Spread authentication and database connections over several seconds.
        time.sleep(lane*.65)
        batch = os.environ['GITHUB_RUN_ID'] + '-' + os.environ['GITHUB_RUN_ATTEMPT']
        from champions import METHOD
        from formula import FormulaReview
        exchange=Exchange(rules,expected,lane,batch,rpc)
        state=exchange.state(METHOD)
        if not state.get('skip') and state.get('review_id') != batch:
            raise RuntimeError('Review unavailable')
    else:
        state = rpc(rules, 'state', {'cached':True})
    if state.get('skip') or state.get('done'):
        print('No outstanding work for this time slot.')
        return
    if state.get('edition') != version or state.get('engine') != expected:
        raise ValueError('Unverified engine')
    with tempfile.TemporaryDirectory() as tmp:
        pack = Path('care-runtime/referee.pck').resolve()
        if rules in (59,60):
            pack = Path(tmp) / 'referee.pck'
            open_referee(pack,expected)
            print('Authenticated referee cache hit. Origin downloads: 0',flush=True)
        cfg = dict(godot=os.environ['LAB_GODOT'], store=tmp, epoch='2026-12-22', dual_until=state.get('dual_until'),
                   packs={version: dict(path=str(pack), rules=rules, sha=expected,
                                        species=roster_for(rules,state))})
        lab = Lab(cfg, version, workers=4 if parallel else 2)
        try:
            if parallel:
                FormulaReview(lab, lane, batch, exchange, compact_checkpoint, restore, state).run()
                return
            fresh, cached = compute(lab, state, rpc)
            print('Simulation batch committed.', fresh, 'new,', cached, 'reused.')
        except EditionClosed:
            if parallel:exchange.retire()
            print('Pre-release work retired. No partial report published.',flush=True)
        finally:
            lab.close()


if __name__ == '__main__':
    try:
        if sys.argv[1] in ('plan','continuous'):
            task=continuous_plan(int(sys.argv[2]),os.getenv('TRIAL_ENABLED')=='true') if sys.argv[1]=='continuous' else plan()
            with open(os.environ['GITHUB_OUTPUT'],'a',encoding='utf8') as output:
                print('task='+task,file=output)
        elif sys.argv[1] == 'failure':
            record_failure(int(sys.argv[2]))
        elif sys.argv[1] == 'warm':
            warm(int(sys.argv[2]) if len(sys.argv)>2 else 59)
        elif sys.argv[1]=='trial':
            run(60, int(sys.argv[2]))
        elif sys.argv[1] in ('review', 'review4'):
            run(58 if sys.argv[1] == 'review4' else 59, int(sys.argv[2]))
        else:
            run(int(sys.argv[1]))
    except Exception as exc:
        # Do not print signed URLs, simulation inputs, job identities or stack locals.
        import traceback
        location = traceback.extract_tb(exc.__traceback__)
        lines = [Path(f.filename).name+':'+str(f.lineno) for f in location if Path(f.filename).name in
                 ('server_worker.py', 'parallel_review.py', 'cycle.py', 'worker.py','champions.py','formula.py','private_exchange.py','shared_pool.py')]
        print('Worker stopped:', type(exc).__name__, getattr(exc, 'code', ''), 'stage', '.'.join(lines))
        sys.exit(1)
