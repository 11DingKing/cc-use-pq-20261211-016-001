import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {counter} from '../counter/book.js';
import {serve} from '../counter/http.js';
import {fixture,operator,conservation,reject} from './helpers.js';

async function app(t) {
  const model=fixture(t);
  const server=serve(model,'dist/split');
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve())));
  const origin='http://127.0.0.1:'+server.address().port;
  async function post(group,action,key,input) {
    const response=await fetch(origin+'/api/group/'+group+'/'+action,{
      method:'POST',headers:{'content-type':'application/json','x-operation':key},
      body:JSON.stringify(input),
    });
    return {status:response.status,data:await response.json()};
  }
  async function get(path) {
    const response=await fetch(origin+path);
    return {status:response.status,data:await response.json()};
  }
  return {model,post,get,origin};
}

test('addon preview and actions flow through HTTP with revision and replay',async t=>{
  const {model,post,get}=await app(t);
  operator(model).action('reserve');
  const rev=()=>model.group('morning').revision;
  const preview=await get('/api/group/morning/addon-preview?count=2');
  assert.equal(preview.status,200);
  assert.equal(preview.data.target,5);
  assert.equal(preview.data.ready,true);
  const added=await post('morning','addon','addon-key-001',{revision:rev(),count:2});
  assert.equal(added.status,201);
  assert.equal(added.data.revision,2);
  // 操作号断网重发取回原回执。
  const replay=await post('morning','addon','addon-key-001',{revision:1,count:2});
  assert.equal(replay.status,200);
  assert.deepEqual(replay.data,{...added.data,reused:true});
  assert.equal(rev(),2);
  // 同操作号不同内容被拒。
  const changed=await post('morning','addon','addon-key-001',{revision:2,count:3});
  assert.equal(changed.status,409);
  assert.equal(changed.data.code,'different_request');
  const materials=await get('/api/group/morning/materials');
  assert.equal(materials.data.addon.count,2);
  assert.ok(materials.data.rows[0].lots.some(l=>l.id&&l.addon));
  const entry=model.group('morning').allocation.find(a=>a.addon).id;
  const issued=await post('morning','issue','addon-key-issue',{revision:rev(),lot:entry});
  assert.equal(issued.status,201);
  // 已发增补后撤回被拒。
  const blocked=await post('morning','withdraw','addon-key-wd',{revision:rev()});
  assert.equal(blocked.status,409);
  assert.equal(blocked.data.code,'addon_issued');
  conservation(model);
});

test('addon shortage over HTTP returns 409 with missing grams and changes nothing',async t=>{
  const {model,post,get}=await app(t);
  const morning=operator(model);
  morning.action('reserve');
  const family=operator(model,'family');
  family.plan(8);
  family.action('reserve');
  const before=model.group('morning');
  const result=await post('morning','addon','addon-shortage-1',{revision:before.revision,count:3});
  assert.equal(result.status,409);
  assert.equal(result.data.code,'shortage');
  assert.equal(result.data.facts.shortages[0].missing,140);
  assert.deepEqual(model.group('morning'),before);
  const preview=await get('/api/group/morning/addon-preview?count=3');
  assert.equal(preview.data.ready,false);
  assert.equal(preview.data.rows.find(r=>r.food==='flour').missing,140);
  conservation(model);
});

test('withdraw and catchup replay persist across a database reopen',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'workshop-addon-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const database=join(directory,'work.sqlite');
  const first=counter(database);
  let key=0;
  const op=(g,a,f={})=>first.submit(g,a,'persist-addon-'+(++key),{revision:first.group(g).revision,...f});
  op('morning','reserve');
  for(const e of first.group('morning').allocation) op('morning','issue',{lot:e.lot});
  op('morning','step',{step:'mix'});
  op('morning','addon',{count:2});
  const addonRevision=first.group('morning').revision;
  op('morning','withdraw');
  const withdrawn=first.group('morning');
  first.close();
  const second=counter(database);
  assert.equal(second.group('morning').addon,null);
  assert.equal(second.group('morning').plan.count,3);
  assert.deepEqual(second.group('morning').allocation,withdrawn.allocation);
  // 重放撤回回执。
  const replay=second.submit('morning','withdraw','persist-addon-'+(addonRevision+1),
    {revision:addonRevision});
  assert.equal(replay.reused,true);
  second.close();
});

test('full addon, issue and catch-up state round-trips through a database reopen',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'workshop-addon-full-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const database=join(directory,'work.sqlite');
  const first=counter(database);
  let key=0;
  const op=(g,a,f={})=>first.submit(g,a,'full-addon-'+(++key),{revision:first.group(g).revision,...f});
  op('morning','reserve');
  for(const e of first.group('morning').allocation.map(a=>a.lot)) op('morning','issue',{lot:e});
  op('morning','step',{step:'mix'});
  op('morning','addon',{count:2});
  for(const e of first.group('morning').allocation.filter(a=>a.addon).map(a=>a.id)) op('morning','issue',{lot:e});
  op('morning','catchup',{step:'mix'});
  const snapshot=first.group('morning');
  const addonReceipt={id:'morning',revision:snapshot.revision,state:snapshot.state,at:snapshot.history.at(-1).at};
  first.close();
  const second=counter(database);
  assert.deepEqual(second.group('morning'),snapshot);
  assert.deepEqual(second.group('morning').covered,['mix']);
  assert.ok(second.group('morning').catchUp.mix);
  // 原 3 人份额全部来自 F-A，插班增补按到货顺序先填满 F-A 余量再落到 F-B。
  const flour=second.group('morning').allocation.filter(a=>a.food==='flour')
    .map(a=>[a.lot,a.grams,a.issued,Boolean(a.addon)]);
  assert.deepEqual(flour,[
    ['F-A',240,240,false],
    ['F-A',40,40,true],
    ['F-B',120,120,true],
  ]);
  // 原操作号重发取回原回执。
  const replay=second.submit('morning','catchup','full-addon-'+key,
    {revision:snapshot.revision-1,step:'mix'});
  assert.equal(replay.reused,true);
  assert.equal(replay.revision,addonReceipt.revision);
  assert.equal(replay.at,addonReceipt.at);
  second.close();
});

test('unknown addon routes and stale revisions are refused cleanly',async t=>{
  const {post,get}=await app(t);
  const bad=await get('/api/group/morning/addon-preview?count=0');
  assert.equal(bad.status,422);
  assert.equal(bad.data.code,'bad_number');
  const stale=await post('morning','addon','stale-addon-0001',{revision:99,count:1});
  assert.equal(stale.status,409);
  assert.equal(stale.data.code,'stale_group');
  const unknown=await post('morning','frobnicate','stale-addon-0002',{revision:0});
  assert.equal(unknown.status,404);
});
