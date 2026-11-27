import type {Bootstrap} from '../shared/types';
export class ApiError extends Error{constructor(message:string,public status:number){super(message);}}
export async function api(path:string,body?:unknown):Promise<any>{
 const headers:Record<string,string>={};
 if(import.meta.env.DEV)headers['X-Dev-Member']=sessionStorage.getItem('futari-dev-member')??'a';
 if(body!==undefined)headers['Content-Type']='application/json';
 let response:Response;
 try{response=await fetch('/api/v1'+path,{method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body),cache:'no-store',credentials:'same-origin'});}
 catch{throw new ApiError('通信できませんでした。保存はまだ完了していません。接続してから再試行してください。',0);}
 if(!response.headers.get('Content-Type')?.includes('application/json'))throw new ApiError('ログインの有効期限が切れました。再ログインしてください。',401);
 const result=await response.json() as {error?:string;data?:Bootstrap};
 if(!response.ok)throw new ApiError(result.error??'保存できませんでした。もう一度お試しください。',response.status);
 return result;
}
export const yen=(n:number|null)=>n===null?'金額未入力':new Intl.NumberFormat('ja-JP',{style:'currency',currency:'JPY'}).format(n);
export function localInput(iso:string){const date=new Date(new Date(iso).getTime()+9*60*60*1000);return date.toISOString().slice(0,16);}
export const fromLocal=(s:string)=>new Date(s+':00+09:00').toISOString();
