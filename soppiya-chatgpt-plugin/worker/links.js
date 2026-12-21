import {directPermissions,directOverrides,runDirect} from './vendor/direct.ts'
import {graphTools} from './vendor/graph.ts'

const utf8=new TextEncoder()
const bytes=x=>utf8.encode(x)
const b64=x=>btoa(String.fromCharCode(...new Uint8Array(x)))
const decode=x=>Uint8Array.from(atob(x),c=>c.charCodeAt(0))
const day=86400000
const query='query ConnectedStore { whoami { store { _id } permissions app_permission } store { _id name } }'
export function check(condition,message='Unable to verify this store. Use a current Soppiya store token.',status=400){
 if(!condition)throw Object.assign(new Error(message),{publicMessage:message,status})
}
async function sealKey(env) {
 const material=env.STORE_SEAL_KEY
 check(/^[0-9a-f]{64}$/.test(material||''),'The connection service is not configured.',503)
 return crypto.subtle.importKey('raw',Uint8Array.from(material.match(/../g),hex=>parseInt(hex,16)),'AES-GCM',false,['encrypt','decrypt'])
}
function actorScope(subject,revision,expires){
 return bytes(JSON.stringify([subject,revision,expires,'store-v1']))
}
export async function subjectFor(actor) {
 return b64(await crypto.subtle.digest('SHA-256',bytes('soppiya-identity-v1|'+actor)))
}
export async function inspect(token,fetcher=fetch) {
 check(typeof token==='string'&&/^[\x21-\x7e]{20,16384}$/.test(token))
 const res=await fetcher('https://graph.soppiya.com/',{
  method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
  headers:{Authorization:token,'Content-Type':'application/json',Accept:'application/json'},
  body:JSON.stringify({query})
 })
 check(res.ok)
 const {data,errors}=await res.json()
 check(!errors?.length&&data?.store?._id&&data.store._id===data.whoami?.store?._id&&data.whoami.app_permission!=='denied')
 const verified=await runDirect(data.store._id,token,'get_store_context',{},fetcher)
 const permissions=new Set(data.whoami.permissions||[])
 const scopes=new Set(['store.read'])
 for(const tool of graphTools)if(permissions.has(directOverrides[tool.name]||directPermissions[tool.scope]))scopes.add(tool.scope)
 return {id:verified.id,name:verified.name,scopes:[...scopes]}
}
export async function save(env,subject,body,fetcher=fetch){
 const {id,name,scopes}=await inspect(body.token,fetcher)
 check(body.id===id&&Array.isArray(body.scopes)&&body.scopes.length<=scopes.length&&body.scopes.includes('store.read')&&body.scopes.every(s=>scopes.includes(s)),'Store or permissions changed. Review the connection again.',409)
 const revision=crypto.randomUUID()
 const expires=Date.now()+7*day
 const data={id,name,scopes:[...new Set(body.scopes)],token:body.token}
 const iv=crypto.getRandomValues(new Uint8Array(12))
 const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:actorScope(subject,revision,expires)},await sealKey(env),bytes(JSON.stringify(data)))
 await env.DB.prepare('INSERT INTO store_links(subject,revision,envelope,expires) VALUES(?,?,?,?) ON CONFLICT(subject) DO UPDATE SET revision=excluded.revision,envelope=excluded.envelope,expires=excluded.expires').bind(subject,revision,b64(iv)+'.'+b64(encrypted),expires).run()
 return {connected:true,name,scopes:data.scopes,expiresAt:expires}
}
export async function load(env,subject){
 const row=await env.DB.prepare('SELECT revision,envelope,expires FROM store_links WHERE subject=?').bind(subject).first()
 if(!row)return null
 if(row.expires<=Date.now()){
   await env.DB.prepare('DELETE FROM store_links WHERE subject=? AND revision=?').bind(subject,row.revision).run()
   return null
 }
 const [iv,cipher]=row.envelope.split('.').map(decode)
 const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv,additionalData:actorScope(subject,row.revision,row.expires)},await sealKey(env),cipher)
 return {...JSON.parse(new TextDecoder().decode(plain)),revision:row.revision,expiresAt:row.expires}
}
export async function disconnect(env,subject){
 await env.DB.prepare('DELETE FROM store_links WHERE subject=?').bind(subject).run()
 return {connected:false}
}
