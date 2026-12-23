import {build} from 'esbuild'
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs'
import {dirname,join} from 'node:path'
import sharp from 'sharp'
import assert from 'node:assert/strict'
import {Client} from '@modelcontextprotocol/client'
import {StdioClientTransport} from '@modelcontextprotocol/client/stdio'

const read=f=>readFileSync(f,'utf8')
const put=(file,data)=>{mkdirSync(dirname(file),{recursive:true});writeFileSync(file,data)}
const json=(file,obj)=>put(file,JSON.stringify(obj,null,2)+'\n')
const meta=JSON.parse(read('packaging/desktop.json'))
const windowsOnly=process.argv.includes('--windows-only')
const home=windowsOnly?'releases/windows-stage':'releases/'+meta.name
const mcpb='releases/mcpb'
const es=await build({
 entryPoints:['src/desktop.ts'],bundle:true,platform:'node',format:'esm',target:'node22',
 define:{'import.meta.main':'true'},banner:{js:"import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);"},
 write:false,metafile:true,minify:true,legalComments:'inline'
})
const server=es.outputFiles[0].contents
const modules=new Set()
for(const file of Object.keys(es.metafile.inputs)){
 const idx=file.lastIndexOf('node_modules/')
 if(idx===-1) continue
 const pkg=file.slice(idx+13).split('/')
 modules.add(file.slice(0,idx+13)+pkg.slice(0,pkg[0].startsWith('@')?2:1).join('/'))
}
const notices=[]
for(const dir of [...modules].sort()){
 const license=['LICENSE','LICENSE.md','LICENSE.txt','License','license'].find(f=>existsSync(join(dir,f)))
 const info=JSON.parse(read(join(dir,'package.json')))
 notices.push(info.name+' '+info.version+'\n'+(license?read(join(dir,license)):String(info.license||'')))
}
const icon=read('packaging/icon.svg')
const iconPNG=await sharp(Buffer.from(icon),{density:144}).resize(512,512).png().toBuffer()
if(!windowsOnly) put(home+'/assets/icon.svg',icon)
put(home+'/server.mjs',server)
put(home+'/NOTICE.txt',notices.join('\n\n'))
for(const name of ['Connect.cmd','Connect.ps1','Disconnect.ps1','Soppiya.Common.ps1','Launch.ps1','Review-SEO.ps1','START-HERE.txt']){
 const content=read('packaging/windows/'+name).replace(/\r?\n/g,'\r\n')
 put(home+'/'+name,content)
}
// Smoke-test the actual bundle without reading a saved connection or contacting Graph.
for(const mode of ['read','seo','copy']){
 const seo=mode!=='read',copy=mode==='copy'
 const client=new Client({name:'offline-desktop-build',version:'1'})
 const transport=new StdioClientTransport({
  command:process.execPath,args:[home+'/server.mjs',...(seo?['--product-seo']:[]),...(copy?['--product-copy']:[])],
  env:{SOPPIYA_STORE_ID:'fixture',SOPPIYA_STORE_TOKEN:'local-fixture-only'},
 })
 try {
  await client.connect(transport)
  const {tools}=await client.listTools()
  assert.equal(tools.length,copy?22:seo?20:17)
  const report=tools.find(t=>t.name==='get_product_sales_report')
  assert.equal(report?.annotations?.readOnlyHint,true)
  assert.equal(report?.annotations?.destructiveHint,false)
  assert.deepEqual(tools.filter(t=>!t.annotations?.readOnlyHint).map(t=>t.name).sort(),copy?['apply_product_copy','apply_product_seo']:seo?['apply_product_seo']:[])
 } finally {await client.close()}
}
if(windowsOnly) {
 console.log('Built Windows staging directory',home)
 process.exit(0)
}
json(home+'/plugin.json',meta)
const stdio={type:'stdio',command:'pwsh.exe',args:['-NoLogo','-NoProfile','-NonInteractive','-File','${PLUGIN_ROOT}/Launch.ps1'],cwd:'${PLUGIN_ROOT}'}
json(home+'/mcp.json',{$schema:'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',mcpServers:{'soppiya-store':stdio}})
put(mcpb+'/icon.png',iconPNG)
put(mcpb+'/server/server.mjs',server)
put(mcpb+'/NOTICE.txt',notices.join('\n\n'))
json(mcpb+'/manifest.json',{
 manifest_version:'0.4',name:meta.name,display_name:'Soppiya Store Connect',version:meta.version,
 description:'Read your selected store through Soppiya Graph. Products, inventory, theme information, order summaries and product sales rankings. No writes.',
 author:meta.author,icon:'icon.png',
 server:{type:'node',entry_point:'server/server.mjs',mcp_config:{command:'node',args:['${__dirname}/server/server.mjs'],env:{SOPPIYA_STORE_ID:'${user_config.store_id}',SOPPIYA_STORE_TOKEN:'${user_config.store_token}'}}},
 user_config:{
  store_id:{type:'string',title:'Store ID',description:'Exact store ID shown after verifying your store in the connection helper.',required:true},
  store_token:{type:'string',title:'Store token',description:'Store-scoped Soppiya Graph authorization value. Use a dedicated read-only token when available.',required:true,sensitive:true}
 },
 compatibility:{platforms:['darwin','win32','linux'],runtimes:{node:'>=22.18.0'}}
})
console.log('Built desktop plugin and MCPB payload. Server bytes',server.byteLength)
