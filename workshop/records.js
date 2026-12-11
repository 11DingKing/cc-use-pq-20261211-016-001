import {title} from '../ingredients/pantry.js';
import {lesson,recipe} from './menu.js';
import {demand} from './rules.js';

export function overview(record) {
  demand(record,'no_record','这个小组尚未结课',404);
  return {
    id:record.id,label:record.plan.label,count:record.plan.count,
    menu:recipe(record.plan.menu).title,at:record.at,revision:record.revision,
    ingredients:record.plan.rows.length,steps:Object.keys(record.done).length,
  };
}

// 同一物理批次可能同时承载原示范与插班增补，累计实发克数需按批次聚合。
function lotSummary(record,food) {
  const totals=new Map();
  for (const item of record.allocation.filter(part=>part.food===food)) {
    const line=totals.get(item.lot)??{lot:item.lot,issued:0};
    line.issued+=item.issued;
    totals.set(item.lot,line);
  }
  return [...totals.values()].sort((a,b)=>a.lot.localeCompare(b.lot));
}

export function detail(record) {
  const head = overview(record);
  return {...head,
    materials:record.plan.rows.map(row => ({
      ...row,lots:lotSummary(record,row.food),
    })),
    completed:record.plan.steps.map(step => ({
      ...step,at:record.done[step.id],catchUpAt:record.catchUp?.[step.id]??null,
      explanation:lesson(record.plan.menu,step.id).explanation,
    })),
  };
}

export function printable(record) {
  const summary = detail(record);
  const lines = [
    '中餐工坊 · 课后记录',summary.label,summary.menu+' · '+summary.count+' 人',
    '工作版 '+summary.revision,'签发 '+summary.at,'','备料明细',
  ];
  for (const row of summary.materials) {
    lines.push(row.name+' · '+row.grams+' g');
    for (const part of row.lots) lines.push('  '+part.lot+' · 累计实发 '+part.issued+' g');
  }
  lines.push('','演示记录');
  for (const step of summary.completed) {
    lines.push(step.title+' · 原示范 '+step.at,step.explanation);
    if (step.catchUpAt) lines.push(step.title+' · 插班补做 '+step.catchUpAt);
  }
  return lines.join('\n')+'\n';
}

export function actionLog(work) {
  return work.history.map(event => {
    if (event.kind === 'issue') {
      const entry = event.entry
        ? work.allocation.find(item=>item.id===event.entry)
        : work.allocation.find(item=>!item.id&&item.lot===event.lot);
      const gramsText = entry ? entry.grams : null;
      const food = entry ? title(entry.food) : '';
      const suffix = entry?.addon ? '（插班增补）' : '';
      return {...event,label:'领料 '+food+' · '+gramsText+' g'+suffix};
    }
    if (event.kind === 'step') return {...event,label:'完成 '+lesson(work.plan.menu,event.step).title};
    if (event.kind === 'catchup') return {...event,label:'确认插班补做 · '+lesson(work.plan.menu,event.step).title};
    const labels = {plan:'调整准备稿',reserve:'锁定备料',cancel:'取消准备',finish:'签发课后记录',
      withdraw:'撤回插班'};
    if (event.kind==='addon') return {...event,label:'迟到插班 · 增加 '+event.count+' 人'};
    return {...event,label:labels[event.kind]};
  });
}
