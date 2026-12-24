"use strict";
const {spawnSync}=require("node:child_process");
const path=require("node:path");
const env=process.env;
if (!env.ACTIONS_RUNTIME_TOKEN || !env.ACTIONS_RESULTS_URL ||
    !/^(review|review4|trial)$/.test(env.TASK) || !/^[0-9]$/.test(env.LANE)) {
  throw Error('Missing hosted worker context');
}
const child=spawnSync('python3',['-B','-X','utf8',path.join(__dirname,'..','server_worker.py'),env.TASK,env.LANE],
  {stdio:'inherit',env:{...env,LAB_NODE:process.execPath}});
process.exitCode=child.status ?? 1;
