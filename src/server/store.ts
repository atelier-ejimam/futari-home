import type { Household } from '../shared/types';
import { createHousehold } from '../shared/planner';
export const kinds = ['members','templates','chores','shopping','products','checks','events','notices','activity'] as const;
export class Conflict extends Error { constructor(message = '相手が先に更新しました。最新の内容で、もう一度お試しください。') { super(message); } }
export async function loadState(db: D1Database): Promise<Household> {
 const rows = await db.batch([
   db.prepare("SELECT version,plan_version,metadata FROM households WHERE id='futari'"),
   db.prepare("SELECT kind,payload FROM records WHERE household_id='futari' ORDER BY kind,id")
 ]);
 const root = rows[0].results[0] as {version:number;plan_version:number;metadata:string} | undefined;
 if (!root) throw new Error('データベースの初期設定が必要です。');
 const state:Household = Object.assign(createHousehold(), JSON.parse(root.metadata), {version:root.version, planVersion:root.plan_version});
 for (const row of rows[1].results as {kind:typeof kinds[number];payload:string}[]) {
   (state[row.kind] as unknown[]).push(JSON.parse(row.payload));
 }
 // Default members exist in the pure initializer; persisted profiles replace them.
 state.members = [...new Map(state.members.map(m=>[m.id,m])).values()];
 state.notices.sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
 state.activity.sort((a,b)=>b.at.localeCompare(a.at));
 return state;
}
export async function saveState(db:D1Database, before:Household, next:Household, now:Date):Promise<void> {
 const token = crypto.randomUUID();
 const {schema,settings,generatedDate,appliedKeys} = next;
 const statements = [db.prepare("UPDATE households SET version=version+1,plan_version=?,metadata=?,write_token=?,updated_at=? WHERE id='futari' AND version=?")
   .bind(next.planVersion,JSON.stringify({schema,settings,generatedDate,appliedKeys:appliedKeys.slice(-1500)}),token,now.toISOString(),before.version)];
 for (const kind of kinds) {
   const old = new Map((before[kind] as {id:string}[]).map(x=>[x.id,JSON.stringify(x)]));
   const changed:Record<string,unknown>[]=[];
   for (const entry of next[kind] as unknown as Record<string,unknown>[]) {
     const payload=JSON.stringify(entry);
     if(old.get(entry.id as string)===payload) continue;
     changed.push({id:entry.id,status:entry.status??null,date:entry.date??entry.nextCheck??null,member:entry.assignee??entry.member??null,payload});
   }
   if(changed.length)statements.push(db.prepare(`INSERT INTO records(household_id,kind,id,status,local_date,member_id,payload)
       SELECT 'futari',?,json_extract(value,'$.id'),json_extract(value,'$.status'),json_extract(value,'$.date'),json_extract(value,'$.member'),json_extract(value,'$.payload')
       FROM json_each(?) WHERE EXISTS(SELECT 1 FROM households WHERE id='futari' AND write_token=?)
       ON CONFLICT(household_id,kind,id) DO UPDATE SET status=excluded.status,local_date=excluded.local_date,member_id=excluded.member_id,payload=excluded.payload,version=records.version+1`)
       .bind(kind,JSON.stringify(changed),token));
   const current = new Set((next[kind] as {id:string}[]).map(x=>x.id));
   const removed=[...old.keys()].filter(id=>!current.has(id));
   if(removed.length)statements.push(db.prepare("DELETE FROM records WHERE household_id='futari' AND kind=? AND id IN(SELECT value FROM json_each(?)) AND EXISTS(SELECT 1 FROM households WHERE id='futari' AND write_token=?)").bind(kind,JSON.stringify(removed),token));
 }
 const result=await db.batch(statements);
 if(result[0].meta.changes!==1) throw new Conflict();
 next.version=before.version+1;
}
