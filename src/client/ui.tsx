import {useEffect,useRef,useState,type ReactNode} from 'react';
import {X,ChevronRight,Leaf,ArrowUpRight} from 'lucide-react';
import type {Member,MemberId} from '../shared/types';
export function Avatar({member,small=false}:{member:Member;small?:boolean}){return <span className={'avatar '+(small?'small':'')} style={{background:member.color+'18',color:member.color}} aria-label={member.name}>{member.avatar}</span>;}
export function MemberLabel({id,members}:{id:MemberId|null;members:Member[]}){const m=members.find(m=>m.id===id);return m?<span className="member-label"><span style={{background:m.color}}/>{m.name}</span>:<span className="muted">調整が必要</span>;}
export function Section({title,note,action,children}:{title:string;note?:string;action?:ReactNode;children:ReactNode}){return <section className="section"><div className="section-head"><div><h2>{title}</h2>{note&&<p>{note}</p>}</div>{action}</div>{children}</section>;}
export function Empty({icon='🌿',title,body,action}:{icon?:string;title:string;body?:string;action?:ReactNode}){return <div className="empty"><h3>{title}</h3>{body&&<p>{body}</p>}{action}</div>;}
export function Sheet({title,children,onClose}:{title:string;children:ReactNode;onClose:()=>void}){
 const ref=useRef<HTMLDialogElement>(null);
 useEffect(()=>{const previous=document.activeElement as HTMLElement|null;ref.current?.showModal();document.body.style.overflow='hidden';return()=>{document.body.style.overflow='';previous?.focus();};},[]);
 return <dialog ref={ref} className="sheet" onCancel={e=>{e.preventDefault();onClose();}} onClick={e=>{if(e.target===ref.current)onClose();}} aria-label={title}><div className="sheet-inner"><div className="sheet-handle"/><header className="sheet-header"><div><h2>{title}</h2></div><button className="icon-button" aria-label="閉じる" onClick={onClose}><X size={21}/></button></header><div className="sheet-body">{children}</div></div></dialog>;
}
export function Field({label,children,hint}:{label:string;children:ReactNode;hint?:string}){return <label className="field"><span>{label}</span>{children}{hint&&<small>{hint}</small>}</label>;}
export function NumberField({label,value,onChange,min,max,step=1,required=true,disabled=false,hint}:{label:string;value:number;onChange:(value:number)=>void;min?:number;max?:number;step?:number;required?:boolean;disabled?:boolean;hint?:string}){
 const [draft,setDraft]=useState(String(value));const committed=useRef(value);
 useEffect(()=>{if(value!==committed.current){committed.current=value;setDraft(String(value));}},[value]);
 const change=(raw:string)=>{setDraft(raw);if(raw.trim()!==''&&Number.isFinite(Number(raw))){committed.current=Number(raw);onChange(Number(raw));}};
 return <Field label={label} hint={hint}><input type="number" inputMode="numeric" min={min} max={max} step={step} required={required} disabled={disabled} value={draft} onInput={e=>change(e.currentTarget.value)} onChange={e=>change(e.target.value)}/></Field>;
}
export function ErrorBox({error}:{error:string}){return error?<div className="form-error" role="alert">{error}</div>:null;}
export function TextLink({children,onClick}:{children:ReactNode;onClick:()=>void}){return <button className="text-link" onClick={onClick}>{children}<ChevronRight size={15}/></button>;}
export function Brand(){return <span className="brand"><span className="brand-icon"><Leaf size={21} strokeWidth={1.6}/></span>futari<span className="brand-dot">.</span></span>;}
export function MoreButton({onClick}:{onClick:()=>void}){return <button className="icon-button" aria-label="詳細を開く" onClick={onClick}><ArrowUpRight size={19}/></button>;}
