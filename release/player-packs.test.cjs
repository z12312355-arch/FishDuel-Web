'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {choose}=require('./player-packs.cjs');
const [a,b,c,d,e] = 'abcde'.split('').map(x=>'fishduel-'+x.repeat(16)+'.pck');
const other = ['duel-sample-123.pck','index.js','referee.pck','fishduel-not-a-game.pck','extra/fishduel-0000000000000000.pck','player.bin'];
const html = name=>'<dialog data-build="'+name+'"></dialog>';
const history = [c,b,a];
const files = [...other.slice(0,4),a,b,c];
const tree = [...files,...other,d,e];
test('a successful new player edition retires the oldest, even with an intervening failed build',()=>{
  const result=choose(html(e),[...files,d,e],history,tree);
  assert.deepEqual(result.keep,[e,c,b]);
  assert.deepEqual(result.files,[...other.slice(0,4),b,c,e]);
  assert.deepEqual(result.drop,[a,d]);
  assert.deepEqual(history,[c,b,a]);
});
test('repeated release leaves all three slots intact',()=>{
  const result=choose(html(c),files,history,files);
  assert.deepEqual(result,{keep:history,files,drop:[]});
});
test('reactivating a rollback keeps distinct releases and restores missing manifest entries',()=>{
  const result=choose(html(b),['index.js',b],history,tree);
  assert.deepEqual(result.keep,[b,c,a]);
  assert.deepEqual(result.files,['index.js',b,c,a]);
  assert.deepEqual(result.drop,[d,e]);
});
test('ambiguous, unlisted or missing player builds and invalid history are rejected',()=>{
  assert.throws(()=>choose('',files,history,tree));
  assert.throws(()=>choose(html(c)+html(d),files,history,tree));
  assert.throws(()=>choose(html(d),files,history,tree));
  assert.throws(()=>choose(html(c),files,[c,c,b],tree));
  assert.throws(()=>choose(html(c),files,[c,b,other[0]],tree));
  assert.throws(()=>choose(html(c),files,history,[c,b]));
});
