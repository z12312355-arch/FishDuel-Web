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


class Exchange:
    def __init__(self,rules,engine,lane,batch,remote):
        self.rules,self.engine,self.lane,self.batch,self.remote=rules,engine,lane,batch,remote
        self.scope=f'{batch}-{rules}'
        self.mine={}
        self.receipts=[]
        self.frozen=None
        self.study_part=None
        self.study_parts=[]
        self.until=None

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
            return self.request(op,d)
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
            if len(encoded(packet).encode())>2350000:
                raise ValueError('Oversized final report')
            return self.request(op,packet)
        if phase>=5:
            raise ValueError('Unknown phase')
        if op=='commit':
            if phase==0 and self.study_part is not None:
                d=dict(d,size_trial=self.study_part)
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
        if phase==0 and self.lane==0:
            self.study_parts=[part.get('size_trial') for part in parts]
        return dict(rows=rows,more=False)
