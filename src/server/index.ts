import {verifyAccess} from './auth';
import {handle,errorResponse,scheduled,type Env} from './app';
export default {
 async fetch(request:Request,env:Env,ctx:ExecutionContext){
   try{const me=await verifyAccess(request.headers.get('Cf-Access-Jwt-Assertion')??'',env);return handle(request,env,ctx,me);}
   catch(e){return errorResponse(e);}
 },
 scheduled(_event:ScheduledController,env:Env,ctx:ExecutionContext){ctx.waitUntil(scheduled(env));}
};
