'use strict';
// The tracked history advances only after Vercel confirms a production release.
// Never infer a release from filenames, upload timestamps or unsuccessful builds.
const fs = require('node:fs');
const {createHash} = require('node:crypto');
const {execFileSync} = require('node:child_process');
const assert = require('node:assert/strict');

const database = 'release/player-packs.json';
const manifest = 'care-runtime/site-files.json';
const pattern = /^fishduel-[0-9a-f]{16}\.pck$/;
const pack = name => typeof name === 'string' && pattern.test(name);
const read = file => fs.readFileSync(file,'utf8');
const git = (...args) => execFileSync('git',args,{encoding:'utf8'});
const load = file => JSON.parse(read(file));
const write = (file,value) => fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n');

function choose(html, assets, history, tracked) {
  const entries = [...html.matchAll(/\bdata-build="(fishduel-[0-9a-f]{16}\.pck)"/g)];
  assert.equal(entries.length,1,'Expected one player build');
  const active = entries[0][1];
  assert.deepEqual([...new Set(html.match(/fishduel-[0-9a-f]{16}\.pck/g))],[active]);
  assert.equal(history.length,3);
  assert.equal(new Set(history).size,3);
  assert(history.every(pack) && assets.includes(active),'Invalid release list');
  assert(assets.every(name=>typeof name==='string' && !/[\\/]/.test(name)));
  const keep = [...new Set([active,...history])].slice(0,3);
  for (const name of keep) assert(tracked.includes(name),'Missing protected game '+name);
  const files = assets.filter(name => !pack(name) || keep.includes(name));
  for (const name of keep) if (!files.includes(name)) files.push(name);
  assert.equal(files.filter(pack).length,3);
  const drop = tracked.filter(name=>pack(name) && !keep.includes(name));
  return {keep, files, drop};
}

function build() {
  const assets = load(manifest);
  const {keep,files} = choose(read('index.html'),assets,load(database),fs.readdirSync('.'));
  for (const name of keep) {
    assert(fs.lstatSync(name).isFile());
    const bytes = fs.readFileSync(name);
    assert.equal(bytes.subarray(0,4).toString(),'GDPC');
    const digest = createHash('sha256').update(bytes).digest('hex');
    assert.equal(name,'fishduel-'+digest.slice(0,16)+'.pck');
  }
  // Only the temporary build checkout is changed. The release gate, duel sample,
  // referee and encrypted scheduled pack are handled by the normal build.
  if (JSON.stringify(assets)!==JSON.stringify(files)) write(manifest,files);
  console.log('Verified player packs (active, two rollbacks):',keep.join(', '));
}

async function confirm() {
  const sha = process.env.GITHUB_SHA;
  assert.match(sha,/^[0-9a-f]{40}$/);
  assert.equal(git('rev-parse','HEAD').trim(),sha);
  const current = () => git('ls-remote','--exit-code','origin','refs/heads/main').split(/\s/)[0] === sha;
  if (!current()) return console.log('Newer main, skipping');
  const html = read('index.html');
  const tracked = git('ls-tree','-z','--name-only','HEAD').split('\0');
  const history = load(database);
  const assets = load(manifest);
  const {keep,files,drop} = choose(html,assets,history,tracked);
  const response = await fetch('https://myfishking.vercel.app/',{
    cache:'no-store',redirect:'error',signal:AbortSignal.timeout(15000)
  });
  assert.equal(response.status,200);
  const live = (await response.text()).replace(/\r?\n  <meta name="fishduel-release" content="[a-f0-9]{32}">/,'');
  assert.equal(live===html,true,'Production entry does not match this commit');
  const changed = [];
  for (const [file,before,after] of [[database,history,keep],[manifest,assets,files]]) {
    if (JSON.stringify(before)===JSON.stringify(after)) continue;
    write(file,after);
    git('add','--',file);
    changed.push(file);
  }
  // Update the index by exact name, including files omitted by sparse checkout.
  // No filesystem deletion, history rewrite, checkout of old packages or force push.
  for (const name of drop) {
    assert(pack(name) && !keep.includes(name));
    execFileSync('git',['update-index','-z','--index-info'],{input:'0 '+'0'.repeat(40)+'\t'+name+'\0'});
  }
  const paths = (...args) => git('diff','--cached','--no-renames','--name-only','-z',...args).split('\0').filter(Boolean).sort();
  assert.deepEqual(paths('--diff-filter=D'),[...drop].sort());
  assert.deepEqual(paths(),[...changed,...drop].sort());
  if (!changed.length && !drop.length) return console.log('Retention current, no commit needed');
  if (!current()) return console.log('Newer main, skipping');
  git('-c','user.name=github-actions[bot]','-c','user.email=41898282+github-actions[bot]@users.noreply.github.com',
    'commit','--quiet','--no-gpg-sign','-m','Retain the published game and its two previous releases');
  assert.equal(git('rev-parse','HEAD^').trim(),sha);
  git('push','origin','HEAD:refs/heads/main');
  console.log('Protected',keep.join(', '),'archived',drop.length);
}
module.exports = {choose,build,confirm};
if (require.main===module) {
  if (process.argv[2]==='build') build();
  else if (process.argv[2]==='confirm') confirm().catch(err=>{console.error(err.message); process.exitCode=1;});
  else throw Error('Expected build or confirm');
}
