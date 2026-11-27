import {z} from 'zod';
import type { Household,MemberId,ShoppingItem,Chore,CalendarEvent,PlanChange } from '../shared/types';
import {replan,todayJst,addDays,effort} from '../shared/planner';
import * as v from './validation';
import {Conflict} from './store';
const uid=()=>crypto.randomUUID();
function required<T extends {id:string}>(list:T[],id:string):T { const x=list.find(x=>x.id===id); if(!x)throw new ActionError('対象が見つかりません。',404);return x; }
function weekendSaturday(date:string){const day=new Date(`${date}T00:00:00Z`).getUTCDay();return day===0?addDays(date,-1):date;}
function occurrenceOnDate(chore:Chore,templateId:string,date:string,weekend=false){
 if(weekend){const saturday=weekendSaturday(date);return chore.key===`${templateId}:weekend:${saturday}`||(chore.templateId===templateId&&weekendSaturday(chore.date)===saturday);}
 return chore.key===`${templateId}:${date}`||(chore.templateId===templateId&&chore.date===date);
}
export class ActionError extends Error { constructor(message:string,public status=422){super(message);} }
export function addNotice(state:Household,member:MemberId,title:string,body:string,url:string,now:Date){state.notices.unshift({id:uid(),member,title,body,url,createdAt:now.toISOString(),read:false});state.notices=state.notices.slice(0,300);}
export function log(state:Household,actor:MemberId|null,text:string,now:Date,entityId?:string){state.activity.unshift({id:uid(),actor,text,at:now.toISOString(),entityId});state.activity=state.activity.slice(0,500);}
function checkPast(at:string,now:Date){if(new Date(at).getTime()>now.getTime()+60_000)throw new ActionError('実績は現在より前の日時を選んでください。');}
function complete(state:Household,input:unknown,now:Date,correction=false){
 const p=v.completionInput.parse(input);const c=required(state.chores,p.id);
 const at=p.at??(c.date<todayJst(now)?new Date(`${c.date}T${c.time??'12:00'}:00+09:00`).toISOString():now.toISOString());
 checkPast(at,now);
 if(c.status==='completed'&&!correction)return false;
 if(['skipped','canceled'].includes(c.status))throw new Conflict('取り消した家事です。最新の状態を確認してください。');
 c.status='completed';c.completedBy=p.by;c.completedAt=at;c.actualMinutes=p.minutes;c.note=p.note;c.requestedTo=null;
 // Planning warnings describe unfinished work. Once completed, keep the history
 // but clear the stale scheduling state so it is not shown as unresolved.
 c.planning='scheduled';c.reasons=[];
 return true;
}
function shoppingItem(p:z.infer<typeof v.shoppingInput>,id:string=uid()):ShoppingItem {return {id,productId:p.productId,checkId:null,title:p.title,quantity:p.quantity,estimate:p.estimate,actual:null,shopper:p.shopper,payer:p.payer,locked:p.shopper!==null,payerLocked:p.payer!==null,date:p.date,dueDate:p.dueDate,time:null,scope:p.scope,status:'needed',planning:'scheduled',purchasedAt:null,purchasedBy:null,sessionId:null,note:p.note};}
function refreshProduct(state:Household,productId:string,now:Date){
 const product=state.products.find(x=>x.id===productId);if(!product)return;
 const latest=state.shopping.filter(x=>x.productId===productId&&x.status==='purchased'&&x.purchasedAt).sort((a,b)=>b.purchasedAt!.localeCompare(a.purchasedAt!))[0];
 product.lastRestocked=latest?.purchasedAt?todayJst(new Date(latest.purchasedAt)):null;
 if(product.lastRestocked)product.nextCheck=addDays(product.lastRestocked,Math.max(1,product.cycle-product.lead));
 else product.nextCheck=product.initialCheck??addDays(todayJst(now),Math.max(1,product.cycle-product.lead));
 for(const check of state.checks.filter(c=>c.productId===productId&&c.response===null)){check.response='skip';check.respondedAt=now.toISOString();}
}
export function applyEvent(state:Household,input:unknown,me:MemberId):CalendarEvent{
 const p=v.eventInput.parse(input);const id=p.id??uid();
 if(p.member&&p.member!==me)throw new ActionError('予定はご本人のアカウントから登録してください。',403);
 const old=state.events.find(e=>e.id===id);
 if(old?.member&&old.member!==me)throw new ActionError('相手の個人予定は変更できません。',403);
 if(p.remove){state.events=state.events.filter(e=>e.id!==id);return {...p,id};}
 const event:CalendarEvent={id,member:p.member,type:p.type,date:p.date,start:p.start,end:p.end,title:p.title||'予定あり',private:p.private};
 state.events=state.events.filter(e=>e.id!==id);state.events.push(event);return event;
}
export function executeAction(state:Household,action:string,input:unknown,me:MemberId,now:Date):{changed:boolean;changes:PlanChange[];text:string}{
 const today=todayJst(now);let text='保存しました';let changed=true;
 switch(action){
 case 'profile': {const p=v.profileInput.parse(input);Object.assign(required(state.members,me),p);text='設定を保存しました';break;}
 case 'settings': state.settings=v.settingsInput.parse(input);text='ふたりの目標を保存しました';break;
 case 'template': {
   const p=v.templateInput.parse(input);const id=p.id??uid();const {applyFuture,...values}=p;
   if(!p.id&&p.recurrence.kind==='once'&&p.recurrence.anchor<today)throw new ActionError('過去に行った家事は「やったことを記録」から登録してください。');
   const previous=p.id?required(state.templates,p.id):undefined;
   if(previous&&applyFuture&&JSON.stringify(previous.recurrence)!==JSON.stringify(p.recurrence)){
     state.chores=state.chores.filter(c=>!(c.templateId===id&&c.status==='planned'&&c.date>=today&&c.lock==='none'));
   }
   state.templates=state.templates.filter(t=>t.id!==id);state.templates.push({...values,id});
   if(applyFuture)for(const c of state.chores.filter(c=>c.templateId===id&&c.status==='planned'&&c.date>=today)){
     if(!p.active){c.status='canceled';continue;}
     c.title=p.title;c.icon=p.icon;c.minutes=p.minutes;c.difficulty=p.difficulty;c.effort=effort(p.minutes,p.difficulty);c.reminder=p.reminder;c.earliest=p.earliest;c.latest=p.latest;c.note=p.note;
     if(c.lock==='none'&&p.fixed){c.assignee=p.fixed;c.lock='assignee';}
   }
   text=p.active?'家事を保存しました':'定期家事を停止しました';break;
 }
 case 'template_instantiate': {
   const p=z.object({id:z.string(),date:v.date}).parse(input);const t=required(state.templates,p.id);
   if(!t.active||t.recurrence.kind!=='manual'||p.date<today)throw new ActionError('有効な「必要なときだけ」の家事を、今日以降に追加できます。');
   state.chores.push({id:uid(),templateId:t.id,key:'manual:'+uid(),title:t.title,icon:t.icon,minutes:t.minutes,difficulty:t.difficulty,effort:effort(t.minutes,t.difficulty),date:p.date,dueDate:addDays(p.date,t.flexDays),earliest:t.earliest,latest:t.latest,time:null,assignee:t.fixed,lock:t.fixed?'assignee':'none',status:'planned',planning:'scheduled',reasons:[],completedBy:null,completedAt:null,actualMinutes:null,reminder:t.reminder,requestedTo:null,declinedBy:null,note:t.note});text='今日の家事に追加しました';break;
 }
 case 'chore_once': {
   const p=z.object({templateId:z.string().nullable().optional(),title:v.templateInput.shape.title.optional(),icon:z.string().max(10).optional(),minutes:z.number().int().min(1).max(480).optional(),date:v.date}).parse(input);
   const t=p.templateId?required(state.templates,p.templateId):undefined;
   if(t&&state.chores.some(c=>c.status!=='canceled'&&occurrenceOnDate(c,t.id,p.date,t.recurrence.kind==='weekend')))
     throw new Conflict('選んだ家事はその日にすでに登録されています。');
   const title=p.title??t?.title??'家事';const icon=p.icon??t?.icon??'🧹';const minutes=p.minutes??t?.minutes??20;
   const difficulty=t?.difficulty??3;const date=p.date;const weekend=!!t&&t.recurrence.kind==='weekend';
   const completionBased=!!t&&['after_completion_days','after_completion_months'].includes(t.recurrence.kind);
   const key=t&&!completionBased?(weekend?`${t.id}:weekend:${weekendSaturday(date)}`:`${t.id}:${date}`):'manual:'+uid();
   const dueDate=date<today?date:addDays(date,t?.flexDays??0);
   state.chores.push({id:uid(),templateId:t?.id??null,key,title,icon,minutes,difficulty,effort:effort(minutes,difficulty),date,dueDate,earliest:t?.earliest??'06:00',latest:t?.latest??'23:00',time:null,assignee:t?.fixed??null,lock:t?.fixed?'assignee':'none',status:'planned',planning:'scheduled',reasons:[],completedBy:null,completedAt:null,actualMinutes:null,reminder:t?.reminder??'due',requestedTo:null,declinedBy:null,note:t?.note??''});
   text='家事を追加しました';break;
 }
 case 'complete': case 'correct_chore': {changed=complete(state,input,now,action==='correct_chore');text=action==='complete'?'完了を記録しました':'実績を訂正しました';break;}
 case 'undo_chore': {const p=z.object({id:z.string()}).parse(input);const c=required(state.chores,p.id);if(c.status!=='completed'){changed=false;break;}c.status='planned';c.completedAt=null;c.completedBy=null;c.actualMinutes=null;text='完了を取り消しました';break;}
 case 'retrospective_chore': {
   const p=z.object({title:v.templateInput.shape.title,icon:z.string().max(10).default('🧹'),by:v.member,at:z.string().datetime(),minutes:z.number().int().min(1).max(480),templateId:z.string().nullable().default(null)}).parse(input);checkPast(p.at,now);
   const template=p.templateId?required(state.templates,p.templateId):undefined;
   const date=todayJst(new Date(p.at));
   const weekend=!!template&&template.recurrence.kind==='weekend';
   if(template&&state.chores.some(c=>c.status==='completed'&&occurrenceOnDate(c,template.id,date,weekend)))throw new Conflict('その日の家事はすでに完了しています。');
   const existing=template&&state.chores.find(c=>['planned','in_progress'].includes(c.status)&&occurrenceOnDate(c,template.id,date,weekend));
   if(existing){complete(state,{id:existing.id,by:p.by,at:p.at,minutes:p.minutes,note:''},now);break;}
   const title=template?.title??p.title;const icon=template?.icon??p.icon;const minutes=template?.minutes??p.minutes;const difficulty=template?.difficulty??3;
   const weekendOccurrence=!!template&&template.recurrence.kind==='weekend';
   const key=template?(weekendOccurrence?`${template.id}:weekend:${weekendSaturday(date)}`:`${template.id}:${date}`):uid();
   const c:Chore={id:uid(),key,templateId:p.templateId,title,icon,minutes,difficulty,effort:effort(minutes,difficulty),date,dueDate:date,earliest:template?.earliest??'00:00',latest:template?.latest??'23:59',time:null,assignee:p.by,lock:'none',status:'completed',planning:'scheduled',reasons:['実施した家事を記録'],completedBy:p.by,completedAt:p.at,actualMinutes:p.minutes,reminder:template?.reminder??'none',requestedTo:null,declinedBy:null,note:template?.note??''};state.chores.push(c);text='実施した家事を記録しました';break;
 }
 case 'chore': {
   const p=z.object({id:z.string(),mode:z.enum(['assign','snooze','skip','start','request','accept','decline','cancel_request']),assignee:v.member.nullable().optional(),date:v.date.optional(),time:v.time.nullable().optional(),lock:z.enum(['none','assignee','all']).optional(),confirmDeadline:z.boolean().default(false)}).parse(input);
   const c=required(state.chores,p.id);if(c.status!=='planned'&&!(c.status==='in_progress'&&['assign','skip'].includes(p.mode)))throw new Conflict('この家事の状態が変わりました。最新の内容を確認してください。');
   if(p.mode==='assign'){
     if(c.requestedTo)throw new ActionError('先にお願いへの回答または取り消しをしてください。');
     if(p.date&&p.date<today)throw new ActionError('予定日は今日以降を選んでください。');
     if(p.date&&p.date>c.dueDate)throw new ActionError('期限を過ぎる場合は、確認してから延期してください。');
     c.assignee=p.assignee??null;if(c.assignee===c.declinedBy)c.declinedBy=null;c.lock=p.lock??(p.assignee?'assignee':'none');if(p.date)c.date=p.date;if(p.time!==undefined)c.time=p.time;text='担当を変更しました';
   }else if(p.mode==='snooze'){
     if(!p.date||p.date<today)throw new ActionError('延期先の日付を選んでください。');
     if(p.date>c.dueDate&&!p.confirmDeadline)throw new ActionError('期限を過ぎるため、確認してから延期してください。');
     c.date=p.date;if(p.date>c.dueDate)c.dueDate=p.date;c.time=p.time??null;
     if(p.assignee!==undefined){c.assignee=p.assignee;if(c.assignee===c.declinedBy)c.declinedBy=null;}if(p.lock!==undefined)c.lock=p.lock;
     text='家事を延期しました';
   }else if(p.mode==='skip'){c.status='skipped';c.requestedTo=null;c.planning='scheduled';c.reasons=[];text='この日の家事をスキップしました';}
   else if(p.mode==='start'){c.status='in_progress';text='家事を始めました';}
   else if(p.mode==='request'){
     if(c.requestedTo){changed=false;break;}if(c.lock!=='none')throw new ActionError('担当の固定を解除してからお願いしてください。');
     const to=p.assignee??(me==='a'?'b':'a');if(to===c.assignee)throw new ActionError('現在の担当者です。');c.requestedTo=to;addNotice(state,to,'代わってもらえる？',`${c.title}のお願いが届いています。`,'/chores?focus='+c.id,now);text='お願いを送りました';
   }else if(p.mode==='accept'){
     if(c.requestedTo!==me)throw new ActionError('このお願いはご本人への依頼ではありません。',403);c.assignee=me;c.declinedBy=null;c.requestedTo=null;c.lock='assignee';text='家事を引き受けました';
   }else if(p.mode==='decline'){
     if(c.requestedTo){if(c.requestedTo!==me)throw new ActionError('このお願いはご本人への依頼ではありません。',403);c.requestedTo=null;text='お願いを辞退しました';}
     else{if(c.assignee!==me)throw new ActionError('ご自身の担当だけ辞退できます。');c.declinedBy=me;c.lock='none';c.assignee=null;c.time=null;text='担当を調整しました';}
   }else{c.requestedTo=null;text='お願いを取り消しました';}
   break;
 }
 case 'shopping': {
   const p=v.shoppingInput.parse(input);const extra=z.object({trackOnly:z.boolean().default(false)}).parse(input);
   let productId=p.productId;
   if(p.cycle>0&&!productId){productId=uid();const first=p.firstCheck??addDays(today,Math.max(1,p.cycle-p.lead));state.products.push({id:productId,title:p.title,category:'日用品',price:p.estimate,cycle:p.cycle,lead:p.lead,nextCheck:first,initialCheck:first,lastRestocked:null,active:true});}
   if(productId)required(state.products,productId);
   if(p.id){const old=required(state.shopping,p.id);if(old.status!=='needed')throw new Conflict('購入済みの商品は履歴から訂正してください。');Object.assign(old,{title:p.title,quantity:p.quantity,estimate:p.estimate,shopper:p.shopper,payer:p.payer,locked:!!p.shopper,payerLocked:!!p.payer,date:p.date,dueDate:p.dueDate,scope:p.scope,note:p.note});}
   else if(!extra.trackOnly)state.shopping.push(shoppingItem({...p,productId}));
   text=extra.trackOnly?'補充の確認を設定しました':'買い物リストに保存しました';break;
 }
 case 'retrospective_shopping': {
   const p=z.object({title:v.templateInput.shape.title,quantity:z.string().max(30).default('1'),actual:v.money,by:v.member,payer:v.member,at:z.string().datetime(),scope:z.enum(['shared','personal','excluded']),productId:z.string().nullable().default(null),note:z.string().max(500).default('')}).parse(input);checkPast(p.at,now);
   if(p.productId)required(state.products,p.productId);
   const date=todayJst(new Date(p.at));const item=shoppingItem({title:p.title,quantity:p.quantity,estimate:null,shopper:p.by,payer:p.payer,date,dueDate:date,scope:p.scope,note:p.note,productId:p.productId,cycle:0,lead:0});
   Object.assign(item,{status:'purchased',actual:p.actual,purchasedBy:p.by,purchasedAt:p.at,sessionId:uid()});state.shopping.push(item);
   if(p.productId)refreshProduct(state,p.productId,now);text='実際に買ったものを記録しました';break;
 }
 case 'purchase': case 'correct_purchase': {
   const p=v.purchaseInput.parse(input);checkPast(p.at,now);const sessionId=uid();
   const ids=new Set(p.items.map(x=>x.id));if(ids.size!==p.items.length)throw new ActionError('同じ商品が重複しています。');
   let count=0;
   for(const x of p.items){const item=required(state.shopping,x.id);if(item.status==='purchased'&&action==='purchase')continue;if(item.status==='canceled')throw new Conflict('取り消した商品です。');
     Object.assign(item,{status:'purchased',actual:x.actual,payer:x.payer,purchasedBy:p.by,purchasedAt:p.at,sessionId:action==='correct_purchase'?(item.sessionId??sessionId):sessionId,scope:x.scope??item.scope});count++;
     if(item.productId)refreshProduct(state,item.productId,now);
   }
   changed=count>0;text=action==='correct_purchase'?'購入実績を訂正しました':'購入を記録しました';break;
 }
 case 'undo_purchase': {const p=z.object({id:z.string()}).parse(input);const item=required(state.shopping,p.id);if(item.status!=='purchased'){changed=false;break;}item.status='needed';item.actual=null;item.purchasedBy=null;item.purchasedAt=null;item.sessionId=null;if(item.productId)refreshProduct(state,item.productId,now);text='購入を取り消しました';break;}
 case 'cancel_shopping': {const p=z.object({id:z.string()}).parse(input);const item=required(state.shopping,p.id);if(item.status==='purchased')throw new ActionError('購入履歴から取り消してください。');item.status='canceled';text='買い物を取り消しました';break;}
 case 'product': {
   const p=z.object({id:z.string(),title:v.templateInput.shape.title,price:v.money,cycle:z.number().int().min(1).max(365),lead:z.number().int().min(0).max(30),nextCheck:v.date,active:z.boolean()}).parse(input);Object.assign(required(state.products,p.id),p);text='補充の設定を保存しました';break;
 }
 case 'replenishment': {
   const p=z.object({id:z.string(),response:z.enum(['buy','still_have','skip'])}).parse(input);const check=required(state.checks,p.id);if(check.response){changed=false;break;}
   const product=required(state.products,check.productId);check.response=p.response;check.respondedAt=now.toISOString();
   if(p.response==='buy'){
     if(!state.shopping.some(i=>i.productId===product.id&&i.status==='needed'))state.shopping.push(shoppingItem({title:product.title,quantity:'1',estimate:product.price,shopper:null,payer:null,date:today,dueDate:addDays(today,3),scope:'shared',note:'',productId:product.id,cycle:0,lead:product.lead},'shop_'+check.id));
     const item=state.shopping.find(i=>i.productId===product.id&&i.status==='needed');if(item)item.checkId=check.id;
   }else product.nextCheck=addDays(today,p.response==='still_have'?Math.max(2,Math.min(7,Math.floor(product.cycle/4))):product.cycle);
   text=p.response==='buy'?'買い物リストに追加しました':p.response==='still_have'?'確認を少し先にしました':'今回の確認をスキップしました';break;
 }
 case 'notices_read': state.notices.forEach(n=>{if(n.member===me)n.read=true;});text='お知らせを確認しました';break;
 case 'replan': text='予定を見直しました';break;
 default:throw new ActionError('この操作には対応していません。',400);
 }
 if(!changed)return {changed:false,changes:[],text};
 const changes=replan(state,now);if(changes.length)state.planVersion++;
 log(state,me,text,now,(input as {id?:string})?.id);
 for(const member of state.members){const relevant=changes.filter(c=>!c.id.startsWith('ch_')||state.chores.some(x=>x.id===c.id&&x.assignee===member.id));if(relevant.length)addNotice(state,member.id,'予定を調整しました',`${relevant.length}件の予定が変わりました。`,'/calendar',now);}
 return {changed:true,changes,text};
}
