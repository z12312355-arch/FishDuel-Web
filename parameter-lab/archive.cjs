'use strict';
// Only this process uses the existing Actions key. Data never goes to the log.
const fs=require('node:fs'), path=require('node:path');
const lab = fs.existsSync(path.join(__dirname,'../ranked-worker/exchange/seal.cjs'))
  ? '../ranked-worker/exchange/seal.cjs' : '../exchange/seal.cjs';
const {open,seal} = require(lab);
const [mode,name] = process.argv.slice(2);
try {
  let context;
  if (/^lab-\d+-\d+-60-(roster|part-1-\d)$/.test(name)) context='checkpoint/v1/'+name;
  else if (/^comparison-\d+-\d+$/.test(name)) context='parameter-lab/v1/'+name;
  else throw Error();
  const data=fs.readFileSync(0);
  if (data.length>4000000 || !['open','seal'].includes(mode)) throw Error();
  process.stdout.write(mode==='open' ? open(data,context) : seal(data,context));
} catch {
  process.stderr.write('Invalid sealed test input\n');
  process.exitCode=2;
}
