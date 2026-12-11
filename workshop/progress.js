import {materialStatus, issue, findEntry} from '../ingredients/allocation.js';
import {demand} from './rules.js';
import {lesson} from './menu.js';

function materialsMap(work) {
  return new Map(materialStatus(work).map(row => [row.food,row]));
}

// 环节是否已覆盖扩充后的全组人数：无插班时沿用原完成标记；
// 有插班时要求原示范已完成、增补食材补领到位且迟到学员已确认补做。
export function coveredSteps(work) {
  if (!work.addon) return new Set(Object.keys(work.done));
  const covered=new Set(work.covered??[]);
  return covered;
}

export function stageStatus(work) {
  const materials = materialsMap(work);
  const covered = coveredSteps(work);
  return work.plan.steps.map(step => {
    const done = work.done[step.id] ?? null;
    const addonDone = work.addon ? (work.catchUp?.[step.id] ?? null) : null;
    const addonMissing = work.addon
      ? step.uses.filter(food => !(materials.get(food)?.addonReady))
      : [];
    const missing = step.uses.filter(food => !materials.get(food)?.ready);
    const before = step.after.filter(id => !work.done[id]);
    // 插班生效后，尚未完成的环节还要求前置环节已覆盖扩充后的全组人数。
    const beforeCoverage = work.addon
      ? step.after.filter(id => !covered.has(id))
      : [];
    const active = ['reserved','teaching'].includes(work.state);
    // 原示范确认：食材（含增补份额）全部领齐且前置原示范完成。
    const allowed = active && !done && !missing.length && !before.length && !beforeCoverage.length;
    // 迟到学员补做确认：原示范存在、本环节尚未覆盖全组、增补食材已补领、前置环节已覆盖全组。
    const catchUpAllowed = Boolean(work.addon) && active && done && !addonDone && !covered.has(step.id)
      && !addonMissing.length
      && step.after.every(id => covered.has(id));
    return {...step,done,addonAt:addonDone,missing,addonMissing,waitingFor:before,
      waitingCoverage:beforeCoverage,allowed,catchUpAllowed,covered:covered.has(step.id)};
  });
}

export function handout(work, target, at) {
  demand(['reserved','teaching'].includes(work.state),'inactive','小组尚未锁定备料或已结课');
  const entry = findEntry(work,target);
  const allocation = issue(work,target);
  return {...work,state:'teaching',allocation,revision:work.revision+1,
    history:[...work.history,{kind:'issue',lot:entry.lot,entry:entry.id??null,at}]};
}

export function demonstrated(work,id,at) {
  lesson(work.plan.menu,id);
  const row = stageStatus(work).find(item => item.id === id);
  demand(row.allowed,'not_ready','请先领取本环节食材并完成前置环节',409,
    {missing:row.missing,before:row.waitingFor,done:Boolean(row.done)});
  const base={...work,state:'teaching',revision:work.revision+1,
    done:{...work.done,[id]:at},history:[...work.history,{kind:'step',step:id,at}]};
  // 插班后才首次确认的环节，前置均已覆盖全组且本环节食材含增补份额领齐，直接视为覆盖。
  if (work.addon) return {...base,covered:[...coveredSteps(work),id]};
  return base;
}

// 迟到学员对原已完成环节的补做确认。
export function caughtUp(work,id,at) {
  demand(work.addon,'no_addon','当前没有插班安排');
  lesson(work.plan.menu,id);
  const row = stageStatus(work).find(item => item.id === id);
  demand(work.done[id],'not_demoed','原示范尚未完成，不能确认插班补做',409);
  demand(!work.catchUp?.[id],'already_caught_up','该环节插班补做已确认',409);
  demand(row.catchUpAllowed,'catchup_blocked','插班增补食材未补领或前置环节尚未覆盖全组',409,
    {missing:row.addonMissing});
  const covered=[...coveredSteps(work),id];
  return {...work,revision:work.revision+1,catchUp:{...(work.catchUp??{}),[id]:at},covered,
    history:[...work.history,{kind:'catchup',step:id,at}]};
}

export function finish(work,at) {
  demand(work.state === 'teaching','inactive','只有已开展的工坊可结课');
  demand(Object.keys(work.done).length === work.plan.steps.length,'steps_incomplete','所有演示完成才能签发');
  demand(materialStatus(work).every(row => row.ready),'materials_incomplete','还有食材未领取');
  if (work.addon) {
    const pending = work.plan.steps.filter(step => !coveredSteps(work).has(step.id))
      .map(step => step.id);
    demand(!pending.length,'catchup_incomplete','插班学员的环节补做尚未全部确认',409,{steps:pending});
  }
  const record = {
    id:work.id,plan:work.plan,allocation:work.allocation,done:work.done,
    catchUp:work.catchUp??{},covered:coveredSteps(work),addon:work.addon,at,
    revision:work.revision+1,history:[...work.history,{kind:'finish',at}],
  };
  return {...work,state:'finished',revision:record.revision,record,history:record.history};
}
