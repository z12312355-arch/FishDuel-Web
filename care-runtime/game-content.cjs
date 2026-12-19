"use strict";
// Serve as /api/game-content. The next .pck lives exclusively in a private
// bucket. The release decision is made by the very same RPC as the ponds.
async function request(path, key, body) {
  const origin = process.env.SUPABASE_URL;
  if (!origin || !key) throw Error('Missing content configuration');
  const response = await fetch(new URL(path,origin),{
    method:"POST", cache:"no-store", signal:AbortSignal.timeout(7000),
    headers:{apikey:key, Authorization:"Bearer "+key,"Content-Type":"application/json"},
    body:JSON.stringify(body)
  });
  if (!response.ok) throw Error("Content unavailable");
  return response.json();
}

async function currentVersion() {
  const version = await request("/rest/v1/rpc/fishduel_content_version",process.env.SUPABASE_ANON_KEY,{});
  if (version !== "0.5.0" && version !== "0.6.0") throw Error("Unknown content");
  return version;
}

module.exports = async function gameContent(req, res) {
  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (req.method !== "GET") return res.status(405).end();
  try {
    const {SUPABASE_URL:origin,FISHDUEL_PRIVATE_PACK:object,
      SUPABASE_SERVICE_ROLE_KEY:service} = process.env;
    const version = await currentVersion();
    const pack = new URL(req.url,"https://local.invalid").searchParams.get("pack");
    if (pack === null) return res.status(200).json({version});
    if (version !== "0.6.0" || pack !== version) return res.status(404).end();
    if (!service || !/^[\w-]+\/[\w-]+\.pck$/.test(object)) throw Error("Pack unavailable");
    const signed = await request("/storage/v1/object/sign/"+object,service,{expiresIn:300});
    const relative = signed.signedURL;
    if (typeof relative !== "string" || !relative.startsWith("/object/sign/"+object+"?"))
      throw Error("Unexpected signed URL");
    res.setHeader("Location",new URL("/storage/v1"+relative,origin).href);
    return res.status(307).end();
  } catch {
    return res.status(503).end();
  }
};
module.exports.currentVersion = currentVersion;
