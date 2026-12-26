"use strict";
// Server-only file. Never include this object or the service key in public assets.
const {createHash,createCipheriv,createDecipheriv,hkdfSync,randomBytes}=require("node:crypto");
const fs=require("node:fs/promises");
const path=require("node:path");
const expected="091418e5b42f569a0eadddf73af0d148ebc28cc40631a2a29cda5451de85dbcd";
const valid=bytes=>createHash("sha256").update(bytes).digest("hex")===expected;

// Vercel persists .vercel/cache across builds, outside the function and public site.
// Bind the ciphertext to this production object and the pinned referee version.
async function loadCached(cache,secret,context) {
  const data=await fs.readFile(cache);
  const dec=createDecipheriv("aes-256-gcm",secret,data.subarray(0,12));
  dec.setAAD(context);
  dec.setAuthTag(data.subarray(12,28));
  const bytes=Buffer.concat([dec.update(data.subarray(28)),dec.final()]);
  if(!valid(bytes)) throw Error("Stale referee");
  return bytes;
}
async function saveCached(cache,secret,context,bytes) {
  const iv=randomBytes(12);
  const enc=createCipheriv("aes-256-gcm",secret,iv);
  enc.setAAD(context);
  const payload=Buffer.concat([enc.update(bytes),enc.final()]);
  await fs.mkdir(path.dirname(cache),{recursive:true,mode:0o700});
  const tmp=cache+"."+iv.toString("hex");
  await fs.writeFile(tmp,Buffer.concat([iv,enc.getAuthTag(),payload]),{flag:"wx",mode:0o600});
  await fs.rename(tmp,cache);
}
module.exports=async function install(target) {
  const {SUPABASE_URL:base,SUPABASE_SERVICE_ROLE_KEY:key,FISHDUEL_PUFFER_REFEREE:file}=process.env;
  if(base!=="https://cpxfavsrpawykhghsydo.supabase.co" || !key || !/^[\w-]+\/[\w-]+\.pck$/.test(file))
    throw Error("Release configuration missing");
  const cache=path.resolve(".vercel/cache/fishduel/referee-v070.bin");
  const context=Buffer.from(base+"/"+file+"/"+expected);
  const secret=hkdfSync("sha256",key,"FishDuel production build cache v1",context,32);
  const cached=await loadCached(cache,secret,context).catch(()=>null);
  if(cached) {
    await fs.writeFile(target,cached,{mode:0o600});
    console.log("Verified sealed referee cache hit. Storage downloads: 0");
    return;
  }
  const response=await fetch(base+"/storage/v1/object/authenticated/"+file,{
    cache:"no-store",redirect:"error",signal:AbortSignal.timeout(60000),
    headers:{apikey:key,Authorization:"Bearer "+key}
  });
  if(!response.ok)throw Error("Release file unavailable");
  const bytes=Buffer.from(await response.arrayBuffer());
  if(!valid(bytes))
    throw Error("Release file mismatch");
  await fs.writeFile(target,bytes,{mode:0o600});
  try {
    await saveCached(cache,secret,context,bytes);
    console.log("Verified referee sealed for subsequent builds. Storage downloads: 1");
  } catch {
    console.warn("Referee cache write skipped. Using verified release file.");
  }
};
