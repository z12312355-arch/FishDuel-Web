"""Local balance worker. Only verified cards and aggregate metrics can be published.
Python 3.10+, released Godot packs and a deployment descriptor (outside the website).
"""
import collections, datetime as dt, hashlib, itertools, json, math, os, sqlite3, statistics, subprocess, tempfile
from pathlib import Path
HERE=Path(__file__).resolve().parent

def encoded(x):return json.dumps(x,sort_keys=True,ensure_ascii=False,separators=(',',':'))
def digest(b):return hashlib.sha256(b).hexdigest()
def key(x):return digest(encoded(x).encode())
def clock():return dt.datetime.now(dt.timezone(dt.timedelta(hours=8)))

class EditionClosed(Exception):
 """The scheduled launch ended a pre-release worker's eligibility."""

def run_until(cmd,*,until=None,timeout,**kwargs):
 # Use one database-supplied deadline for all lanes, including queued batches.
 remaining=None if until is None else until-clock().timestamp()
 if remaining is not None and remaining<=0:raise EditionClosed()
 limited=remaining is not None and remaining<=timeout
 try:
  return subprocess.run(cmd,timeout=remaining if limited else timeout,**kwargs)
 except subprocess.TimeoutExpired as exc:
  if limited:raise EditionClosed() from exc
  raise

def load(p):return json.loads(Path(p).read_bytes())
def save(p,x):
 p=Path(p);tmp=p.with_suffix('.part')
 tmp.write_text(encoded(x),'utf8');os.replace(tmp,p)
def rate(rows):return sum(rows)/len(rows) if rows else None
def interval(rows):
 if len(rows)<2:return [0,1]
 v=rate(rows);e=1.96*statistics.stdev(rows)/math.sqrt(len(rows))
 return [max(0,v-e),min(1,v+e)]
