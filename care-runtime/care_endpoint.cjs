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
    let next;
    async function loadNext() {
      const target=path.join(folder,"godot-next");
      await fs.copyFile(binary,target);
      try { await fs.copyFile(path.join(assets,"referee-v060.pck"),target+".pck"); }
      catch (error) {
        if (error.code!=="ENOENT") throw error;
        await require("./release_pack.cjs")(target+".pck");
      }
      return target;
    }
    const nextBinary=process.env.FISHDUEL_PRIVATE_PACK
      ? () => next ??= loadNext().catch(error=>{next=undefined;throw error}) : null;
    return {binary,adminBinary,nextBinary};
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
    let binary = engine.binary;
    if (job.action === "admin_fish_names") binary = engine.adminBinary;
    else if (engine.nextBinary && await require("./game-content.cjs").currentVersion() === "0.6.0") {
      binary = await engine.nextBinary();
    }
    const result = await calculate(job,{binary});
    const reply = JSON.stringify({nonce,result});
    res.setHeader("x-care-signature",await sign(secret,"result",reply));
    return res.status(200).send(reply);
  } catch { return res.status(503).end(); }
};
