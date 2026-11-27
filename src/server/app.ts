import {z} from 'zod';
import type {MemberId,Household,Bootstrap} from '../shared/types';
import {loadState,saveState,Conflict} from './store';
import {checkWriteRequest,AuthError,type AuthEnv} from './auth';
import {executeAction,applyEvent,addNotice,log,ActionError} from './actions';
import {replan,todayJst} from '../shared/planner';
import {syncNotifications,deliverNotifications,subscribePush,removePush,queueTestPush,type PushEnv} from './push';
export interface Env extends AuthEnv,PushEnv {ASSETS:Fetcher;APP_NAME?:string}
const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'};
export function json(data:unknown,status=200){return new Response(JSON.stringify(data),{status,headers});}
function sanitize(state:Household,me:MemberId):Household{const copy=structuredClone(state);copy.appliedKeys=[];copy.events=copy.events.map(e=>e.private&&e.member!==me?{...e,title:'予定あり'}:e);copy.notices=copy.notices.filter(n=>n.member===me);return copy;}
function bootstrap(state:Household,me:MemberId,env:Env,local:boolean):Bootstrap{return {state:sanitize(state,me),me,local,pushKey:env.VAPID_PUBLIC_KEY??null,pushReady:!!(env.VAPID_PRIVATE_KEY&&env.VAPID_PUBLIC_KEY&&env.VAPID_SUBJECT),serverTime:new Date().toISOString()};}
async function body(request:Request){const text=await request.text();if(text.length>120000)throw new ActionError('一度に送れるデータ量を超えています。',413);try{return JSON.parse(text);}catch{throw new ActionError('入力を確認してください。',400);}}
export async function handle(request:Request,env:Env,ctx:ExecutionContext,me:MemberId,local=false):Promise<Response>{
 try{
 const path=new URL(request.url).pathname;const now=new Date();
 if(!path.startsWith('/api/')){
   const res=await env.ASSETS.fetch(request);const h=new Headers(res.headers);h.set('X-Content-Type-Options','nosniff');h.set('Referrer-Policy','same-origin');h.set('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'");
   if(res.headers.get('Content-Type')?.includes('text/html'))h.set('Cache-Control','private, no-store');
   return new Response(res.body,{status:res.status,headers:h});
 }
 if(request.method==='GET'){
   if(path==='/api/v1/revision'){
     const root=await env.DB.prepare("SELECT version FROM households WHERE id='futari'").first<{version:number}>();
     return json({data:{version:root?.version??0}});
   }
   const state=await loadState(env.DB);
   if(path==='/api/v1/bootstrap')return json({data:bootstrap(state,me,env,local)});
   if(path==='/api/v1/backup')return json({schema_version:1,exported_at:now.toISOString(),state:sanitize(state,me)});
   throw new ActionError('見つかりません。',404);
 }
 if(request.method!=='POST')throw new ActionError('この操作は許可されていません。',405);
 checkWriteRequest(request);const input=await body(request);
 if(path==='/api/v1/push/subscribe'){await subscribePush(env,me,input);return json({ok:true});}
 if(path==='/api/v1/push/unsubscribe'){await removePush(env,me,z.object({endpoint:z.string()}).parse(input).endpoint);return json({ok:true});}
 if(path==='/api/v1/push/test'){
   if(!env.VAPID_PRIVATE_KEY)throw new ActionError('Push通知の配信設定を準備中です。');
   await queueTestPush(env,me,now);ctx.waitUntil(deliverNotifications(env,now));return json({ok:true});
 }
 const state=await loadState(env.DB);const before=structuredClone(state);
 if(path==='/api/v1/plan/preview'){
   const event=applyEvent(state,input.event,me);const changes=replan(state,now);
   return json({data:{event,changes,baseVersion:before.version,expiresAt:new Date(now.getTime()+10*60_000).toISOString()}});
 }
 const envelope=z.object({version:z.number().int().min(0),key:z.string().uuid()}).parse(input);
 const key=me+':'+envelope.key;
 if(state.appliedKeys.includes(key))return json({data:bootstrap(state,me,env,local),text:'保存済みです',changes:[]});
 if(envelope.version!==state.version)throw new Conflict();
 let changes;let text;
 if(path==='/api/v1/plan/apply'){
   const p=z.object({expiresAt:z.string().datetime(),event:z.unknown()}).parse(input);
   if(new Date(p.expiresAt)<now||new Date(p.expiresAt).getTime()>now.getTime()+10*60_000)throw new Conflict('プレビューの有効期限が切れました。もう一度確認してください。');
   const event=applyEvent(state,p.event,me);changes=replan(state,now);if(changes.length)state.planVersion++;
   text='予定と家事の調整を保存しました';log(state,me,event.type==='overtime'?'今日の帰宅時間を変更しました':'予定を更新しました',now,event.id);
   for(const m of state.members)addNotice(state,m.id,'予定が変わりました',`${changes.length}件の家事・買い物を調整しました。`,'/calendar',now);
 }else if(path==='/api/v1/actions'){
   const p=z.object({action:z.string(),payload:z.unknown()}).parse(input);const result=executeAction(state,p.action,p.payload,me,now);changes=result.changes;text=result.text;
   if(!result.changed)return json({data:bootstrap(state,me,env,local),text,changes});
 }else throw new ActionError('見つかりません。',404);
 state.appliedKeys.push(key);await saveState(env.DB,before,state,now);
 ctx.waitUntil(syncNotifications(env,state,now).catch(()=>{console.error('Notification scheduling failed');}));
 return json({data:bootstrap(state,me,env,local),text,changes});
 }catch(e){return errorResponse(e);}
}
export function errorResponse(e:unknown):Response{
 if(e instanceof z.ZodError)return json({error:e.issues[0]?.message??'入力を確認してください。'},422);
 if(e instanceof Conflict)return json({error:e.message},409);
 if(e instanceof AuthError||e instanceof ActionError)return json({error:e.message},e.status);
 console.error('Request failed');return json({error:'保存できませんでした。通信を確認して再試行してください。'},500);
}
export async function scheduled(env:Env):Promise<void>{
 const now=new Date();
 for(let attempt=0;attempt<3;attempt++){
   const state=await loadState(env.DB);const before=structuredClone(state);const changes=replan(state,now);if(changes.length)state.planVersion++;
   if(JSON.stringify(before)!==JSON.stringify(state)){
     try{await saveState(env.DB,before,state,now);}catch(e){if(e instanceof Conflict)continue;throw e;}
   }
   await syncNotifications(env,state,now);break;
 }
 await deliverNotifications(env,now);
}
