import {useState, type FormEvent} from 'react';
import {Check, Plus} from 'lucide-react';
import type {Household, MemberId} from '../shared/types';
import {todayJst} from '../shared/planner';
import {localInput, fromLocal} from './api';
import {Sheet, Field, NumberField, ErrorBox} from './ui';
import type {Mutate} from './forms';

export function ChoreEntry({state,me,initialDate,record=false,mutate,onClose,onRecurring}:{state:Household;me:MemberId;initialDate?:string;record?:boolean;mutate:Mutate;onClose:()=>void;onRecurring:()=>void}){
 const today=todayJst();
 const [date,setDate]=useState(initialDate??today);
 const [done,setDone]=useState(record||(initialDate??today)<today);
 const [templateId,setTemplateId]=useState('');
 const [title,setTitle]=useState('');
 const [icon,setIcon]=useState('🧹');
 const [minutes,setMinutes]=useState(20);
 const [by,setBy]=useState<MemberId>(me);
 const [time,setTime]=useState(localInput(new Date().toISOString()).slice(11));
 const [error,setError]=useState('');
 const [busy,setBusy]=useState(false);
 function select(id:string){
  setTemplateId(id);setError('');
  const t=state.templates.find(t=>t.id===id);
  if(t){setTitle(t.title);setIcon(t.icon);setMinutes(t.minutes);}
 }
 async function submit(event:FormEvent){
  event.preventDefault();if(busy)return;setBusy(true);setError('');
  try{
   await mutate(done?'retrospective_chore':'chore_once',done
    ?{templateId:templateId||null,title,icon,minutes,by,at:fromLocal(date+'T'+time)}
    :{templateId:templateId||null,title,icon,minutes,date});
   onClose();
  }catch(e){setError(e instanceof Error?e.message:'保存できませんでした。');}finally{setBusy(false);}
 }
 return <Sheet title="家事を追加" onClose={onClose}><form className="form" onSubmit={submit}>
  <div className="segmented entry-mode"><button type="button" aria-pressed={!done} className={!done?'active':''} onClick={()=>setDone(false)}>これからやる</button><button type="button" aria-pressed={done} className={done?'active':''} onClick={()=>setDone(true)}>実施済み</button></div>
  <Field label={done?'実施日':'予定日'}><input type="date" required value={date} max={done?today:undefined} onInput={e=>setDate(e.currentTarget.value)} onChange={e=>setDate(e.target.value)}/></Field>
  <Field label="保存済みの家事から選ぶ"><select value={templateId} onChange={e=>select(e.target.value)}><option value="">新しい家事を入力</option>{state.templates.map(t=><option key={t.id} value={t.id}>{t.icon} {t.title}</option>)}</select></Field>
  <Field label="家事名"><input required maxLength={100} disabled={done&&!!templateId} value={title} onChange={e=>setTitle(e.target.value)} placeholder="例：食器を洗う"/></Field>
  {done&&<div className="field-row"><Field label="実施した人"><select value={by} onChange={e=>setBy(e.target.value as MemberId)}>{state.members.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}</select></Field><Field label="実施時刻"><input type="time" required value={time} onInput={e=>setTime(e.currentTarget.value)} onChange={e=>setTime(e.target.value)}/></Field></div>}
  <NumberField label={done?'かかった時間（分）':'目安の時間（分）'} value={minutes} onChange={setMinutes} min={1} max={480}/>
  <ErrorBox error={error}/>
  <button className={done?'success-button':'primary-button'} disabled={busy}>{done?<Check size={18}/>:<Plus size={18}/>} {busy?'保存しています…':done?'完了を記録':'この日に追加'}</button>
  {!done&&<button type="button" className="text-link" onClick={onRecurring}>くり返す家事を新しく登録</button>}
 </form></Sheet>;
}
