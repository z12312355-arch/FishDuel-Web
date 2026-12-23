"use strict";
// Server-only file. Never include this object or the service key in public assets.
const {createHash}=require("node:crypto");
const fs=require("node:fs/promises");
module.exports=async function install(target) {
  const {SUPABASE_URL:base,SUPABASE_SERVICE_ROLE_KEY:key,FISHDUEL_PRIVATE_REFEREE:file}=process.env;
  if(base!=="https://cpxfavsrpawykhghsydo.supabase.co" || !key || !/^[\w-]+\/[\w-]+\.pck$/.test(file))
    throw Error("Release configuration missing");
  const response=await fetch(base+"/storage/v1/object/authenticated/"+file,{
    cache:"no-store",redirect:"error",signal:AbortSignal.timeout(60000),
    headers:{apikey:key,Authorization:"Bearer "+key}
  });
  if(!response.ok)throw Error("Release file unavailable");
  const bytes=Buffer.from(await response.arrayBuffer());
  if(createHash("sha256").update(bytes).digest("hex")!=="3ba9162c292e0f53a5650f88aafe1fb45e780052b2623b320d58ac7ea2f7bab6")
    throw Error("Release file mismatch");
  await fs.writeFile(target,bytes,{mode:0o600});
};
