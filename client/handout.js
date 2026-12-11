import {query} from './api.js';
import {actions,button,el,grams,h,p,panel,states} from './ui.js';

function batch(row,part,settings) {
  const caption=part.issued===part.grams?'已发料':'待领取';
  const target=part.id??part.lot;
  const tag=part.addon?p('插班增补',{class:'note'}):null;
  return el('li',{},p(part.lot+' · '+grams(part.grams)+' · '+caption),tag,
    actions(button('确认发料',()=>settings.submit('issue',{lot:target,revision:settings.revision}),
      {'data-issue':target,disabled:!settings.active||Boolean(part.issued)})));
}

function totals(row) {
  const filled=el('progress',{class:'progress',max:row.grams,value:row.issued,'aria-label':row.name+'领取进度'});
  const addon=row.addonHeld
    ? p('插班增补 '+grams(row.addonIssued)+' / '+grams(row.addonHeld),{'data-addon-row':row.food})
    : null;
  return [h(3,row.name),p('已领 '+grams(row.issued)+' / 需 '+grams(row.grams)),filled,addon];
}

export async function handout(host,id,events) {
  const work=await query('group/'+id+'/materials',{signal:events.signal});
  if (events.signal.aborted) return;
  const settings={revision:work.revision,submit:events.submit,active:['reserved','teaching'].includes(work.state)};
  const addonHost=el('div',{'data-addon-host':true});
  const rows=work.rows.map(row=>panel(...totals(row),
    row.lots.length?el('ol',{class:'rows'},...row.lots.map(part=>batch(row,part,settings)))
      :p('尚未分配批次。',{class:'note'})));
  const withdraw=work.addon
    ? actions(button('撤回插班',async()=>(await import('./addon.js')).withdrawDialog(addonHost,id,work.revision,events),
      {class:'alt','data-withdraw-open':true}))
    : null;
  host.replaceChildren(h(2,'分组领料',{'data-materials':id}),p(states[work.state]),
    work.addon?p('当前插班增补 '+work.addon.count+' 人 · 增补未发可撤回',{'data-addon-active':true}):null,
    withdraw,...rows,addonHost);
}
