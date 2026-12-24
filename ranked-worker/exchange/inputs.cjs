"use strict";
// A cache is optional. Cleartext exists only in the coordinator's scratch directory.
const fs=require("node:fs");
const path=require("node:path");
const {seal,open}=require("./seal.cjs");
function inputs(action,engine,plain,file) {
  if(!/^[a-f0-9]{64}$/.test(engine)) throw Error("Invalid engine");
  const context="formula-inputs/v1/"+engine;
  if(action==="open") {
    if(!fs.existsSync(file)||fs.statSync(file).size>2400000) return;
    let bytes;
    try { bytes=open(fs.readFileSync(file),context); }
    catch { return; }
    fs.writeFileSync(plain,bytes,{flag:"wx",mode:0o600});
  } else if(action==="seal") {
    const bytes=seal(fs.readFileSync(plain),context);
    fs.mkdirSync(path.dirname(file),{mode:0o700,recursive:true});
    fs.writeFileSync(file+".tmp",bytes,{mode:0o600,flag:"wx"});
    fs.renameSync(file+".tmp",file);
  } else throw Error("Unknown cache action");
}
if(require.main===module) {
  try{inputs(...process.argv.slice(2));}
  catch{process.exitCode=1;}
}
module.exports=inputs;
