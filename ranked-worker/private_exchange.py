"""Keep all live synchronization in one hosted run, outside production."""
import json
import os
import subprocess
import tempfile
from pathlib import Path

from worker import encoded, digest, run_until, EditionClosed

HERE=Path(__file__).resolve().parent
LANES=10


def node(module,args,timeout=90,until=None):
    # Use the bundled action runtime. Godot gets its own minimal environment
    # from Lab.run_engine and never receives the encryption key or job token.
    script=HERE/'exchange'/(module+'.cjs')
    p=run_until([os.environ.get('LAB_NODE','node'),str(script),*map(str,args)],
                     stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,
                     timeout=timeout,until=until)
    if p.returncode:
        print('Private exchange failed:',module,args[1] if module=='transfer' else args[0],
              args[3] if module=='transfer' else '',flush=True)
        raise RuntimeError('Hosted exchange failed')


def open_referee(target,expected):
    node('seal',['open',expected,target,Path('.lab-sealed')/'referee.bin'])


def read_inputs(engine,filename):
    if not filename or not Path(filename).is_file():
        return None
    try:
        with tempfile.TemporaryDirectory() as tmp:
            plain=Path(tmp)/'source.json'
            node('inputs',['open',engine,plain,filename])
            if plain.is_file():
                data=json.loads(plain.read_bytes())
                if isinstance(data,list) and len(data)==2 and all(isinstance(v,str) and v for v in data):
                    return data
    except (OSError,ValueError,RuntimeError,subprocess.TimeoutExpired):
        pass
    return None


def write_inputs(engine,filename,base,cache):
    try:
        with tempfile.TemporaryDirectory() as tmp:
            plain=Path(tmp)/'source.json'
            plain.write_bytes(encoded([base,cache]).encode())
            node('inputs',['seal',engine,plain,filename])
    except (OSError,RuntimeError,subprocess.TimeoutExpired):
        print('Input cache unavailable. Next round will request fresh data.')


