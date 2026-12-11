import {inventory,allocate} from './allocation.js';
import {groupPlan} from '../workshop/menu.js';
import {demand,quantity} from '../workshop/rules.js';

// 插班只对新增学员的食材差额，按批次到货先后从当前自由余量追加锁定。
export function addonPlan(work,added) {
  quantity(added,1,10,'插班人数');
  const target=work.plan.count+added;
  demand(target<=10,'too_many','插班后本组人数不能超过 10 人',422);
  const grown=groupPlan({menu:work.plan.menu,label:work.plan.label,count:target});
  const before=new Map(work.plan.rows.map(row=>[row.food,row.grams]));
  return grown.rows
    .map(row=>({food:row.food,name:row.name,each:row.each,
      grams:row.grams,delta:row.grams-(before.get(row.food)??0)}))
    .filter(row=>row.delta>0);
}

export function addonPreview(work,works,added) {
  const rows=addonPlan(work,added);
  // 插班差额只能从当前真实自由余量锁定，不能复用本组已锁定未发的承诺。
  const available=inventory(works);
  const proposed=allocate({rows:rows.map(row=>({food:row.food,name:row.name,grams:row.delta}))},available);
  return {
    id:work.id,revision:work.revision,added,target:work.plan.count+added,
    rows:rows.map(row=>{
      const free=available.filter(batch=>batch.food===row.food).reduce((sum,batch)=>sum+batch.free,0);
      return {...row,available:free,missing:Math.max(0,row.delta-free)};
    }),
    allocation:proposed.allocation,shortages:proposed.shortages,ready:proposed.ready,
  };
}

// 任何食材自由余量不足即整体拒绝，调用方不得改写原工作版。
export function reserveAddon(work,works,added,at) {
  demand(['reserved','teaching'].includes(work.state),'inactive','只有已锁定备料且未结课的小组可办理插班');
  demand(!work.addon,'addon_open','已存在待撤回的插班，请先撤回或完成补领');
  const preview=addonPreview(work,works,added);
  demand(preview.ready,'shortage','自由余量不足以覆盖插班差额',409,{shortages:preview.shortages});
  const counts=new Map();
  const entries=preview.allocation.map(part=>{
    const serial=(counts.get(part.lot)??0)+1;
    counts.set(part.lot,serial);
    return {...part,id:part.lot+'#'+serial,addon:true};
  });
  return {entries,rows:preview.rows,target:preview.target};
}

// 撤回仅释放本次插班未发的增补克数；任一增补条目已发料则不可撤回。
export function withdrawAddon(work) {
  demand(work.addon,'no_addon','当前没有可撤回的插班');
  const issued=work.allocation.filter(item=>item.addon&&item.issued>0);
  demand(!issued.length,'addon_issued','插班增补食材已有发放，不能撤回',409,
    {lots:[...new Set(issued.map(item=>item.lot))]});
  const ids=new Set(work.addon.entries);
  return work.allocation.filter(item=>!(item.addon&&ids.has(item.id)));
}
