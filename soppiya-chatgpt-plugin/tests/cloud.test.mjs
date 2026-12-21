import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import worker from '../dist/server/index.js'
const origin='https://fixture.invalid'
const token='synthetic-store-credential-only'
const merchant={_id:'s1',name:'Test Shop'}
function setup(t){
 const db=new DatabaseSync(':memory:')
 db.exec(readFileSync('drizzle/0000_connections.sql','utf8'))
 t.after(()=>db.close())
 const env={STORE_SEAL_KEY:'d'.repeat(64),DB:{prepare(sql){
  const statement=db.prepare(sql)
  return {bind(...args){return {first:()=>statement.get(...args),run:()=>statement.run(...args)}}}
 }}}
 const state={permissions:['read_product','read_inventory','read_theme'],calls:0,store:merchant}
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  assert.equal(url,'https://graph.soppiya.com/')
  assert.equal(options.redirect,'error')
  assert.equal(options.headers.Authorization,token)
  state.calls++
  const {query}=JSON.parse(options.body)
  assert.match(query,/^query /)
  const store=state.store
  const data=query.includes('whoami')?{store,whoami:{store,type:'USER',permissions:state.permissions,app_permission:'all'}}:
    {products:{edges:[],pageInfo:{hasNextPage:false,endCursor:null}}}
  if(query.includes('Products'))await state.paused?.()
  return Response.json({data})
 })
 const send=(path,body,user='one',originHeader=origin)=>worker.fetch(new Request(origin+path,{
  method:body?'POST':'GET',headers:{...(user?{'oai-authenticated-user-id':user}:{}),origin:originHeader,'Content-Type':'application/json','X-Store-Action':'confirm'},
  ...(body?{body:JSON.stringify(body)}:{})
 }),env)
 const rpc=async(method,params={},user='one')=>(await (await send('/mcp',{jsonrpc:'2.0',id:1,method,params},user)).json()).result
 const tool=async(name,user,extra={})=>(await rpc('tools/call',{name,arguments:extra},user)).structuredContent
 const connect=(scopes=['store.read','products.read'])=>send('/api/connect',{token,id:'s1',scopes})
 return {db,env,state,send,rpc,tool,connect}
}
test('private settings require identity, confirmation and a same-origin request',async t=>{
 const {send,connect,state}=setup(t)
 assert.equal((await send('/api/status',null,'')).status,401)
 assert.equal((await send('/api/verify',{token},'one','https://other.invalid')).status,403)
 assert.equal(state.calls,0)
 const html=await send('/')
 const nonce=html.headers.get('Content-Security-Policy').match(/nonce-([a-z0-9]+)/)[1]
 assert((await html.text()).includes('<script nonce="'+nonce+'">'))
 const checked=await (await send('/api/verify',{token})).json()
 assert.equal(checked.name,merchant.name)
 assert(checked.scopes.includes('themes.read'))
 assert(!JSON.stringify(checked).includes(token))
 assert.equal((await connect(['store.read','orders.read'])).status,409)
 assert.equal((await send('/api/connect',{id:'bad',scopes:['store.read'],token})).status,409)
})
test('discovery returns public schema only, handles old and new MCP versions and blocks unknown tools',async t=>{
 const {rpc,tool,state}=setup(t)
 assert((await rpc('server/discover',{},'')).supportedVersions.includes('2026-07-28'))
 assert.equal((await rpc('initialize',{protocolVersion:'2025-06-18'})).protocolVersion,'2025-06-18')
 const {tools}=await rpc('tools/list',{},'')
 assert.equal(tools.length,16)
 for(const item of tools)assert(item.inputSchema.type==='object'&&item.annotations.readOnlyHint)
 assert.equal((await tool('list_products','')).error.code,'NOT_SIGNED_IN')
 assert.equal((await tool('unknown')).error.code,'UNSUPPORTED_TOOL')
 assert.equal(state.calls,0)
})
test('encrypted links isolate visitors, enforce consent, permissions, store binding and disconnect',async t=>{
 const {connect,db,tool,state,send}=setup(t)
 assert.equal((await connect()).status,200)
 const row=db.prepare('select * from store_links').get()
 assert(!JSON.stringify(row).includes(token))
 assert(!JSON.stringify(row).includes(merchant.name))
 assert.equal((await tool('list_products','two')).error.code,'CONNECT_STORE')
 assert.equal((await tool('list_themes')).error.code,'SCOPE_DENIED')
 assert.equal((await tool('get_store_context')).result.name,merchant.name)
 assert.equal((await tool('list_products')).result.items.length,0)
 assert.equal((await tool('list_products','one',{token})).error.code,'INVALID_INPUT')
 state.permissions=[]
 assert.equal((await tool('list_products')).error.code,'FORBIDDEN')
 state.store={_id:'wrong',name:'Other'}
 assert.equal((await tool('get_store_context')).error.code,'FORBIDDEN')
 await send('/api/disconnect',{})
 assert.equal((await tool('get_store_context')).error.code,'CONNECT_STORE')
})
test('in-flight revocation and expiry reject results',async t=>{
 const {connect,state,db,send,tool}=setup(t)
 await connect()
 state.paused=()=>send('/api/disconnect',{})
 assert.equal((await tool('list_products')).error.code,'DISCONNECTED')
 await connect()
 db.exec('UPDATE store_links SET expires=0')
 assert.equal((await tool('get_store_context')).error.code,'CONNECT_STORE')
 assert.equal(db.prepare('SELECT count(*) n FROM store_links').get().n,0)
})
