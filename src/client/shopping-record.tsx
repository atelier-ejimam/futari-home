import {useState,type FormEvent} from 'react';
import {ArrowRight} from 'lucide-react';
import type {Household,MemberId,Product,ShoppingItem} from '../shared/types';
import {fromLocal,localInput,yen} from './api';
import {ErrorBox,Field,Sheet} from './ui';
import type {Mutate} from './forms';

function message(error:unknown){return error instanceof Error?error.message:'購入を記録できませんでした。';}
function initialLocalDateTime(date?:string){
 const local=localInput(new Date().toISOString());
 return date?date+local.slice(10):local;
}

export function ShoppingRecordForm({state,me,mutate,onClose,initialDate}:{state:Household;me:MemberId;mutate:Mutate;onClose:()=>void;initialDate?:string}){
 const [title,setTitle]=useState('');
 const [quantity,setQuantity]=useState('1');
 const [actual,setActual]=useState('');
 const [by,setBy]=useState<MemberId>(me);
 const [payer,setPayer]=useState<MemberId>(me);
 const [at,setAt]=useState(initialLocalDateTime(initialDate));
 const [scope,setScope]=useState<'shared'|'personal'|'excluded'>('shared');
 const [productId,setProductId]=useState('');
 const [neededId,setNeededId]=useState('');
 const [error,setError]=useState('');
 const [busy,setBusy]=useState(false);
 const products:Product[]=state.products.filter(product=>product.active);
 const neededItems:ShoppingItem[]=state.shopping.filter(item=>item.status==='needed');
 const selectedNeeded=neededItems.find(item=>item.id===neededId);

 function selectProduct(id:string){
  setProductId(id);
  const product=products.find(item=>item.id===id);
  if(product)setTitle(product.title);
 }

 function selectNeeded(id:string){
  setNeededId(id);
  const item=neededItems.find(candidate=>candidate.id===id);
  if(!item)return;
  setTitle(item.title);
  setQuantity(item.quantity);
  setActual(item.estimate===null?'':String(item.estimate));
  setPayer(item.payer??me);
  setBy(item.shopper??me);
  setScope(item.scope);
  setProductId(item.productId??'');
 }

 async function submit(event:FormEvent){
  event.preventDefault();
  if(busy)return;
  setError('');
  setBusy(true);
  try{
   if(neededId&&!selectedNeeded)throw new Error('この商品は購入済みか、リストから削除されています。購入履歴を確認してください。');
   if(selectedNeeded){
    await mutate('purchase',{by,at:fromLocal(at),items:[{id:selectedNeeded.id,actual:actual===''?null:Number(actual),payer,scope}]});
   }else{
    await mutate('retrospective_shopping',{
     title:title.trim(),quantity:quantity.trim(),actual:actual===''?null:Number(actual),by,payer,
     at:fromLocal(at),scope,productId:productId||null,note:''
    });
   }
   onClose();
  }catch(error){setError(message(error));}
  finally{setBusy(false);}
 }

 return <Sheet title="買ったものを記録" onClose={onClose}>
  <form className="form" onSubmit={submit}>
   {(neededItems.length>0||neededId)&&<Field label="未購入のリストから選ぶ"><select value={neededId} onChange={event=>selectNeeded(event.target.value)}><option value="">新しく記録</option>{neededItems.map(item=><option key={item.id} value={item.id}>{item.title} · {item.quantity}</option>)}</select></Field>}
   {selectedNeeded&&<small>買い物リストの商品として購入を記録します。</small>}
   {!selectedNeeded&&products.length>0&&<Field label="保存済みの商品から選ぶ"><select value={productId} onChange={event=>selectProduct(event.target.value)}><option value="">商品を選ばず入力</option>{products.map(product=><option key={product.id} value={product.id}>{product.title}{product.price!==null?` · ${yen(product.price)}`:''}</option>)}</select></Field>}
   {!selectedNeeded?<><Field label="何を買った？"><input autoFocus required maxLength={100} value={title} onChange={event=>setTitle(event.target.value)} placeholder="例：食器用洗剤"/></Field>
   </>:<div className="purchase-line"><h3>{selectedNeeded.title}<small>{selectedNeeded.quantity}</small></h3></div>}
   <div className={selectedNeeded?undefined:"field-row"}>{!selectedNeeded&&<Field label="数量"><input required maxLength={30} value={quantity} onChange={event=>setQuantity(event.target.value)} placeholder="1個"/></Field>}<Field label="実際の金額（任意）"><div className="input-affix"><span>¥</span><input type="number" min="0" max="10000000" inputMode="numeric" placeholder="未入力" value={actual} onChange={event=>setActual(event.target.value)}/></div></Field></div>
   <div className="field-row">
    <Field label="買った人"><select value={by} onChange={event=>setBy(event.target.value as MemberId)}>{state.members.map(member=><option key={member.id} value={member.id}>{member.name}</option>)}</select></Field>
    <Field label="支払った人"><select value={payer} onChange={event=>setPayer(event.target.value as MemberId)}>{state.members.map(member=><option key={member.id} value={member.id}>{member.name}</option>)}</select></Field>
   </div>
   <Field label="購入した日時"><input type="datetime-local" required max={localInput(new Date().toISOString())} value={at} onInput={event=>setAt(event.currentTarget.value)} onChange={event=>setAt(event.target.value)}/></Field>
   <Field label="支出の扱い"><select value={scope} onChange={event=>setScope(event.target.value as typeof scope)}><option value="shared">ふたりの共有の支出</option><option value="personal">個人の買い物</option><option value="excluded">集計対象外</option></select></Field>
   <small>商品を選ぶと購入をもとに次の確認日が更新されます。金額の空欄は未入力、0円とは別扱いです。</small>
   <ErrorBox error={error}/>
   <button className="success-button" disabled={busy}>{busy?'記録しています…':'購入を記録する'}<ArrowRight size={18}/></button>
  </form>
 </Sheet>;
}
