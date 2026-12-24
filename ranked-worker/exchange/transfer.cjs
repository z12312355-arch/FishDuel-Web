"use strict";
const fs=require("node:fs");
const path=require("node:path");
const {seal,open}=require('./seal.cjs');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const check=b=>{if(!b) throw Error('Invalid exchange');};
async function transfer(client,dir,action,keys,scope,wait=sleep){
  const ids=keys.map(k=>'lab-'+scope+'-'+k);
  const aad=id=>'checkpoint/v1/'+id;
  if(action==='send'){
    check(keys.length===1);
    const file=path.join(dir,'segment.bin');
    const src=fs.readFileSync(path.join(dir,'input.json'));
    check(src.length<2400000);
    fs.writeFileSync(file,seal(src,aad(ids[0])),{flag:'wx',mode:0o600});
    const result=await client.uploadArtifact(ids[0],[file],dir,{compressionLevel:0,retentionDays:1});
    check(result.id);
    return;
  }
  check(action==='receive');
  const deadline=Date.now()+900000;
  let errors=0;
  for(let n=0;Date.now()<deadline;n++){
    let all;
    try{all=(await client.listArtifacts()).artifacts;}
    catch{if(++errors>4)throw Error('List error');await sleep(7000);continue;}
    const active=new Map(all.filter(a=>ids.includes(a.name)).map(a=>[a.name,a]));
    if(active.size!==ids.length){
      await sleep(Math.min(30000,7000+n*3500)+Math.random()*3000);
      continue;
    }
    const pending=ids.slice();
    async function pull(){
      while(pending.length){
        const id=pending.shift(),i=ids.indexOf(id);
        const artifact=active.get(id);
        check(artifact.id && artifact.size<3000000);
        // Retry only an unavailable transfer, never a failed integrity check.
        // Keep the immutable artifact ID and isolate any partially written files.
        let file;
        for(let attempt=0;attempt<3;attempt++){
          const target=path.join(dir,'sealed-'+i+'-'+attempt);
          fs.mkdirSync(target,{mode:0o700});
          file=path.join(target,'segment.bin');
          try{
            await client.downloadArtifact(artifact.id,{path:target});
            if(!fs.existsSync(file))throw Error('Missing segment');
            break;
          }catch{
            const backoff=2000*2**attempt+Math.floor(Math.random()*1000);
            if(attempt===2 || Date.now()+backoff>=deadline)throw Error('Download unavailable');
            await wait(backoff);
          }
        }
        const st=fs.lstatSync(file);
        check(st.isFile() && st.size<2500000);
        const output=open(fs.readFileSync(file),aad(id));
        fs.writeFileSync(path.join(dir,keys[i]+'.json'),output,{flag:'wx',mode:0o600});
      }
    }
    await Promise.all([pull(),pull(),pull()]);
    return;
  }
  throw Error('Stage timed out');
}
async function main(){
  const [dir,action,scope,...keys]=process.argv.slice(2);
  check(/^\d{1,20}-\d{1,6}-(?:58|59|60)$/.test(scope) && keys.length>0 && keys.length<=10);
  check(keys.every(x=>/^(roster|part-[0-4]-[0-9])$/.test(x)));
  const {DefaultArtifactClient}=await import('@actions/artifact');
  await transfer(new DefaultArtifactClient(),dir,action,keys,scope);
}
if(require.main===module)main().catch(()=>{console.error('Private transfer failed');process.exitCode=1;});
module.exports={transfer};