class Exchange:
    def __init__(self,rules,engine,lane,batch,remote):
        self.rules,self.engine,self.lane,self.batch,self.remote=rules,engine,lane,batch,remote
        self.scope=f'{batch}-{rules}'
        self.mine={}
        self.receipts=[]
        self.frozen=None
        self.study_part=None
        self.study_parts=[]
        self.contact_cache=None
        self.toxin_part=self.stronger_part=self.toxin_cache=None
        self.toxin_parts,self.stronger_parts=[],[]
        self.benchmark_part=None
        self.benchmark_parts=[]
        self.until=None
        self.input_file=os.environ.get('LAB_INPUT_CACHE') if lane==0 else None
        self.base=None

    def upload(self,name,value):
        with tempfile.TemporaryDirectory() as scratch:
            Path(scratch,'input.json').write_bytes(encoded(value).encode())
            node('transfer',[scratch,'send',self.scope,name],210)

    def download(self,names):
        with tempfile.TemporaryDirectory() as scratch:
            node('transfer',[scratch,'receive',self.scope,*names],1010,until=self.until)
            return [json.loads(Path(scratch,k+'.json').read_bytes()) for k in names]

    def state(self,method):
        if self.lane==0:
            identity=dict(review_id=self.batch,lane=0,engine=self.engine,method=method,cached=True)
            self.current=self.remote(self.rules,'state',identity)
            self.current.pop('url',None)
            self.until=self.current.get('dual_until')
            if self.current.get('skip'):self.retire()
            return self.current
        [msg]=self.download(['roster'])
        self.roster=msg['roster']
        self.until=msg['state'].get('dual_until')
        return msg['state']

    def retire(self):
        # Release lanes waiting for a roster when the event opens during setup.
        if self.lane==0 and self.frozen is None:
            self.upload('roster',dict(roster=None,state={'skip':True}))

    def request(self,op,data):
        reply=self.remote(self.rules,op,data)
        if reply.get('retired') or (reply.get('skip') and self.until is not None):
            raise EditionClosed()
        return reply

    def __call__(self,rules,op,d):
        if (rules!=self.rules or d['review_id']!=self.batch or d['lane']!=self.lane
                or d['engine']!=self.engine):
            raise ValueError('Inconsistent worker identity')
        mode=d.get('formula')
        if mode=='source' and op=='load' and self.lane==0:
            saved=read_inputs(self.engine,self.input_file)
            query=dict(d)
            if saved:
                query['input_hash']=digest((':'.join(saved)).encode())
            source=self.request(op,query)
            if source.get('reuse_inputs') is True:
                if not saved:
                    raise ValueError('Unverified input reuse')
                source=dict(source,base=saved[0],cache=saved[1])
                print('Approved input cache hit. Reused bytes:',sum(map(len,saved)),flush=True)
            elif self.input_file:
                print('Fresh formula inputs received.',flush=True)
            self.base=source.get('base')
            return source
        if mode=='freeze' and op=='commit' and self.lane==0:
            self.frozen=dict(roster=d['roster'],cache=d['cache'])
            self.upload('roster',dict(roster=d['roster'],state=self.current))
            return {'done':True}
        if mode=='roster' and op=='load' and self.lane!=0:
            return {'roster':self.roster}
        phase=d['phase']
        if mode is not None or phase not in range(6):
            raise ValueError('Invalid relay operation')
        if op=='commit' and phase==5 and self.lane==0:
            if len(self.receipts)!=50 or self.frozen is None:
                raise ValueError('Missing hosted receipts')
            packet=dict(d,formula='relay',receipts=self.receipts,**self.frozen)
            packet['report']=dict(d['report'],transport='sealed-v1')
            if 'toxin_trial' in packet['report']:
                if self.toxin_cache and len(encoded(dict(packet,cache=self.toxin_cache)).encode())<=2350000:
                    self.frozen['cache']=packet['cache']=self.toxin_cache
                    print('One-time comparison verified',flush=True)
                else:
                    packet['report'].pop('toxin_trial')
                    print('Optional comparison omitted for transfer budget',flush=True)
            if 'contact_trial' in packet['report']:
                if self.contact_cache and len(encoded(dict(packet,cache=self.contact_cache)).encode())<=2350000:
                    self.frozen['cache']=packet['cache']=self.contact_cache
                    print('One-time contact comparison verified',flush=True)
                else:
                    packet['report'].pop('contact_trial')
                    print('Contact study omitted for transfer budget',flush=True)
            if 'pair_probe' in packet['report'] and len(encoded(packet).encode())>2350000:
                packet['report'].pop('pair_probe')
                print('Optional paired comparison skipped for transfer budget',flush=True)
            if 'benchmark' in packet['report'] and len(encoded(packet).encode())>2350000:
                packet['report'].pop('benchmark')
                print('Rematches omitted for transfer budget',flush=True)
            if len(encoded(packet).encode())>2350000:
                raise ValueError('Oversized final report')
            result=self.request(op,packet)
            if result.get('done') and self.input_file and self.base and not result.get('skip'):
                write_inputs(self.engine,self.input_file,self.base,self.frozen['cache'])
            return result
        if phase>=5:
            raise ValueError('Unknown phase')
        if op=='commit':
            if phase==0 and self.toxin_part is not None:
                d=dict(d,toxin_trial=self.toxin_part)
            if phase==1 and self.stronger_part is not None:
                d=dict(d,toxin_extra=self.stronger_part)
            if phase==0 and self.study_part is not None:
                d=dict(d,size_trial=self.study_part)
            if phase==0 and self.benchmark_part is not None:
                d=dict(d,benchmark=self.benchmark_part)
            self.mine[phase]=d
            self.upload(f'part-{phase}-{self.lane}',d)
            return {'done':True}
        if op!='load' or d['after']!=-1 or phase not in self.mine:
            raise ValueError('Out-of-order relay')
        others=[f'part-{phase}-{n}'for n in range(LANES) if n!=self.lane]
        parts=self.download(others)
        parts.insert(self.lane,self.mine.pop(phase))
        rows=[]
        for lane,item in enumerate(parts):
            if (item['lane']!=lane or item['phase']!=phase or item['plan']!=parts[0]['plan']
                    or item['engine']!=self.engine or item['review_id']!=self.batch
                    or item['method']!=d['method']):
                raise ValueError('Divergent partition')
            rows.append([lane,item['payload']])
            self.receipts.append(dict(phase=phase,lane=lane,plan=item['plan'],
                digest=digest(item['payload'].encode()),simulated=item['simulated'],reused=item['reused']))
        if phase==0 and self.rules==60:
            self.toxin_parts=[part.get('toxin_trial') for part in parts]
        if phase==1 and self.lane==0 and self.rules==60:
            self.stronger_parts=[part.get('toxin_extra') for part in parts]
        if phase==0 and self.lane==0:
            self.study_parts=[part.get('size_trial') for part in parts]
            self.benchmark_parts=[part.get('benchmark') for part in parts]
        return dict(rows=rows,more=False)
