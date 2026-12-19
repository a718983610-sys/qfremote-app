"""Real Chromium offline switch; local TLS fixture supplies only read-only pixels."""
import argparse,json,mimetypes,ssl,struct,subprocess,tempfile,threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright,expect

p=argparse.ArgumentParser()
for n in ('web','chromium','out'):p.add_argument(n,type=Path)
a=p.parse_args()
web=a.web.resolve()
state={'expired':False,'views':[],'directory_reads':0}
done=threading.Event()

class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def send_data(self,status,body,content_type):
        self.send_response(status);self.send_header('Cache-Control','no-store')
        self.send_header('Content-Length',str(len(body)));self.send_header('Content-Type',content_type)
        self.end_headers();self.wfile.write(body)
    def send_json(self,status,data):
        self.send_data(status,json.dumps(data).encode(),'application/json')
    def do_GET(self):
        u=urlsplit(self.path)
        if u.path=='/license/api/me':
            return self.send_json(200,{'ok':True,'username':'fixture','hasKey':True,
                'webEnabled':True,'decision':{'allow':True,'code':'OK'}})
        if u.path=='/home/api/stats':
            return self.send_json(200,{'ok':True,'displayName':'fixture','devices':[]})
        f=(web/(u.path.lstrip('/') or 'index.html')).resolve()
        if not f.is_relative_to(web) or not f.is_file():return self.send_json(404,{})
        return self.send_data(200,f.read_bytes(),mimetypes.guess_type(f.name)[0] or 'application/octet-stream')
    def do_POST(self):
        body=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        if self.path=='/license/api/qfcore/directory':
            state['directory_reads']+=1
            if state['expired']:return self.send_json(401,{'ok':False,'code':'UNAUTHENTICATED'})
            return self.send_json(200,{'ok':True,'schema':'qfr.product-session.v1','devices':[
                {'id':'FIXTURE-A','name':'甲设备（隔离夹具）','platform':'Windows','online':True,'busy':False},
                {'id':'FIXTURE-B','name':'乙设备（隔离夹具）','platform':'Windows','online':True,'busy':False}],
                'nextAfter':None})
        if self.path!='/license/api/qfcore/view':return self.send_json(404,{})
        state['views'].append(body['deviceId'])
        self.send_response(200); self.send_header('Cache-Control','no-store')
        self.send_header('Cross-Origin-Resource-Policy','same-origin')
        self.send_header('X-QFR-View-Continuity','1'*64)
        self.send_header('Content-Type','application/vnd.qfr.view-rgba.v1')
        self.end_headers()
        w,h=96,54
        self.wfile.write(b'QFV1'+struct.pack('>QII',1,w,h)+bytes([17,126,188,255])*(w*h))
        self.wfile.flush()
        done.wait(12)
        # Intentionally hold the stream open until the browser has gone offline.

with tempfile.TemporaryDirectory() as tmp:
    cert=Path(tmp)/'cert.pem'; key=Path(tmp)/'key.pem'
    subprocess.run(['openssl','req','-x509','-newkey','rsa:2048','-nodes','-subj','/CN=localhost',
        '-addext','subjectAltName=IP:127.0.0.1','-days','1','-keyout',str(key),'-out',str(cert)],
        check=True,capture_output=True)
    server=ThreadingHTTPServer(('127.0.0.1',0),Handler)
    tls=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER);tls.load_cert_chain(cert,key)
    server.socket=tls.wrap_socket(server.socket,server_side=True)
    threading.Thread(target=server.serve_forever,daemon=True).start()
    origin='https://127.0.0.1:'+str(server.server_address[1])
    try:
        with sync_playwright() as pw:
            b=pw.chromium.launch(executable_path=str(a.chromium),args=['--no-sandbox'],
                ignore_default_args=['--disable-dev-shm-usage'])
            context=b.new_context(ignore_https_errors=True,viewport={'width':900,'height':820})
            context.route('**/*',lambda r:r.continue_() if r.request.url.startswith(origin+'/') else r.abort())
            page=context.new_page()
            page.goto(origin+'/#devices')
            pane=page.locator('#qfProductDirectory');canvas=pane.locator('canvas')
            view=pane.get_by_role('button',name='查看实时画面（只读）: 甲设备（隔离夹具） · FIXTURE-A')
            expect(view).to_be_visible();view.click()
            expect(canvas).to_be_visible()
            assert canvas.evaluate("el=>el.width===96&&el.height===54&&el.getContext('2d').getImageData(0,0,1,1).data[1]===126")
            pane.screenshot(path=a.out/'重连前-夹具首帧.png')
            context.set_offline(True)
            expect(pane.get_by_text('网络或页面状态已变化',exact=False)).to_be_visible()
            expect(canvas).to_be_hidden()
            assert canvas.evaluate('el=>el.width===1&&el.height===1')
            expect(pane.locator('[data-qf-product-row]')).to_have_count(0)
            pane.screenshot(path=a.out/'断网-画面已清.png')
            context.set_offline(False)
            page.wait_for_function('navigator.onLine')
            # This product requires an explicit refresh after a network loss.
            expect(pane.locator('[data-qf-product-row]')).to_have_count(0)
            pane.locator('#qfProductRefresh').click();expect(view).to_be_visible()
            view.click();expect(canvas).to_be_visible()
            assert state['views']==['FIXTURE-A','FIXTURE-A']
            pane.get_by_role('button',name='停止查看').click()
            state['expired']=True
            pane.locator('#qfProductRefresh').click()
            expect(pane.get_by_text('登录状态已失效',exact=False)).to_be_visible()
            expect(canvas).to_be_hidden()
            expect(pane.locator('[data-qf-product-row]')).to_have_count(0)
            pane.screenshot(path=a.out/'登录过期-不能重连.png')
            assert state['views']==['FIXTURE-A','FIXTURE-A'] and state['directory_reads']==3
            b.close()
    finally:
        done.set();server.shutdown();server.server_close()
print(json.dumps({'browser_network_offline_switch':True,'local_TLS_readonly_fixture':True,
    'views':['A','A'],'offline_clears_frame':True,'sign_in_expiry_prevents_new_view':True,
    'reconnect_mode':'manual refresh and select same device','real_remote_host':False},indent=2))
