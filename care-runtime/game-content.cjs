"use strict";
// Both the static game and its signed fallback use the same release RPC as the ponds.
const delivery = require("./game_delivery.cjs");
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
  if (version !== "0.5.0" && version !== "0.6.0" && version !== "0.7.0") throw Error("Unknown content");
  return version;
}

module.exports = async function gameContent(req, res) {
  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (req.method !== "GET") return res.status(405).end();
  try {
    const {SUPABASE_URL:origin,FISHDUEL_PRIVATE_PACK:eel,FISHDUEL_PUFFER_PACK:puffer,
      SUPABASE_SERVICE_ROLE_KEY:service} = process.env;
    const version = await currentVersion();
    const params = new URL(req.url,"https://local.invalid").searchParams;
    const pack = params.get("pack");
    if (pack === null) return res.status(200).json({version});
    if (version === "0.5.0" || pack !== version) return res.status(404).end();
    const object = version === "0.6.0" ? eel : puffer;
    if (version !== "0.6.0" && (!object || object === eel)) throw Error("Pack unavailable");
    if (!service || !/^[\w-]+\/[\w-]+\.pck$/.test(object)) throw Error("Pack unavailable");
    if (params.has("delivery")) {
      if (params.get("delivery") !== "static-v1") return res.status(404).end();
      return res.status(200).json(delivery(object,service));
    }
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
