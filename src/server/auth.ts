import { createRemoteJWKSet, jwtVerify, type JWTVerifyOptions, type JWTVerifyGetKey } from 'jose';
import type { MemberId } from '../shared/types';
export interface AuthEnv { TEAM_DOMAIN?:string; POLICY_AUD?:string; ALLOW_EMAIL_A?:string; ALLOW_EMAIL_B?:string }
const jwks = new Map<string,ReturnType<typeof createRemoteJWKSet>>();
export class AuthError extends Error { constructor(public status:number,message:string){super(message);} }
export async function verifyAccess(token:string,env:AuthEnv,key?:JWTVerifyGetKey):Promise<MemberId> {
 const issuer=env.TEAM_DOMAIN?.replace(/\/$/,'');
 const allowed=[env.ALLOW_EMAIL_A,env.ALLOW_EMAIL_B].map(x=>x?.trim().toLowerCase());
 if(!issuer || !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer) || !env.POLICY_AUD || allowed.some(x=>!x) || allowed[0]===allowed[1]) throw new AuthError(503,'ふたり専用ログインを準備中です。');
 if(!token) throw new AuthError(401,'ログインが必要です。');
 if(!jwks.has(issuer)) jwks.set(issuer,createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`)));
 try {
   const options:JWTVerifyOptions={issuer,audience:env.POLICY_AUD,algorithms:['RS256'],requiredClaims:['exp','iat','email','sub']};
   const {payload}=await jwtVerify(token,key??jwks.get(issuer)!,options);
   const email=typeof payload.email==='string'?payload.email.trim().toLowerCase():'';
   const i=allowed.indexOf(email);
   if(i<0) throw new AuthError(403,'このアプリは登録されたふたり専用です。');
   return i===0?'a':'b';
 } catch(e) { if(e instanceof AuthError) throw e; throw new AuthError(401,'ログインの有効期限が切れました。再度ログインしてください。'); }
}
export function checkWriteRequest(request:Request):void {
 if(request.headers.get('Origin')!==new URL(request.url).origin) throw new AuthError(403,'別のサイトからの保存は受け付けていません。');
 if(!request.headers.get('Content-Type')?.startsWith('application/json')) throw new AuthError(415,'JSON形式で送信してください。');
}
