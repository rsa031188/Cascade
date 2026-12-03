import json, os, socket, subprocess, tempfile, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent

def free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]

def json_req(url, method='GET', body=None, cookie=None):
    headers={'content-type':'application/json'}
    if cookie: headers['cookie']=cookie
    req=urllib.request.Request(url, data=json.dumps(body).encode() if body is not None else None, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"HTTP {e.code} {url}: {e.read().decode(errors='replace')[:500]}")

port=free_port()
tmp=tempfile.mkdtemp(prefix='cascade-tree-bench-')
env=os.environ.copy();env.update({'PORT':str(port),'NODE_ENV':'development','SESSION_SECRET':'tree-benchmark-session-secret-please-change-123456','DATABASE_PATH':str(Path(tmp)/'bench.sqlite')})
proc=subprocess.Popen(['node','server.js'],cwd=ROOT,env=env,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE,text=True)
base=f'http://127.0.0.1:{port}'
try:
    for _ in range(100):
        try:
            urllib.request.urlopen(base+'/healthz',timeout=1).read();break
        except Exception: time.sleep(.1)
    else: raise RuntimeError('benchmark server did not start')
    with sync_playwright() as p:
        browser=p.chromium.launch(headless=True,executable_path='/usr/bin/chromium',args=['--no-sandbox'])
        context=browser.new_context(viewport={'width':1280,'height':800})
        page=context.new_page();page_errors=[];page.on('pageerror',lambda error:page_errors.append(str(error)));page.goto(base,wait_until='domcontentloaded')
        email=f'bench-{int(time.time())}@example.test'
        page.wait_for_selector('#authModal[style*="grid"] #authSubmit',timeout=15000)
        page.locator('#authRegisterTab').click()
        page.locator('#authName').fill('Benchmark')
        page.locator('#authEmail').fill(email)
        page.locator('#authPassword').fill('benchmark-pass-123')
        page.locator('#rememberSession').check()
        page.locator('#authSubmit').click()
        page.wait_for_function("document.getElementById('authModal').style.display === 'none'",timeout=15000)
        page.evaluate("window.dispatchEvent(new Event('cascade:password-open'))")
        page.wait_for_function("document.getElementById('changePasswordModal').style.display === 'grid'",timeout=10000)
        page.locator('#currentPassword').fill('benchmark-pass-123')
        page.locator('#newPassword').fill('benchmark-pass-456')
        page.locator('#confirmPassword').fill('benchmark-pass-456')
        page.locator('#submitPasswordChange').click()
        page.wait_for_function("document.getElementById('changePasswordModal').style.display === 'none'",timeout=15000)
        cookie='; '.join(f"{c['name']}={c['value']}" for c in page.context.cookies())
        if json_req(base+'/api/me',cookie=cookie).get('user',{}).get('email')!=email:
            raise RuntimeError('React authentication/password-change flow did not preserve the active session')
        ws=json_req(base+'/api/workspaces',cookie=cookie)["workspaces"][0]
        current=json_req(base+f"/api/workspaces/{ws['id']}/state",cookie=cookie)
        results=[]
        node_counts=tuple(int(value) for value in os.getenv('CASCADE_BENCH_COUNTS','325,1000,5000').split(','))
        for n in node_counts:
            print(f'Benchmarking {n} nodes...',flush=True)
            title_id=f'title-bench-{n}'
            nodes=[{'id':f'node-{n}-{i}','name':'','text':f'Benchmark node {i}','url':'','children':[],'open':True,'hidden':False,'color':'#ed8936','icon':''} for i in range(n)]
            for i in range(1,n):
                nodes[(i-1)//2]['children'].append(nodes[i])
            current=json_req(base+f"/api/workspaces/{ws['id']}/state",cookie=cookie)
            state={'projects':[{'id':'project-bench','name':'Benchmark','modifiedAt':'','dueDate':'','open':True,'hidden':False,'icon':'','color':'#2878d0','subprojects':[],'categories':[{'id':'cat-bench','name':'Category','modifiedAt':'','dueDate':'','open':True,'hidden':False,'subjects':[{'id':'subject-bench','name':'Subject','modifiedAt':'','dueDate':'','open':True,'hidden':False,'titles':[{'id':title_id,'name':'Benchmark tree','modifiedAt':'','dueDate':'','open':True,'hidden':False,'nodes':nodes[:1],'color':'#f5ca36','icon':''}]}]}]}], 'activeTitle':title_id,'showHidden':False,'expectedVersion':current['_meta']['version']}
            saved=json_req(base+f"/api/workspaces/{ws['id']}/state",'PUT',state,cookie)
            current=json_req(base+f"/api/workspaces/{ws['id']}/state",cookie=cookie)
            started=time.perf_counter()
            page.reload(wait_until='domcontentloaded')
            page.wait_for_function('(n)=>document.querySelectorAll("#cascade .node").length>=n',arg=n,timeout=90000)
            page.wait_for_function('document.querySelectorAll("#wires path").length>0',timeout=60000)
            elapsed=(time.perf_counter()-started)*1000
            dom=page.evaluate('''()=>({nodes:document.querySelectorAll('#cascade .node').length,wirePaths:document.querySelectorAll('#wires path').length,heap:performance.memory?.usedJSHeapSize||null,viewport:{w:innerWidth,h:innerHeight}})''')
            if not dom['wirePaths']:
                debug=page.evaluate('''()=>({titleNodes:findPath(state.activeTitle)?.title.nodes?.length,rootChildCount:findPath(state.activeTitle)?.title.nodes?.[0]?.children?.length,rootRenderedChildren:document.querySelector('#cascade > .node > .children')?.children.length,svg:document.querySelector('#wires')?.outerHTML.slice(0,200)})''')
                raise RuntimeError(f'connectors not rendered: {dom}; state={debug}; jsErrors={page_errors}')
            drag_ms=None;drag_error=None
            if n==325:
                try:
                    source_id=f'node-{n}-{n-1}'
                    target_id=f'node-{n}-{n-2}'
                    source=page.locator(f'#cascade .node[data-id="{source_id}"] > .card')
                    target=page.locator(f'#cascade .node[data-id="{target_id}"] > .card')
                    location_expr='''(el)=>{const node=el.closest('.node'),list=node?.parentElement;return {parent:list?.closest('.node')?.dataset.id||null,index:list?[...list.children].filter(child=>child.classList.contains('node')).indexOf(node):-1}}'''
                    before=source.evaluate(location_expr)
                    page.evaluate("""()=>{window.__dragTrace=[];for(const type of ['dragstart','dragover','drop','dragend'])document.addEventListener(type,e=>window.__dragTrace.push({type,target:e.target.closest('.node')?.dataset.id,defaultPrevented:e.defaultPrevented}),true)}""")
                    page.evaluate('''targetId=>{window.__dropData=null;document.querySelector(`[data-id="${targetId}"]`).addEventListener('drop',e=>window.__dropData={payload:e.dataTransfer.getData('text/plain'),y:e.clientY,prevented:e.defaultPrevented})}''',target_id)
                    t=time.perf_counter();source.drag_to(target,target_position={'x':12,'y':2},timeout=20000);drag_ms=(time.perf_counter()-t)*1000
                    page.wait_for_timeout(300)
                    after=source.evaluate(location_expr)
                    trace=page.evaluate('window.__dragTrace')
                    state_after=page.evaluate('''id=>{const path=findPath(state.activeTitle),loc=findNodeParent(path.title.nodes,id);return {parent:loc?.parent?.id||null,index:loc?.index}}''',source_id)
                    drop_data=page.evaluate('window.__dropData')
                    if before==after: raise RuntimeError(f'drop left the hierarchy unchanged; dom={after!r}; state={state_after!r}; data={drop_data!r}; events={trace}')
                except Exception as e: drag_error=str(e)[:300]
                if drag_error: raise RuntimeError(f'drag-and-drop did not change the tree: {drag_error}')
            ui_qa=None
            if n==node_counts[0]:
                initial_zoom=page.locator('#canvasZoomLabel').input_value()
                page.locator('#canvasZoomLabel').fill('130%');page.locator('#canvasZoomLabel').press('Enter')
                manual_zoom=page.locator('#canvasZoomLabel').input_value()
                page.locator('#canvasZoomIn').click()
                stepped_zoom=page.locator('#canvasZoomLabel').input_value()
                page.locator('#canvasFit').click();page.locator('#canvasZoomLabel').fill('85%');page.locator('#canvasZoomLabel').press('Enter')
                fit_manual_zoom=page.locator('#canvasZoomLabel').input_value()
                page.locator('#treeLayout').click();page.wait_for_timeout(350)
                horizontal=page.evaluate(r'''()=>{const root=document.querySelector('#cascade > .node');const cardEl=root?.querySelector(':scope > .card');const card=cardEl?.getBoundingClientRect();const kids=root?.querySelector(':scope > .children');const kidsRect=kids?.getBoundingClientRect();const childCards=[...(kids?.children||[])].map(el=>el.querySelector(':scope > .card')).filter(Boolean);const content=document.querySelector('#stageContent');const base=content.getBoundingClientRect();const scale=Number(content.style.transform.match(/scale\(([^)]+)\)/)?.[1]||1);const d=document.querySelector('#wires path')?.getAttribute('d')||'';const m=d.match(/^M\s+([-+\d.eE]+)\s+([-+\d.eE]+)\s+L\s+([-+\d.eE]+)\s+([-+\d.eE]+)\s+L\s+([-+\d.eE]+)\s+([-+\d.eE]+)\s+L\s+([-+\d.eE]+)\s+([-+\d.eE]+)/);let wireGeometry=null;if(card&&childCards.length&&m){const v=m.slice(1).map(Number);const centers=childCards.map(el=>{const r=el.getBoundingClientRect();return (r.top+r.height/2-base.top)/scale});const expectedMotherX=(card.right-base.left)/scale,expectedMotherY=(card.top+card.height/2-base.top)/scale;wireGeometry={motherAttachDelta:Math.hypot(v[0]-expectedMotherX,v[1]-expectedMotherY),trunkTopDelta:Math.abs(v[5]-Math.min(...centers)),trunkBottomDelta:Math.abs(v[7]-Math.max(...centers))}}return {layout:document.querySelector('#cascade').dataset.layout,centerDelta:card&&kidsRect?Math.abs((card.top+card.height/2)-(kidsRect.top+kidsRect.height/2)):null,wireGeometry,institutionalMenuLink:!!document.querySelector('.topbar-actions a[href="/organization"]')}}''')
                if initial_zoom!='100%' or manual_zoom!='130%' or stepped_zoom!='140%' or fit_manual_zoom!='85%' or horizontal['layout']!='horizontal' or horizontal['centerDelta'] is None or horizontal['centerDelta']>2 or horizontal['institutionalMenuLink'] or not horizontal['wireGeometry'] or max(horizontal['wireGeometry'].values())>1.5:
                    raise RuntimeError(f'UI zoom/layout check failed: initial={initial_zoom}, manual={manual_zoom}, stepped={stepped_zoom}, fit_manual={fit_manual_zoom}, horizontal={horizontal}')
                page.reload(wait_until='domcontentloaded');page.wait_for_function('(n)=>document.querySelectorAll("#cascade .node").length>=n',arg=n,timeout=90000)
                reset_zoom=page.locator('#canvasZoomLabel').input_value()
                if reset_zoom!='100%': raise RuntimeError(f'zoom should reset to 100% after reload; got {reset_zoom}')
                ui_qa={'react_registration':'passed','react_password_change':'passed','initial_zoom':initial_zoom,'manual_zoom':manual_zoom,'plus_step':stepped_zoom,'manual_after_fit':fit_manual_zoom,'reload_zoom':reset_zoom,'horizontal':horizontal}
            results.append({'nodes':n,'render_wait_ms':round(elapsed,1),**dom,'drag_ms':round(drag_ms,1) if drag_ms is not None else None,'drag_error':drag_error,'ui_qa':ui_qa})
            print(f'Completed {n} nodes: {results[-1]}',flush=True)
        responsive=[]
        for width,height in ((768,1024),(820,900),(821,900)):
            page.set_viewport_size({'width':width,'height':height});page.wait_for_timeout(150)
            responsive.append(page.evaluate('''()=>{const c=document.querySelector('#canvas').getBoundingClientRect(),t=document.querySelector('.canvas-tools').getBoundingClientRect();return {viewport:[innerWidth,innerHeight],documentWidth:document.documentElement.scrollWidth,canvasInViewport:c.width>0&&c.height>0,toolsInsideViewport:t.left>=0&&t.right<=innerWidth+1,layoutControlVisible:!!document.querySelector('#treeLayout')&&!document.querySelector('#treeLayout').hidden}}'''))
        browser.close()
    print(json.dumps({'render_benchmark':results,'responsive':responsive,'data':'synthetic, temporary SQLite; no user data'},indent=2))
finally:
    proc.terminate()
    try: proc.wait(timeout=5)
    except subprocess.TimeoutExpired: proc.kill()
    import shutil;shutil.rmtree(tmp,ignore_errors=True)
