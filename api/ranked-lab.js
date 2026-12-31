"use strict";
// Only the scheduled or manually dispatched workflow on the production branch
// may read private simulation state. No browser or game credentials are accepted.
const crypto = require('node:crypto');
const issuer = 'https://token.actions.githubusercontent.com';
const audience = 'https://myfishking.vercel.app/api/ranked-lab';
const project = 'https://cpxfavsrpawykhghsydo.supabase.co';
const repo = 'z12312355-arch/FishDuel-Web';
const workflow = repo+'/.github/workflows/ranked-lab.yml@refs/heads/main';
let cached;
async function trustedJob(header, tournament=false) {
  if (typeof header!=='string'||header.length>12000||
      !/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(header)) return false;
  const [h,p,s]=header.slice(7).split('.');
  const meta=JSON.parse(Buffer.from(h,'base64url').toString('utf8'));
  if (meta.alg!=='RS256'||typeof meta.kid!=='string'||meta.crit) return false;
  const now=Math.floor(Date.now()/1000);
  if (!cached||cached.expires<now) {
    const resp=await fetch(issuer+'/.well-known/jwks',{
      cache:'no-store',redirect:'error',signal:AbortSignal.timeout(8000)
    });
    if (!resp.ok) return false;
    cached={keys:(await resp.json()).keys,expires:now+300};
  }
  const jwk=cached.keys.find(k=>k.kid===meta.kid && k.kty==='RSA' && (!k.use||k.use==='sig'));
  if (!jwk || !crypto.verify('RSA-SHA256',Buffer.from(h+'.'+p),
      crypto.createPublicKey({key:jwk,format:'jwk'}),Buffer.from(s,'base64url'))) return false;
  const identity=JSON.parse(Buffer.from(p,'base64url').toString('utf8'));
  return identity.iss===issuer && identity.aud===audience &&
    Number.isSafeInteger(identity.exp) && identity.exp>now &&
    Number.isSafeInteger(identity.iat) && identity.iat<=now+30 && identity.iat>=now-600 &&
    (identity.nbf===undefined || Number.isSafeInteger(identity.nbf) && identity.nbf<=now+30) &&
    identity.repository===repo && String(identity.repository_id)==='1466361770' &&
    String(identity.repository_owner_id)==='305288847' && identity.ref==='refs/heads/main' &&
    identity.workflow_ref===workflow && identity.runner_environment==='github-hosted' &&
    (['schedule','workflow_dispatch'].includes(identity.event_name) ||
     (tournament && identity.event_name==='push'));
}

async function internal(path,body) {
  const key=process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (process.env.SUPABASE_URL!==project || !key) throw Error('configuration');
  const res=await fetch(project+path,{method:'POST',cache:'no-store',redirect:'error',
    signal:AbortSignal.timeout(20000),headers:{'Content-Type':'application/json',apikey:key,Authorization:'Bearer '+key},
    body:JSON.stringify(body)});
  if(!res.ok) throw Error('service');
  return res.json();
}

// One short-lived, single-use permit per Supabase Cron tick. The database
// supplies both cards and the seed. The caller cannot choose a result.
async function healthy() {
  const started=performance.now();
  try {
    const r=await fetch('https://myfishking.vercel.app/api/game-content',{
      cache:'no-store',redirect:'error',signal:AbortSignal.timeout(2500)});
    return r.ok && ['0.5.0','0.6.0','0.7.0'].includes((await r.json()).version) &&
      performance.now()-started<2500;
  } catch {return false;}
}
async function rankedDuel(permit) {
  const call=(p_op,p_data)=>internal('/rest/v1/rpc/fishduel_sparring_tick',{p_op,p_data});
  const offer=await call('begin',{permit});
  if(offer.state!=='preview') return {state:offer.state};
  const {ticket,job}=offer;
  try {
    if(job.action!=='rank_battle' || job.bot_slot!==null)throw Error('invalid match');
    if(!await healthy()) {
      await call('cancel',{ticket,reason:'unhealthy'});
      return {state:'unhealthy'};
    }
    const {sign,verify}=await import('../care-runtime/care_signature.mjs');
    const secret=process.env.CARE_REFEREE_SECRET,nonce=crypto.randomUUID();
    const body=JSON.stringify({nonce,time:Date.now(),job});
    const res=await fetch('https://myfishking.vercel.app/api/care-settle',{
      method:'POST',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(40000),
      headers:{'Content-Type':'text/plain','x-care-signature':await sign(secret,'request',body)},body});
    const raw=await res.text();
    if(!res.ok||!await verify(secret,'result',raw,res.headers.get('x-care-signature')))
      throw Error('invalid signature');
    const reply=JSON.parse(raw);
    if(reply.nonce!==nonce||reply.result?.valid!==true)throw Error('invalid verdict');
    const saved=await call('finish',{ticket,result:reply.result});
    return {state:saved.state};
  } catch (err) {
    await call('cancel',{ticket}).catch(()=>{});
    throw err;
  }
}

module.exports=async function handler(req,res) {
  res.setHeader('Cache-Control','private, no-store');
  if(req.method!=='POST')return res.status(405).end();
  if(req.body?.op==='duel_tick') {
    const header=req.headers.authorization;
    if(typeof header!=='string'||!/^Bearer [a-f0-9]{64}$/.test(header)||
        Object.keys(req.body).length!==1)return res.status(403).end();
    try {
      const outcome=await rankedDuel(header.slice(7));
      if(outcome.state==='denied')return res.status(403).end();
      return res.status(200).json(outcome);
    } catch {return res.status(503).end();}
  }
  try {
    const job=req.body||{};
    const tournament=(job.op==='state' && job.data?.check_champions===true) ||
      (['state','load','commit'].includes(job.op) && job.data?.method==='champions-v1' && !!job.data?.review_id);
    if (!await trustedJob(req.headers.authorization,tournament)) return res.status(403).end();
  } catch {return res.status(403).end();}
  const {rules,op,data}=req.body||{};
  if (![58,59,60].includes(rules)||!['state','load','commit'].includes(op)||
      !data||typeof data!=='object'||Array.isArray(data)||Buffer.byteLength(JSON.stringify(data))>2400000)
    return res.status(400).end();
  try {
    const result=await internal('/rest/v1/rpc/fishduel_lab_job',{p_op:op,p_rules:rules,p_data:data});
    if (op==='state' && (rules===59 || (rules===60 && data.cache_seed===result.engine)) &&
        data.cached!==true && !result.skip && !result.done) {
      if (rules===60 && !/^[0-9a-f]{64}$/.test(result.engine)) throw Error('unverified trial');
      // Challenge routes have their own referee release. Keep the approved lab engine.
      if (rules===59 && result.engine!=='57f2bc6f4b82e9c104798771beb7c959414f3c51b3a1d95d76b16600bbb80e99') throw Error('unverified engine');
      const file='fishduel-release/engine-'+result.engine.slice(0,16)+'.pck';
      if (!/^[\w-]+\/[\w-]+\.pck$/.test(file)) throw Error('configuration');
      const link=await internal('/storage/v1/object/sign/'+file,{expiresIn:180});
      if(typeof link.signedURL!=='string'||!link.signedURL.startsWith('/object/sign/'+file+'?'))
        throw Error('storage');
      result.url=project+'/storage/v1'+link.signedURL;
    }
    return res.status(200).json(result);
  } catch { return res.status(503).end(); }
};