class Lab:
 def __init__(self,settings,version,workers=1):
  self.cfg=settings
  d=settings['packs'][version]
  self.species=d['species'];self.engine=Path(d['path']);self.edition=version
  self.sha=digest(self.engine.read_bytes())
  if self.sha!=d['sha']:raise ValueError('Unverified release pack')
  self.rules=d['rules'];self.work=Path(settings['store'])
  self.work.mkdir(exist_ok=True,parents=True)
  self.db=sqlite3.connect(self.work/'games.sqlite',timeout=30)
  self.db.execute('pragma journal_mode=WAL')
  self.db.executescript('''
   create table if not exists bank(pack text,species text,variant integer,build text,primary key(pack,species,variant));
   create table if not exists bouts(pack text,a text,b text,seed integer,outcome text,primary key(pack,a,b,seed));
   create table if not exists runs(pack text,kind text,stamp text,finished text,primary key(pack,kind,stamp));
   create table if not exists results(pack text,stamp text,report text,primary key(pack,stamp));
  ''')
  self.workers=workers;self.fresh=0;self.hits=0
  self.bank={(s,v):json.loads(obj)for s,v,obj in self.db.execute('select species,variant,build from bank where pack=?',(self.sha,))}
  self.bank={k:x for k,x in self.bank.items() if k[0]!='common_goldfish' or x.get('shape') and x.get('fin')}
  self.cards={key(x['card']):x['card'] for x in self.bank.values()}
 def run_engine(self,jobs,script='batch.gd',budget=None):
  if script not in ('batch.gd','formula.gd','size_trial.gd','bite_trial.gd') and not (script in ('pair_probe.gd','contact_trial.gd','toxin_trial.gd') and self.rules==60):
   raise ValueError('Unknown offline script')
  timeout=60+len(jobs)*15
  if budget is not None:timeout=min(timeout,budget)
  with tempfile.TemporaryDirectory(dir=self.work)as folder:
   q=Path(folder);inp=q/'batch.json';out=q/'result.jsonl';save(inp,jobs)
   cmd=[self.cfg['godot'],'--headless','--path',str(q),'--main-pack',str(self.engine),'--log-file',str(q/'godot.log'),'-s',str(HERE/script),'--',str(inp),str(out)]
   env={k:v for k,v in os.environ.items() if k.upper() in ['PATH','SYSTEMROOT','TEMP','TMP','WINDIR']}
   env.update(APPDATA=folder,LOCALAPPDATA=folder,HOME=folder,XDG_DATA_HOME=folder)
   flags=(subprocess.CREATE_NO_WINDOW|subprocess.BELOW_NORMAL_PRIORITY_CLASS)if os.name=='nt'else 0
   r=run_until(cmd,cwd=q,env=env,capture_output=True,creationflags=flags,timeout=timeout,
               until=self.cfg.get('dual_until'))
   if r.returncode or b'SCRIPT ERROR' in r.stdout+r.stderr:raise RuntimeError((r.stdout+r.stderr)[-750:].decode(errors='replace'))
   result=[json.loads(line)for line in out.read_text('utf8').splitlines()]
   if len(result)!=len(jobs):raise RuntimeError('Incomplete Godot batch')
   return result
 def train(self,variants):
  todo=[(i,s,v)for i,s in enumerate(self.species)for v in variants if (s,v)not in self.bank]
  self.train_entries(todo)
 def train_entries(self,todo):
  if not todo:return
  for n in range(0,len(todo),96):
   group=todo[n:n+96]
   data=self.run_engine([dict(index=i,variant=v)for i,s,v in group])
   with self.db:
    for (i,s,v),x in zip(group,data):
     card=x['card']
     if card['species']!=s or card['rules']!=self.rules or len(x['actions'])!=12 or len(card['skill_ids'])!=2:raise ValueError('Invalid training')
     del x['payload']
     self.db.execute('insert or replace into bank values(?,?,?,?)',(self.sha,s,v,encoded(x)))
     self.bank[s,v]=x;self.cards[key(card)]=card
 def build(self,s,v):return key(self.bank[s,v]['card'])
 def play(self,jobs):
  import concurrent.futures as cf
  j=list(dict.fromkeys(jobs));cached={};missing=[]
  for a,b,s in j:
   if self.cards[a]['species']==self.cards[b]['species']:raise ValueError('mirror')
   row=self.db.execute('select outcome from bouts where pack=? and a=? and b=? and seed=?',(self.sha,a,b,s)).fetchone()
   if row:cached[a,b,s]=json.loads(row[0])
   else:missing.append((a,b,s))
  self.hits+=len(cached)
  def part(keys):
   return keys,self.run_engine([dict(home=self.cards[a],away=self.cards[b],seed=s)for a,b,s in keys])
  if missing:
   with cf.ThreadPoolExecutor(self.workers)as pool:
    for keys,logs in pool.map(part,[missing[i:i+40]for i in range(0,len(missing),40)]):
     with self.db:
      for k,x in zip(keys,logs):
       if x['winner']not in [-1,0,1]or x['ticks']<=0 or len(x['metrics'])!=2:raise ValueError('Invalid battle result')
       self.db.execute('insert or ignore into bouts values(?,?,?,?,?)',(self.sha,*k,encoded(x)))
       cached[k]=x
       self.fresh+=1
     print(self.edition,'saved',self.fresh,'remaining this round',len(missing)-len(cached)+len(j)-len(missing),flush=True)
  return {k:cached[k]for k in j}
 def close(self):self.db.close()
def paired(a,b,seeds):
 for s in seeds:
  yield a,b,s
  yield b,a,s
def score(log,side):
 return .5 if log['winner']==-1 else float(log['winner']==side)
def screen(lab,variants,refs,base=54010000,n=1):
 seeds=range(base,base+n)
 jobs=[];index={}
 for sp in lab.species:
  for v in variants:
   a=lab.build(sp,v)
   index[sp,v]=[(a,b)for rival,b in refs.items()if rival!=sp]
   for _,b in index[sp,v]:jobs.extend(paired(a,b,seeds))
 log=lab.play(jobs)
 return {(s,v):rate([score(log[keys],side)for a,b in pairs for seed in seeds for side,keys in enumerate([(a,b,seed),(b,a,seed)])]) for (s,v),pairs in index.items()}
