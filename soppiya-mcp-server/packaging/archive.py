"""Assemble explicit, credential-free file lists. Run from soppiya-mcp-server."""
import hashlib
import json
import re
import sys
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
root=Path('releases')
desktop=root/'soppiya-store-connect'
web=Path('../soppiya-chatgpt-plugin')
windows=['Connect.cmd','Connect.ps1','Launch.ps1','Review-SEO.ps1','Soppiya.Common.ps1','Disconnect.ps1','START-HERE.txt']
build_errors=['Pasted '+'text.txt','BEGIN '+'PRIVATE KEY','BEGIN RSA '+'PRIVATE KEY','.codex/'+'attachments','abc.'+'soppiya.xyz',str(Path.home())]
def checked(data):
    if any(k.encode() in data for k in build_errors) or re.search(rb'eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{9,}\.[A-Za-z0-9_-]{10,}',data):
        raise ValueError("Unexpected machine path or credential")
def pack(file,items):
    with ZipFile(root/file,'w',compression=ZIP_DEFLATED,compresslevel=8) as archive:
        for name,data in items.items():
            assert not name.startswith('/') and '..' not in Path(name).parts and not name.endswith(('.env','.log','.key','.pem','.dpapi'))
            checked(data)
            archive.writestr(name,data)
    with ZipFile(root/file) as archive:
        assert archive.testzip() is None and set(archive.namelist())==set(items)
    print(file,len(items),'entries', (root/file).stat().st_size, 'bytes')
def files(directory,paths):
    return {p:(directory/p).read_bytes() for p in paths}
if '--windows-only' in sys.argv:
    pack('Soppiya-Windows-0.5.0.zip',files(root/'windows-stage',windows+['server.mjs','NOTICE.txt']))
    sys.exit(0)
for f in ['plugin.json','mcp.json']:
    assert json.loads((desktop/f).read_text())['$schema'].startswith('https://agent-plugins.org/schemas/1.0.0/')
meta=json.loads((desktop/'plugin.json').read_text())
ui=meta['extensions']['com.openai']['interface']
assert meta['name']==desktop.name and len(ui['shortDescription'])<=30
for k in ['logo','composerIcon']:assert (desktop/ui[k]).is_file()
pack('Soppiya-Windows.zip',files(desktop,windows+['server.mjs','NOTICE.txt']))
pack('Soppiya-Desktop-Plugin.zip',files(desktop,windows+['assets/icon.svg','plugin.json','mcp.json','server.mjs','NOTICE.txt']))
pack('Soppiya-Store-Connect.mcpb',files(root/'mcpb',['manifest.json','icon.png','NOTICE.txt','server/server.mjs']))
sources={}
def include(directory,group,paths):
    for path in paths:
        f=directory/path
        assert f.is_file() and not f.is_symlink()
        sources[group+'/'+path]=f.read_bytes()
include(Path('.'),'soppiya-mcp-server',['Dockerfile','.dockerignore','.env.example','README.md','package.json','package-lock.json','tsconfig.json','.gitignore','AGENTS.md'])
for d in ['src','admin','docs','packaging','tests','scripts']:
    include(Path('.'),'soppiya-mcp-server',[f.as_posix() for f in Path(d).rglob('*') if f.is_file() and f.suffix in ['.ts','.tsx','.js','.mjs','.json','.md','.toml','.svg','.html','.css','.ps1','.cmd','.txt','.py']])
include(web,'soppiya-chatgpt-plugin',['package.json','package-lock.json','README.md','scripts/build.mjs','scripts/validate-artifact.mjs','worker/connect.html','worker/index.js','worker/links.js','worker/vendor/direct.ts','worker/vendor/graph.ts','worker/vendor/sales.ts','tests/cloud.test.mjs','drizzle/0000_connections.sql'])
include(web,'soppiya-chatgpt-plugin',['.openai/hosting.example.json','.gitignore'])
include(Path('../Soppiya Graph'),'Soppiya Graph',['01-source-snapshots/2026-10-05/schema-introspection.json'])
include(Path('.'),'soppiya-mcp-server',['docs/screenshots/dashboard.png','docs/screenshots/mobile.png'])
for name in ['graph.ts','direct.ts','sales.ts']:
    assert (web/'worker/vendor'/name).read_bytes()==Path('src',name).read_bytes()
assert not (web/'worker/vendor'/'desktop.ts').exists()
sources['START-HERE.md']=Path('docs/plugin-installation.md').read_bytes()
pack('Soppiya-Developer-Kit.zip',sources)
artifacts=['Soppiya-Windows.zip','Soppiya-Desktop-Plugin.zip','Soppiya-Store-Connect.mcpb','Soppiya-Developer-Kit.zip']
(root/'SHA256SUMS.txt').write_text(''.join(hashlib.sha256((root/f).read_bytes()).hexdigest()+'  '+f+'\n' for f in artifacts),encoding='utf8')
