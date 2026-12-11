import {query} from './api.js';
import {actions,button,el,form,grams,h,p,panel} from './ui.js';

const shut=(host,d)=>{d.remove();host.replaceChildren();document.removeEventListener('keydown',d._esc);};
const modal=(host,node)=>{
  const dialog=el('div',{class:'modal','data-addon-dialog':true},node);
  dialog._esc=e=>{if(e.key==='Escape')shut(host,dialog);};
  document.addEventListener('keydown',dialog._esc);
  host.replaceChildren(dialog);
  return dialog;
};
const countInput=v=>el('input',{type:'number',name:'count',min:1,max:10,required:true,value:v});

function card(data){
  const rows=data.rows.map(r=>el('li',{},h(3,r.name),
    p('增补 '+grams(r.delta)+' · 余量 '+grams(r.available)),
    p(r.missing?'尚缺 '+grams(r.missing):'余量足够',{class:r.missing?'error':'note'})));
  return [p('插班后 '+data.target+' 人',{'data-addon-target':data.target}),
    el('ul',{class:'rows'},...rows),
    p(data.ready?'差额可全部锁定。':'自由余量不足，插班将被拒绝。',
      {'data-addon-ready':String(data.ready),class:data.ready?'note':'error'}),
    el('ol',{class:'rows'},...data.allocation.map(a=>el('li',{},p(a.lot+' · '+grams(a.grams)))))];
}

// 迟到插班办理窗：核对差额、确认插班。
export async function addonDialog(host,id,revision,events){
  const body=el('div',{'data-addon-body':true,'aria-live':'polite'});
  const dialog=modal(host,panel(h(2,'迟到插班办理'),body,
    actions(button('关闭',()=>shut(host,dialog),{class:'alt'}))));
  const inspect=async count=>{
    if(!Number.isInteger(count)||count<1){body.textContent='请填写 1 人以上的插班人数。';return;}
    body.textContent='正在核对自由余量…';
    try{
      const data=await query('group/'+id+'/addon-preview?count='+count,{signal:events.signal});
      if(events.signal.aborted)return;
      body.replaceChildren(...card(data),
        form(()=>events.submit('addon',{count,revision}),
          el('label',{},'插班人数',countInput(count)),
          actions(el('button',{type:'submit','data-addon-confirm':true},'确认插班'))));
    }catch(e){if(!events.signal.aborted)body.textContent=e.message;}
  };
  body.replaceChildren(form(v=>inspect(Number(v.get('count'))),
    el('label',{},'新增人数',countInput(1)),
    actions(el('button',{type:'submit','data-addon-check':true},'核对差额'))));
}

// 撤回窗：仅未发增补时可撤回。
export function withdrawDialog(host,id,revision,events){
  const dialog=modal(host,panel(h(2,'撤回插班'),p('增补全部未发时可撤回，撤回后恢复插班前状态。'),
    actions(button('确认撤回',()=>events.submit('withdraw',{revision}),{'data-withdraw-confirm':true}),
      button('关闭',()=>shut(host,dialog),{class:'alt'}))));
}
