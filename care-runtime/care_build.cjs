"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const {promisify} = require("node:util");
const {gunzip} = require("node:zlib");
const {calculate} = require("./care_calculate.cjs");

async function build() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),"fishduel-build-"));
  try {
    const binary = path.join(dir,"godot");
    await fs.writeFile(binary,await promisify(gunzip)(await fs.readFile(path.join(__dirname,"linux.gz"))),{mode:0o700});
    await fs.copyFile(path.join(__dirname,"referee.pck"),binary+".pck");
    const smoke = await calculate({action:"inspect",payload:"AAAAAA=="},{binary});
    if (smoke.valid !== false) throw new Error("Unexpected referee smoke result.");
    const adminBinary = path.join(dir,"godot-admin");
    await fs.copyFile(binary,adminBinary);
    await fs.copyFile(path.join(__dirname,"admin-decoder.pck"),adminBinary+".pck");
    const names = await calculate({action:"admin_fish_names",payload:"AAAAAA=="},{binary:adminBinary});
    if (names.valid !== false) throw new Error("Unexpected fish-name decoder result.");
    const fixture = JSON.parse(await fs.readFile(path.join(__dirname,"admin_fish_names_fixture.json"),"utf8"));
    const currentNames = await calculate(fixture,{binary:adminBinary});
    if (!currentNames.valid || currentNames.fish[0]?.name !== "改名後的小浪🐟") throw new Error("Fish-name fixture failed.");
    const kingFixture = JSON.parse(await fs.readFile(path.join(__dirname,"king_draw_fixture.json"),"utf8"));
    for (const [seed, coins, proof] of [
      [73497, 80, [0, 2, 4, 6, 2]],
      [73492, 25, [1, 3, 5, 6]],
      [73500, 80, [0, 3, 5, 7, 0]],
      [73491, 80, [1, 2, 4, 6, 1, 4]],
      [73496, 180, [0, 3, 5, 6, 3, 5, 3]],
      [73494, 180, [0, 3, 5, 6, 3, 6, 3]],
      [73504, 80, [1, 2, 5, 6, 1, 5]],
      [73507, 300, [0, 2, 5, 7, 2, 7, 2]],
      [73499, 300, [0, 3, 5, 7, 0, 7, 0]],
      [73505, 25, [0, 3, 5]],
      [73501, 25, [1, 2, 5]],
    ]) {
      const draw = await calculate({...kingFixture,seed},{binary});
      if (!draw.valid || draw.coins !== coins || !draw.draw || JSON.stringify(draw.proof) !== JSON.stringify(proof))
        throw new Error(`Fish King Cup fixture failed for seed ${seed}.`);
    }
    if (process.env.VERCEL_ENV === "production" || process.env.FISHDUEL_PRIVATE_PACK || process.env.FISHDUEL_PUFFER_PACK || process.env.FISHDUEL_PUFFER_REFEREE) {
      if (!process.env.FISHDUEL_PRIVATE_PACK || !process.env.SUPABASE_ANON_KEY) throw Error("Missing content configuration");
      const pack = path.join(__dirname,"referee-v060.pck");
      await require("./release_pack.cjs")(pack);
      if (process.env.VERCEL_ENV === "production" || process.env.FISHDUEL_PUFFER_PACK || process.env.FISHDUEL_PUFFER_REFEREE) {
        const ids=[process.env.FISHDUEL_PRIVATE_PACK, process.env.FISHDUEL_PRIVATE_REFEREE,
          process.env.FISHDUEL_PUFFER_PACK, process.env.FISHDUEL_PUFFER_REFEREE];
        if (new Set(ids).size !== 4 || ids.some(id => !id || !/^[\w-]+\/[\w-]+\.pck$/.test(id)))
          throw Error("Incomplete puffer release");
        const puffer = path.join(dir,"godot-puffer");
        const pufferPack=path.join(__dirname,"referee-puffer.pck");
        await require("./puffer_pack.cjs")(pufferPack);
        await fs.copyFile(binary,puffer);
        await fs.copyFile(pufferPack,puffer+".pck");
        const test=await calculate({action:"inspect",payload:"AAAAAA=="},{binary:puffer});
        if (test.valid !== false) throw Error("Puffer referee smoke test failed");
        const ticket = await calculate({...kingFixture,seed:73500},{binary:puffer});
        if (!ticket.valid || !ticket.draw || ticket.coins !== 80 || JSON.stringify(ticket.proof) !== "[1,2,4,6,1]") throw Error("Puffer draw smoke test failed");
      }
      const next=path.join(dir,"godot-next");
      await fs.copyFile(binary,next);
      await fs.copyFile(pack,next+".pck");
      for (const [seed, coins, proof] of [
        [73500, 80, [1, 2, 4, 6, 1]],
        [73492, 25, [0, 3, 4, 6]],
        [73496, 80, [0, 2, 4, 6, 0]],
        [73501, 25, [1, 2, 5]],
        [73494, 80, [1, 3, 5, 6, 3, 5]],
        [73497, 80, [0, 2, 4, 6, 2]],
        [73511, 80, [1, 2, 5, 7, 1, 7]],
        [73515, 300, [0, 2, 5, 7, 0, 5, 0]],
        [73491, 80, [1, 2, 4, 6, 1, 4]],
        [73507, 300, [0, 2, 5, 7, 2, 7, 2]],
        [73499, 300, [0, 3, 5, 7, 0, 7, 0]],
        [73505, 25, [0, 3, 5]],
        [73510, 180, [0, 2, 4, 6, 2, 4, 2]],
      ]) {
        const draw = await calculate({...kingFixture,seed},{binary:next});
        if (!draw.valid || draw.coins !== coins || !draw.draw || JSON.stringify(draw.proof) !== JSON.stringify(proof))
          throw new Error(`Fish King Cup fixture failed for seed ${seed}.`);
      }
      console.log("All configured settlement runtimes passed.");
    }
  } finally { await fs.rm(dir,{recursive:true,force:true}); }
  const assets = JSON.parse(await fs.readFile(path.join(__dirname,"site-files.json"),"utf8"));
  await fs.mkdir("public",{recursive:true});
  for (const name of assets) {
    if (name !== path.basename(name)) throw new Error("Invalid public asset.");
    await fs.copyFile(name,path.join("public",name));
  }
  const ids = [process.env.FISHDUEL_PRIVATE_PACK, process.env.FISHDUEL_PUFFER_PACK].filter(Boolean);
  for (const object of ids) await require("./stage_game.cjs")("public", object);
  require("./stamp_release.cjs")("public", ids.length > 1 ? JSON.stringify(ids) : ids[0]);
}
build().catch(error=>{
  console.error("Settlement build failed:",error.code || error.name);
  if (error.cmd && error.cmd.includes("--headless")) console.error(String(error.stderr || error.stdout).slice(-3500));
  process.exitCode=1;
});
