"use strict";
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const {gunzip} = require("node:zlib");
const {promisify} = require("node:util");
const {calculate} = require("./care_calculate.cjs");

let runtime;

async function getRuntime() {
  if (!runtime) runtime = (async () => {
    const folder = await fs.mkdtemp(path.join(os.tmpdir(),"fishduel-engine-"));
    const binary = path.join(folder,"godot");
    const assets = path.join(process.cwd(),"care-runtime");
    await fs.writeFile(binary, await promisify(gunzip)(await fs.readFile(path.join(assets,"linux.gz"))),{mode:0o700});
    await fs.copyFile(path.join(assets,"referee.pck"),binary+".pck");
    const adminBinary = path.join(folder,"godot-admin");
    await fs.copyFile(binary,adminBinary);
    await fs.copyFile(path.join(assets,"admin-decoder.pck"),adminBinary+".pck");
    const cached = new Map();
    async function reuse(source,target) {
      try { await fs.link(source,target); }
      catch (err) {
        // The private mkdtemp directory is retained after a download retry.
        if (err.code==="EEXIST") return;
        if (!["EPERM","EXDEV","ENOSYS","ENOTSUP"].includes(err.code)) throw err;
        await fs.copyFile(source,target);
      }
    }
    async function loadEngine(edition) {
      const slot = edition === "0.6.0" ? "v060" : "puffer";
      const layer=path.join(folder,slot);
      await fs.mkdir(layer,{recursive:true});
      const target=path.join(layer,"godot");
      await reuse(binary,target);
      try { await fs.copyFile(path.join(assets,"referee-"+slot+".pck"),target+".pck"); }
      catch (error) {
        if (error.code!=="ENOENT") throw error;
        await require(slot==="v060"?"./release_pack.cjs":"./puffer_pack.cjs")(target+".pck");
      }
      // admin_start.gd mounts the godot.pck next to its own executable.
      const roster=path.join(layer,"godot-admin");
      await reuse(adminBinary,roster);
      await reuse(adminBinary+".pck",roster+".pck");
      return {binary:target,adminBinary:roster};
    }
    function choose(edition) {
      if (edition==="0.5.0") return {binary,adminBinary};
      if (edition!=="0.6.0" && edition!=="0.7.0") throw Error("Unknown edition");
      if (edition === "0.7.0" && (!process.env.FISHDUEL_PUFFER_PACK || process.env.FISHDUEL_PUFFER_PACK === process.env.FISHDUEL_PRIVATE_PACK)) throw Error("Missing content configuration");
      if (!cached.has(edition)) cached.set(edition,loadEngine(edition).catch(error=>{cached.delete(edition);throw error}));
      return cached.get(edition);
    }
    return {binary,adminBinary,choose};
  })().catch(error => { runtime = null; throw error; });
  return runtime;
}

module.exports = async function settle(req,res) {
  res.setHeader("Cache-Control","private, no-store");
  if (req.method !== "POST") return res.status(405).end();
  try {
    const {sign,verify} = await import("./care_signature.mjs");
    const body = req.body;
    if (typeof body !== "string" || body.length > 4250000) return res.status(400).end();
    const secret = process.env.CARE_REFEREE_SECRET;
    if (!await verify(secret,"request",body,req.headers["x-care-signature"])) return res.status(403).end();
    const {nonce,time,job} = JSON.parse(body);
    if (!Number.isSafeInteger(time) || Math.abs(Date.now()-time)>60000 || !["cup","inspect","pond_cast","fish_item","rank_verify","rank_context","rank_ancestry","rank_battle","breed_parent","breed_child","admin_fish_names","king_draw","event_cup","event_identity"].includes(job.action)) return res.status(403).end();
    const engine = await getRuntime();
    let selected = engine;
    if (process.env.VERCEL_ENV==="production" || process.env.FISHDUEL_PRIVATE_PACK || process.env.FISHDUEL_PUFFER_PACK || process.env.FISHDUEL_PUFFER_REFEREE) {
      if (!process.env.FISHDUEL_PRIVATE_PACK) throw Error("Missing content configuration");
      selected = await engine.choose(await require("./game-content.cjs").currentVersion());
    }
    const binary = job.action === "admin_fish_names" ? selected.adminBinary : selected.binary;
    const result = await calculate(job,{binary});
    const reply = JSON.stringify({nonce,result});
    res.setHeader("x-care-signature",await sign(secret,"result",reply));
    return res.status(200).send(reply);
  } catch { return res.status(503).end(); }
};