def initialize(lab):
 lab.train(range(12))
 refs={s:lab.build(s,0)for s in lab.species}
 ranking=screen(lab,range(12),refs,n=2)
 for s in lab.species:print(s,sorted([(v,round(ranking[s,v],3))for v in range(12)],key=lambda x:-x[1])[:4],flush=True)
 return ranking


def choose(lab,ranking):
 output={}
 for s in lab.species:
  options=sorted([v for sp,v in ranking if sp==s],key=lambda v:(-ranking[s,v],v))
  top=options[0]
  regular=next(v for v in options if v!=top and v%5==0)
  alt=next(v for v in options if v not in [top,regular] and v%5 not in [top%5,0])
  prospect=next(v for v in sorted(options,reverse=True)if v not in [top,regular,alt])
  output[s]=[top,regular,alt,prospect]
 return output

def detail(lab,bouts):
 # Each card appears once per side. Keep hits as event counts, not cast rates.
 by_card={key(x['card']):x for x in lab.bank.values()}
 bins=collections.defaultdict(lambda:[0.0]*11)
 for (a,b,seed),rec in bouts.items():
  for who,h in enumerate([a,b]):
   card=lab.cards[h];data=by_card[h]
   labels=[('species',card['species']),('passive',card['passive']),('body',str(card['body'])),
    ('ultimate',card['ultimate']),('stat',['均衡','力量','耐久','機動','必殺'][data.get('route',data['variant']%5)])]
   if card['species']=='common_goldfish':
    labels.extend([('shape',data['shape']),('fin',data['fin'])])
   labels.extend(('skill',x)for x in card['skills'])
   stats=[1,score(rec,who)]+rec['metrics'][who]
   for label in labels:
    agg=bins[label]
    for i,val in enumerate(stats):agg[i]+=val
 return [dict(axis=a,name=n,games=int(g[0]),rate=round(g[1]/g[0],5),
  attack_hits=int(g[3]),attack_damage=round(g[4]/g[0],2),casts=int(g[5]),hits=int(g[6]),
  ult_damage=round(g[7]/g[0],2),skill_starts=int(g[9]),skill_hits=int(g[10]))for (a,n),g in sorted(bins.items())]
