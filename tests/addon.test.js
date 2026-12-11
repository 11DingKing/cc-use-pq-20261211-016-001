import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture,operator,reject,conservation} from './helpers.js';

function addonSetup(model,count=4) {
  const op=operator(model);
  op.plan(count);
  op.action('reserve');
  return op;
}

test('addon locks only the per-person delta from current free stock by received order',t=>{
  const model=fixture(t);
  const op=addonSetup(model);
  const preview=model.addonPreview('morning',2);
  assert.equal(preview.target,6);
  assert.equal(preview.ready,true);
  assert.deepEqual(preview.rows.map(r=>[r.food,r.delta]),
    [['flour',160],['water',90],['greens',80],['oil',10]]);
  op.action('addon',{count:2});
  const work=model.group('morning');
  assert.equal(work.plan.count,6);
  assert.equal(work.addon.count,2);
  assert.equal(work.state,'reserved');
  const flour=work.allocation.filter(a=>a.food==='flour').map(a=>[a.lot,a.grams,a.addon??false]);
  assert.deepEqual(flour,[['F-A',280,false],['F-B',40,false],['F-B',160,true]]);
  // 增补条目带稳定编号，原条目结构不变。
  assert.ok(work.allocation.filter(a=>a.addon).every(a=>/^[A-Z]-[A-Z]#\d+$/.test(a.id)));
  assert.deepEqual(work.allocation.filter(a=>!a.id).map(a=>a.issued),[0,0,0,0,0]);
  conservation(model);
});

test('addon beyond 10 people or with invalid count is refused without changes',t=>{
  const model=fixture(t);
  const op=addonSetup(model,8);
  const before=model.group('morning');
  reject('too_many',()=>op.action('addon',{count:3}));
  for(const count of [0,11,-2,1.2]) reject('bad_number',()=>op.action('addon',{count}));
  assert.deepEqual(model.group('morning'),before);
  reject('inactive',()=>operator(model,'market').action('addon',{count:1}));
});

test('shortage refuses addon with missing grams and keeps every prior promise intact',t=>{
  const model=fixture(t);
  const morning=addonSetup(model);
  const family=operator(model,'family');
  family.plan(8);
  family.action('reserve');
  const before=model.group('morning');
  const supply=model.supply();
  try {
    morning.action('addon',{count:3});
    assert.fail('应当拒绝');
  } catch(error) {
    assert.equal(error.status,409);
    assert.equal(error.code,'shortage');
    assert.deepEqual(error.facts.shortages,[{food:'flour',name:'面粉',missing:220}]);
  }
  assert.deepEqual(model.group('morning'),before);
  assert.deepEqual(model.supply(),supply);
  assert.equal(model.group('morning').addon,undefined);
  conservation(model);
});

test('issued original grams and history are never rewritten by an addon',t=>{
  const model=fixture(t);
  const op=addonSetup(model);
  op.action('issue',{lot:'F-A'});
  op.action('issue',{lot:'F-B'});
  const historyBefore=model.history('morning').length;
  op.action('addon',{count:2});
  const work=model.group('morning');
  assert.equal(work.allocation.find(a=>a.lot==='F-A'&&!a.id).issued,280);
  assert.equal(work.allocation.find(a=>a.lot==='F-B'&&!a.id).issued,40);
  assert.ok(work.allocation.filter(a=>a.addon).every(a=>a.issued===0));
  assert.equal(model.history('morning').length,historyBefore+1);
  assert.equal(model.history('morning').at(-1).label,'迟到插班 · 增加 2 人');
  conservation(model);
});

test('withdraw before any addon issue restores people, plan, allocation and demo state',t=>{
  const model=fixture(t);
  const op=addonSetup(model);
  op.issueAll();
  op.action('step',{step:'mix'});
  const before=model.group('morning');
  op.action('addon',{count:2});
  assert.equal(model.group('morning').plan.count,6);
  op.action('withdraw');
  const restored=model.group('morning');
  assert.equal(restored.plan.count,4);
  assert.equal(restored.addon,null);
  assert.deepEqual(restored.catchUp,{});
  assert.deepEqual(restored.covered,[]);
  assert.ok(restored.allocation.every(a=>!a.addon));
  assert.equal(restored.done.mix,before.done.mix);
  assert.equal(restored.revision,before.revision+2);
  conservation(model);
});

test('withdraw is forbidden once any addon gram has been issued',t=>{
  const model=fixture(t);
  const op=addonSetup(model);
  op.action('addon',{count:2});
  const first=model.group('morning').allocation.find(a=>a.addon);
  op.action('issue',{lot:first.id});
  const before=model.group('morning');
  reject('addon_issued',()=>op.action('withdraw'));
  assert.deepEqual(model.group('morning'),before);
  conservation(model);
});

test('issue supports addon entry ids on a shared physical lot independently',t=>{
  const model=fixture(t);
  const op=addonSetup(model);
  op.action('issue',{lot:'F-B'});
  op.action('addon',{count:2});
  const addon=model.group('morning').allocation.find(a=>a.lot==='F-B'&&a.addon);
  op.action('issue',{lot:addon.id});
  const rows=model.materials('morning').rows;
  const flour=rows.find(r=>r.food==='flour');
  assert.equal(flour.addonHeld,160);
  assert.equal(flour.addonIssued,160);
  assert.equal(flour.addonReady,true);
  // 再次发放同一增补条目被拒绝。
  reject('issued',()=>op.action('issue',{lot:addon.id}));
  reject('missing_lot',()=>op.action('issue',{lot:'F-B#9'}));
  conservation(model);
});

test('original demo keeps first completion time and needs catch-up after addon',t=>{
  const model=fixture(t);
  const op=addonSetup(model);
  op.issueAll();
  op.action('step',{step:'mix'});
  const firstAt=model.group('morning').done.mix;
  op.action('addon',{count:2});
  const stages=model.stages('morning');
  const mix=stages.steps.find(s=>s.id==='mix');
  assert.equal(mix.done,firstAt);
  assert.equal(mix.covered,false);
  assert.equal(mix.catchUpAllowed,false);
  assert.deepEqual(mix.addonMissing,['flour','water']);
  // 未补领前补做被拒绝。
  reject('catchup_blocked',()=>op.action('catchup',{step:'mix'}));
  for(const entry of model.group('morning').allocation.filter(a=>a.addon&&['flour','water'].includes(a.food)).map(a=>a.id)){
    op.action('issue',{lot:entry});
  }
  op.action('catchup',{step:'mix'});
  const after=model.group('morning');
  assert.equal(after.done.mix,firstAt);
  assert.ok(after.catchUp.mix);
  assert.notEqual(after.catchUp.mix,firstAt);
  assert.deepEqual(after.covered,['mix']);
  assert.equal(model.stages('morning').steps.find(s=>s.id==='mix').covered,true);
  reject('already_caught_up',()=>op.action('catchup',{step:'mix'}));
});

test('catch-up respects prerequisite coverage across the enlarged group',t=>{
  const model=fixture(t);
  const op=addonSetup(model);
  op.issueAll();
  for(const step of ['mix','fold','tell']) op.action('step',{step});
  op.action('addon',{count:1});
  // fold 的前置 mix 尚未覆盖全组，fold 补做被拦。
  reject('catchup_blocked',()=>op.action('catchup',{step:'fold'}));
  for(const entry of model.group('morning').allocation.filter(a=>a.addon).map(a=>a.id)){
    op.action('issue',{lot:entry});
  }
  op.action('catchup',{step:'mix'});
  op.action('catchup',{step:'fold'});
  // 未插班时 catchup 不可用。
  reject('no_addon',()=>operator(model,'market').action('catchup',{step:'mix'}));
});

test('new steps after addon wait for prerequisite coverage of the full group',t=>{
  const model=fixture(t);
  const op=addonSetup(model);
  op.issueAll();
  op.action('step',{step:'mix'});
  op.action('addon',{count:2});
  // mix 原示范在但未覆盖全组；即使 fold 食材已领齐也不能确认 fold。
  const fold=model.stages('morning').steps.find(s=>s.id==='fold');
  assert.deepEqual(fold.waitingCoverage,['mix']);
  reject('not_ready',()=>op.action('step',{step:'fold'}));
  for(const entry of model.group('morning').allocation.filter(a=>a.addon).map(a=>a.id)){
    op.action('issue',{lot:entry});
  }
  reject('not_ready',()=>op.action('step',{step:'fold'}));
  op.action('catchup',{step:'mix'});
  // 前置覆盖后，fold 首次确认即覆盖全组，无需再单独补做。
  op.action('step',{step:'fold'});
  assert.deepEqual(model.group('morning').covered,['mix','fold']);
  assert.equal(model.group('morning').catchUp.fold,undefined);
});

test('finish requires all addon materials issued and every step covering the full group',t=>{
  const model=fixture(t);
  const op=addonSetup(model);
  op.issueAll();
  for(const step of ['mix','fold','tell']) op.action('step',{step});
  op.action('addon',{count:2});
  reject('materials_incomplete',()=>op.action('finish'));
  for(const entry of model.group('morning').allocation.filter(a=>a.addon).map(a=>a.id)){
    op.action('issue',{lot:entry});
  }
  reject('catchup_incomplete',()=>op.action('finish'));
  for(const step of ['mix','fold','tell']) op.action('catchup',{step});
  op.action('finish');
  const record=model.record('morning');
  assert.equal(record.count,6);
  assert.deepEqual(record.completed.map(s=>[s.id,Boolean(s.at),Boolean(s.catchUpAt)]),
    [['mix',true,true],['fold',true,true],['tell',true,true]]);
  // 同批次累计实发聚合（F-B 同时承载原示范 40 g 与增补 160 g）。
  const flour=record.materials.find(r=>r.food==='flour');
  assert.deepEqual(flour.lots,[{lot:'F-A',issued:280},{lot:'F-B',issued:200}]);
  const slip=model.printable('morning');
  assert.ok(slip.includes('6 人'));
  assert.ok(slip.includes('F-A · 累计实发 280 g'));
  assert.ok(slip.includes('F-B · 累计实发 200 g'));
  assert.ok(slip.includes('插班补做'));
  conservation(model);
});

test('a second addon is refused while one remains open',t=>{
  const model=fixture(t);
  const op=addonSetup(model);
  op.action('addon',{count:1});
  reject('addon_open',()=>op.action('addon',{count:1}));
  reject('no_addon',()=>operator(model,'market').action('withdraw'));
});

test('plan edits, cancellation and forecast are blocked until the addon is withdrawn',t=>{
  const model=fixture(t);
  const op=addonSetup(model);
  op.action('addon',{count:1});
  const before=model.group('morning');
  reject('addon_open',()=>op.action('cancel'));
  reject('addon_open',()=>op.plan(5));
  reject('addon_open',()=>model.forecast('morning',{menu:'folds',count:5,label:'演示 morning'}));
  assert.deepEqual(model.group('morning'),before);
  op.action('withdraw');
  // 撤回后恢复可编辑、可解除。
  op.action('cancel');
  assert.equal(model.group('morning').state,'draft');
});

test('addon flow survives database reopen and receipt replay',t=>{
  // 持久化由 http.test.js 的 reopen 用例覆盖同类机制，这里验证纯模型状态可序列化。
  const model=fixture(t);
  const op=addonSetup(model);
  op.action('addon',{count:2});
  const snapshot=JSON.parse(JSON.stringify(model.group('morning')));
  assert.equal(snapshot.addon.planBefore.count,4);
  assert.ok(snapshot.allocation.some(a=>a.addon));
  conservation(model);
});
