import type {Household,MemberId} from './types';
import {todayJst,effort} from './planner';
export function monthlyStats(s:Household,month:string){
 const actual={a:0,b:0},planned={a:0,b:0},spend={a:0,b:0},forecast={a:0,b:0};let unknown=0;let count=0;
 for(const c of s.chores){
   if(c.status==='completed'&&c.completedBy&&c.completedAt&&todayJst(new Date(c.completedAt)).startsWith(month)){actual[c.completedBy]+=c.actualMinutes===null?c.effort:effort(c.actualMinutes,c.difficulty);count++;}
   if(c.status==='planned'&&c.assignee&&c.planning==='scheduled'&&c.date.startsWith(month))planned[c.assignee]+=c.effort;
 }
 const sessions=new Map<string,{by:MemberId;count:number}>();
 const futureTrips=new Map<string,{by:MemberId;count:number}>();
 for(const item of s.shopping){
   if(item.status==='purchased'&&item.purchasedAt&&todayJst(new Date(item.purchasedAt)).startsWith(month)){
     if(item.purchasedBy){const key=item.sessionId??item.id;const trip=sessions.get(key)??{by:item.purchasedBy,count:0};trip.count++;sessions.set(key,trip);}
     if(item.scope==='shared'){if(item.actual===null)unknown++;else if(item.payer)spend[item.payer]+=item.actual;}
   }else if(item.status==='needed'&&item.date.startsWith(month)){
     if(item.scope==='shared'&&item.estimate!==null&&item.payer)forecast[item.payer]+=item.estimate;
     if(item.shopper&&item.planning==='scheduled'){const key=item.shopper+item.date+item.time;const trip=futureTrips.get(key)??{by:item.shopper,count:0};trip.count++;futureTrips.set(key,trip);}
   }
 }
 for(const trip of sessions.values())actual[trip.by]+=8+trip.count*3;
 for(const trip of futureTrips.values())planned[trip.by]+=8+trip.count*3;
 return {actual,planned,spend,forecast,unknown,count,trips:sessions.size};
}
