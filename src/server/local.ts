// This entry is referenced ONLY by wrangler.local.jsonc; production never imports it.
import {handle,json,type Env} from './app';
export default {fetch(request:Request,env:Env,ctx:ExecutionContext){
 const host=new URL(request.url).hostname;
 if(!['localhost','127.0.0.1','[::1]'].includes(host))return json({error:'ローカル専用です'},403);
 const me=request.headers.get('X-Dev-Member')==='b'?'b':'a';return handle(request,env,ctx,me,true);
}};
