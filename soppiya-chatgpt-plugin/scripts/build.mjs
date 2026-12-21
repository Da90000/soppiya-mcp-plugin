import {build} from 'esbuild'
import {copyFile,cp,mkdir} from 'node:fs/promises'
import {existsSync} from 'node:fs'
await mkdir('dist/.openai',{recursive:true})
const manifest = existsSync('.openai/hosting.json') ? '.openai/hosting.json' : '.openai/hosting.example.json'
if (manifest.endsWith('.example.json')) console.log('Using an example manifest for local validation only.')
await copyFile(manifest,'dist/.openai/hosting.json')
await cp('drizzle','dist/drizzle',{recursive:true})
await build({entryPoints:['worker/index.js'],outfile:'dist/server/index.js',bundle:true,platform:'browser',format:'esm',target:'es2022',loader:{'.html':'text'},minify:true,legalComments:'inline'})