def evaluate(lab,pool,day,wide=False,quick=False,archive=(),seed_count=None,distribute=None,shift=0):
 chosen={s:lab.build(s,pool[s][0])for s in lab.species}
 # Shift two seeds daily. Weekly checks add 48 pairs to the daily sample.
 offset=shift+2*(dt.date.fromisoformat(day)-dt.date(2026,12,22)).days
 seeds=range(54600001+offset,54600001+offset+(seed_count or (4 if quick else 64 if wide else 16)))
 duels=list(itertools.combinations(lab.species,2))
 def versus(a,b,raw,seedlist):
  sample=[(score(raw[(a,b,i)],0)+score(raw[(b,a,i)],1))/2 for i in seedlist]
  return sample
 def stats(sample):
  low,high=interval(sample);p=rate(sample)
  # Avoid a zero-width interval, e.g. sixteen wins out of sixteen.
  n=len(sample);c=1.96**2;mid=(n*p+c/2)/(n+c)
  span=1.96*math.sqrt(n*p*(1-p)+c/4)/(n+c)
  low=max(0,min(low,mid-span));high=min(1,max(high,mid+span))
  return dict(rate=round(p,5),games=len(sample)*2,low=round(low,5),high=round(high,5),counter=p>=.6 and low>.5)
 battles=list(k for s,t in duels for k in paired(chosen[s],chosen[t],seeds))
 general_jobs=[j for i in range(4)for s,t in duels for j in paired(lab.build(s,pool[s][i]),lab.build(t,pool[t][i]),range(55000001+shift,55000003+shift))]
 if wide:
  candidates=[(s,t,v)for s,t in itertools.permutations(chosen,2)for v in pool[t][1:]]
  probes=range(54800001+shift,54800005+shift)
  search=[j for s,t,v in candidates for j in paired(lab.build(t,v),chosen[s],probes)]
  if distribute:distribute.preview(battles+general_jobs+search)
 log=lab.play(battles)
 matrix={};summary={};counters={}
 for s,a in chosen.items():
  sets={t:versus(a,b,log,seeds)for t,b in chosen.items() if s!=t}
  matrix[s]={t:stats(w)for t,w in sets.items()}
  avg=stats([rate(col)for col in zip(*sets.values())]);avg['games']*=len(sets)
  summary[s]=avg
 for s in chosen:
  counters[s]=[dict(species=t,variant=pool[t][0],**matrix[t][s])for t in chosen if t!=s and matrix[t][s]['counter']]
 if wide:
  # Search two additional challengers per species on a separate held-out seed set.
  exam=lab.play(search)
  picks=sorted(candidates,key=lambda x:-rate(versus(lab.build(x[1],x[2]),chosen[x[0]],exam,probes)))
  check=range(54900001+shift,54900065+shift)
  challengers={s:[row for row in picks if row[0]==s][:2] for s in chosen}
  if distribute:
   final=[k for s in chosen for _,t,v in challengers[s] for k in paired(lab.build(t,v),chosen[s],check)]
   extend=lab.rules==58 or any(z['rate']<=.425 or z['rate']>=.60 or not counters[s] for s,z in summary.items())
   if extend:
    final.extend(k for s,t in duels for k in paired(chosen[s],chosen[t],range(seeds.stop,seeds.start+256)))
   distribute.verify(final)
   # Replay the shared cache to give all opponents the same seed set and weight.
   return evaluate(lab,pool,day,wide=True,seed_count=256 if extend else 64,archive=archive,shift=shift)
  for s in chosen:
   for _,t,v in challengers[s]:
    a=lab.build(t,v);b=chosen[s]
    val=stats(versus(a,b,lab.play(paired(a,b,check)),check))
    if val['counter']:counters[s].append(dict(species=t,variant=v,card=lab.bank[t,v]['card'],**val))
 for s,z in summary.items():
  del z['counter']
  z['status']=('sample' if len(seeds)<16 else 'weak' if z['rate']<.4 and z['high']<.4 else
    'strong' if wide and not counters[s] and z['rate']>=.5 else 'watch' if z['low']<.4 or not counters[s] else 'ok')
  z['variant']=pool[s][0]
  z['below40']=z['rate']<.4
  entry=lab.bank[s,pool[s][0]]
  z['card']=entry['card']
  z['look']=''.join([entry.get('shape',''),entry.get('fin','')])
 # Separate the general training panel from the fixed-strongest matrix.
 general=dict(archive)
 if not general:
  general=lab.play(general_jobs)
 return dict(ed=lab.edition,rules=lab.rules,engine=lab.sha,as_of=clock().isoformat(),day=day,
   builds=len(lab.bank),pool=pool,summary=summary,matrix=matrix,counters=counters,metrics=detail(lab,general),
   reviewed=wide,samples=len(general),matches=len(log),
   cached=lab.db.execute('select count(*) from bouts where pack=?',(lab.sha,)).fetchone()[0],
   reused=lab.hits,new=lab.fresh)
def bootstrap(lab):
 ranking=initialize(lab)
 return choose(lab,ranking)
def snapshot(lab,pool,report):
 cards=[dict(species=s,lane=i,card=lab.bank[s,v]['card']) for s,vs in pool.items()for i,v in enumerate(vs)]
 envelope=dict(report=report,cards=cards)
 save(lab.work/('deploy-'+lab.edition+'.json'),envelope)
 with lab.db:
  lab.db.execute('insert or replace into results values(?,?,?)',(lab.sha,report['day'],encoded(report)))
 return envelope
