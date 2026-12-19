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
    const king = await calculate(kingFixture,{binary});
    if (!king.valid || king.coins !== 25 || !king.draw || JSON.stringify(king.proof) !== "[0,3,5,7]") throw new Error("Fish King Cup quarterfinal fixture failed.");
    const finalist = await calculate({...kingFixture,seed:73496},{binary});
    if (!finalist.valid || finalist.coins !== 180 || !finalist.draw || JSON.stringify(finalist.proof) !== "[0,2,5,7,0,5,0]") throw new Error("Fish King Cup finalist fixture failed.");
    const champion = await calculate({...kingFixture,seed:73500},{binary});
    if (!champion.valid || champion.coins !== 300 || !champion.draw || JSON.stringify(champion.proof) !== "[1,3,4,7,3,4,3]") throw new Error("Fish King Cup champion fixture failed.");
    if (process.env.VERCEL_ENV === "production" || process.env.FISHDUEL_PRIVATE_PACK) {
      if (!process.env.FISHDUEL_PRIVATE_PACK || !process.env.SUPABASE_ANON_KEY) throw Error("Missing content configuration");
      const pack = path.join(__dirname,"referee-v060.pck");
      await require("./release_pack.cjs")(pack);
      const next=path.join(dir,"godot-next");
      await fs.copyFile(binary,next);
      await fs.copyFile(pack,next+".pck");
      const check = await calculate({...kingFixture,seed:73496},{binary:next});
      if(!check.valid || check.coins!==80 || !check.draw || JSON.stringify(check.proof)!=="[0,2,5,6,0]") throw Error("Next referee check failed");
      console.log("Both settlement runtimes passed.");
    }
  } finally { await fs.rm(dir,{recursive:true,force:true}); }
  const assets = JSON.parse(await fs.readFile(path.join(__dirname,"site-files.json"),"utf8"));
  await fs.mkdir("public",{recursive:true});
  for (const name of assets) {
    if (name !== path.basename(name)) throw new Error("Invalid public asset.");
    await fs.copyFile(name,path.join("public",name));
  }
}
build().catch(error=>{
  console.error("Settlement build failed:",error.code || error.name);
  if (error.cmd && error.cmd.includes("--headless")) console.error(String(error.stderr || error.stdout).slice(-3500));
  process.exitCode=1;
});
