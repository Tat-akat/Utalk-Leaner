// Utalk Studio（Node 便携版）：一个进程管多个环境（账号），内嵌页面做登录/选任务/看状态/看历史。
// 用法: node studio.mjs [--port 8790]
// 与 Rust 版 utalk-studio 行为一致，只是不依赖编译，任何装了 Node 的机器都能跑。
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, appendFileSync, rmSync, statSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a.startsWith('--')) args[a.slice(2)] = process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[++i] : true;
}
const PORT = Number(args.port || 8790);
const ENVS = join(HERE, 'envs');
mkdirSync(ENVS, { recursive: true });

const slug = (s) => {
  if (/[^\x00-\x7f]/.test(s)) {
    let h = 0x811c9dc5;
    for (const b of Buffer.from(s, 'utf8')) { h ^= b; h = Math.imul(h, 0x01000193) >>> 0; }
    return 'env_' + h.toString(16).padStart(8, '0');
  }
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'env';
};
const now = () => Math.floor(Date.now() / 1000);
const jread = (p, d) => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return d; } };

const runs = new Map(); // env -> {proc, lines:[], since, started}

function envDir(id) { return join(ENVS, slug(id)); }
function envList() {
  return readdirSync(ENVS, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => {
    const dir = join(ENVS, d.name);
    const cfg = jread(join(dir, 'config.json'), {});
    const ck = jread(join(dir, 'cookies.json'), {});
    const exp = Number(ck['.unipus.cn']?.SSOExpireTime || 0);
    return {
      id: d.name, name: cfg.name || d.name,
      logged: !!ck.jwtToke, expire: exp, expired: exp > 0 && exp < now() + 3600,
      history: history(dir).length,
    };
  }).sort((a, b) => a.id.localeCompare(b.id));
}
function history(dir) {
  if (!existsSync(join(dir, 'history.jsonl'))) return [];
  return readFileSync(join(dir, 'history.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}
function importReport(dir) {
  const p = join(dir, 'run_report.json');
  if (!existsSync(p)) return;
  const r = jread(p, null); if (!r) return;
  const rows = (r.report || []).map((x) => ({ t: now(), gid: x.gid, status: x.status || (x.passed ? 'passed' : 'failed'), score: x.score_avg ?? x.score ?? null }));
  if (rows.length) appendFileSync(join(dir, 'history.jsonl'), rows.map((x) => JSON.stringify(x)).join('\n') + '\n');
  try { rmSync(p); } catch {}
}

function startRun(env, argv) {
  const dir = envDir(env);
  const st = runs.get(env) || { lines: [] };
  if (st.proc) return { ok: false, error: '该环境已在运行' };
  const ckf = join(dir, 'cookies.json');
  if (!existsSync(ckf)) return { ok: false, error: '这个环境还没有登录（找不到 cookies.json）。步骤：① 点「打开内置浏览器」在里面登录 Utalk；② 回主界面点「已登录，抓取登录态」，顶栏变绿「已登录 · uid …」；③ 再点「跑选中」。每个账号环境要各登录一次。' };
  st.lines = []; st.started = now();
  const p = spawn(process.execPath, [join(HERE, 'autorun.mjs'), ...argv], {
    env: { ...process.env, UTALK_HOME: dir }, cwd: HERE, windowsHide: true,
  });
  const push = (b) => { for (const l of String(b).split('\n')) if (l.trim()) { st.lines.push(l); if (st.lines.length > 800) st.lines.shift(); } };
  p.stdout.on('data', push); p.stderr.on('data', push);
  p.on('exit', (code) => { importReport(dir); st.lines.push(`[exit ${code}]`); st.proc = null; st.code = code; });
  st.proc = p; runs.set(env, st);
  return { ok: true };
}

function normalizeCatalog(d) {
  if (Array.isArray(d)) return d;
  const toc = d?.rt?.toc || d?.toc;
  if (!Array.isArray(toc)) return [];
  return toc.map((u) => ({
    id: u.id, name: u.name,
    nodes: (u.children || []).map((n) => ({
      name: n.name, id: n.id || n.url,
      groups: (n.children || []).map((g) => ({ id: g.id || g.url, name: g.name, tab: g.tab_type, base: g.base })),
    })),
  }));
}
function groups(env) {
  const dir = envDir(env);
  const units = normalizeCatalog(jread(join(dir, 'catalog.json'), null) || jread(join(HERE, 'catalog.json'), []));
  const done = new Map(history(dir).map((r) => [r.gid, r.score]));
  return (units || []).map((u) => ({
    id: u.id, caption: u.name || u.caption,
    nodes: (u.nodes || []).map((n) => ({
      name: n.name, url: n.id || n.url,
      groups: (n.groups || []).map((g) => ({ gid: g.id || g.url, name: g.name, tab: g.tab, done: done.has(g.id || g.url), score: done.get(g.id || g.url) ?? null })),
    })),
  }));
}

const PAGE = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>Utalk Studio</title>
<meta name="viewport" content="width=device-width,initial-scale=1"><style>
*{box-sizing:border-box}body{margin:0;font:13px/1.5 "Segoe UI","Microsoft YaHei",sans-serif;background:#0f1216;color:#d8dee6}
header{display:flex;gap:8px;align-items:center;padding:10px 14px;border-bottom:1px solid #222a33;background:#131920;flex-wrap:wrap}
h1{font-size:14px;margin:0 6px 0 0;letter-spacing:.5px}
select,input,button{font:inherit;color:#d8dee6;background:#1a222c;border:1px solid #2c3742;border-radius:6px;padding:5px 8px;outline:none}
button{cursor:pointer}button:hover{background:#22303d}.primary{background:#1f6feb;border-color:#1f6feb;color:#fff}
.dot{width:8px;height:8px;border-radius:50%;background:#3d4753;display:inline-block;margin-right:6px}
.dot.on{background:#3fb950;box-shadow:0 0 6px #3fb950}.dot.run{background:#d29922;box-shadow:0 0 6px #d29922}
main{display:grid;grid-template-columns:minmax(300px,380px) 1fr;gap:1px;background:#222a33;height:calc(100vh - 90px)}
section{background:#0f1216;overflow:auto}
.bar{display:flex;gap:6px;padding:8px 10px;border-bottom:1px solid #1c242e;align-items:center}
.unit{padding:6px 10px;color:#8b98a8;font-weight:600;border-bottom:1px solid #161d25;position:sticky;top:0;background:#121820;z-index:2}
.node{padding:4px 10px 4px 14px;color:#9fb0c3;font-size:12px}
.g{display:flex;justify-content:space-between;gap:8px;padding:4px 10px 4px 22px;cursor:pointer;border-left:2px solid transparent}
.g:hover{background:#161f28}.g.sel{background:#17222e;border-left-color:#1f6feb}
.g .nm{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.g .sc{color:#8b98a8;min-width:42px;text-align:right;font-variant-numeric:tabular-nums}
.g.done .nm::before{content:"✓ ";color:#3fb950}.g.done .sc{color:#3fb950}
#log{font:12px/1.45 Consolas,monospace;white-space:pre-wrap;padding:8px 10px;color:#9fb0c3;margin:0;height:100%;overflow:auto}
.panel{padding:10px 12px;border-bottom:1px solid #1c242e;display:flex;gap:18px;flex-wrap:wrap}
.kv b{display:block;color:#6f7d8c;font-weight:500;font-size:11px;letter-spacing:.4px}.kv span{font-size:15px;font-variant-numeric:tabular-nums}
table{width:100%;border-collapse:collapse;font-size:12px}
th,td{padding:4px 10px;border-bottom:1px solid #1a222b;text-align:left}th{color:#6f7d8c;font-weight:500;position:sticky;top:0;background:#121820}
td.n{text-align:right;font-variant-numeric:tabular-nums}.empty{padding:16px;color:#5c6a78}
#aibar{display:flex;gap:8px;align-items:center;padding:7px 14px;border-bottom:1px solid #1c242e;background:#121820;flex-wrap:wrap}
#aibar input{font-size:12px;padding:4px 8px}
.tag{font-size:11px;letter-spacing:.12em;color:#7d8b9a;border:1px solid #2c3742;border-radius:4px;padding:2px 6px}
</style></head><body>
<header><h1>UTALK STUDIO</h1><span class="dot" id="dot"></span><span id="state">空闲</span>
<select id="env"></select><button onclick="newEnv()">＋ 新环境</button><button id="loginBtn" onclick="doLogin()">登录 / 重登</button>
<span id="loginInfo" style="color:#6f7d8c"></span><span style="flex:1"></span>
<button class="primary" onclick="run({groups:sel})">跑选中</button><button onclick="run({unit:curUnit})">跑当前章</button>
<button onclick="run({all:true})">全部未完成</button><button onclick="stop()">停止</button></header>
<div id="aibar"><span class="tag">AI</span>
<input id="aiBase" placeholder="接口地址 例如 https://api.openai.com/v1" style="flex:1;min-width:220px">
<input id="aiModel" placeholder="模型 例如 gpt-4o-mini" style="width:170px">
<input id="aiKey" type="password" placeholder="API Key（只存本机 ai.json）" style="width:230px">
<button onclick="saveAI()">保存</button><span id="aiState" style="color:#6f7d8c">—</span></div>
<main><section><div class="bar"><input id="filter" placeholder="筛选任务…" oninput="render()" style="flex:1">
<label style="color:#8b98a8"><input type="checkbox" id="force"> 强制重跑</label></div><div id="list"></div></section>
<section style="display:grid;grid-template-rows:auto 1fr 200px;height:100%">
<div class="panel"><div class="kv"><b>当前组</b><span id="curGid">—</span></div><div class="kv"><b>当前题目</b><span id="curQ">—</span></div>
<div class="kv"><b>状态</b><span id="curSt">空闲</span></div><div class="kv"><b>最近得分</b><span id="curSc">—</span></div>
<div class="kv"><b>进度</b><span id="prog">—</span></div></div>
<pre id="log"></pre>
<div style="overflow:auto;border-top:1px solid #1c242e"><table><thead><tr><th>时间</th><th>组</th><th>状态</th><th class="n">得分</th></tr></thead><tbody id="hist"></tbody></table></div>
</section></main><script>
let sel='',curUnit='',since=0,units=[];
const $=id=>document.getElementById(id);
const api=(p,o)=>fetch(p,o).then(r=>r.json());
async function boot(){
  const d=await api('/api/envs');
  if(!d.envs.length){await api('/api/envs/create',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'账号1'})});return boot()}
  const saved=localStorage.getItem('env')||d.envs[0].id;
  $('env').innerHTML=d.envs.map(e=>\`<option value="\${e.id}" \${e.id===saved?'selected':''}>\${e.name}\${e.expired?' (过期)':''}</option>\`).join('');
  $('env').onchange=()=>{localStorage.setItem('env',$('env').value);refresh(true);aiLoad()};
  refresh(true);aiLoad();setInterval(refresh,1600);
}
async function aiLoad(){
  if(!curEnv())return;
  try{
    const a=await api('/api/ai?env='+curEnv());
    $('aiBase').value=a.base||'';$('aiModel').value=a.model||'';$('aiKey').value='';
    $('aiKey').placeholder=a.hasKey?('已保存 '+a.keyMask+'（留空不改）'):'API Key（只存本机 ai.json）';
    const on=!!(a.hasKey&&a.base&&a.model);
    $('aiState').textContent=on?('已配置 · '+a.model):'未配置 · 陈述/互动题回退课程原文';
    $('aiState').style.color=on?'#3fb950':'#d29922';
  }catch(e){}
}
async function saveAI(){
  const body={env:curEnv(),base:$('aiBase').value.trim(),model:$('aiModel').value.trim(),key:$('aiKey').value.trim()};
  const r=await api('/api/ai',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  if(r.ok){$('aiKey').value='';aiLoad()}else alert(r.error||'保存失败');
}
const curEnv=()=>$('env').value;
async function refresh(reset){
  if(!curEnv())return;
  const st=await api('/api/login/status?env='+curEnv());
  $('loginInfo').textContent=st.logged?('已登录 · 到期 '+new Date(st.expire*1000).toLocaleDateString()):(st.busy?'等待登录…':'未登录');
  if(reset){const g=await api('/api/groups?env='+curEnv());units=g.units||[];render();
    const h=await api('/api/history?env='+curEnv());renderHist(h.rows||[]);since=0;$('log').textContent=''}
  const l=await api('/api/log?env='+curEnv()+'&since='+since);
  if(l.lines&&l.lines.length){$('log').textContent+=l.lines.join('\\n')+'\\n';since=l.total;$('log').scrollTop=$('log').scrollHeight;parseLines(l.lines)}
  $('dot').className='dot'+(l.active?' run':(st.logged?' on':''));
  $('state').textContent=l.active?'运行中':'空闲';
  $('curSt').textContent=l.active?'音频生成 / 评测中':'空闲';
}
function parseLines(ls){
  for(const s of ls){
    const m=s.match(/(u\\d+g\\d+)/);if(m){$('curGid').textContent=m[1]}
    const q=s.match(/\\[(\\d+)\\/(\\d+)\\]/);if(q){$('curQ').textContent=q[1]+' / '+q[2];$('prog').textContent=Math.round(q[1]/q[2]*100)+'%'}
    const sc=s.match(/(?:score_avg|均分)\\s*[=:]\\s*([\\d.]+)/i);if(sc){$('curSc').textContent=sc[1];$('curSc').style.color=Number(sc[1])>=85?'#3fb950':'#d29922'}
    if(/^\\[exit \\d+\\]$/.test(s))setTimeout(()=>refresh(true),500);
  }
}
function render(){
  const f=$('filter').value.toLowerCase();let html='';
  for(const u of units){let body='';
    for(const n of u.nodes){
      const gs=(n.groups||[]).filter(g=>!f||(g.gid+' '+(g.name||'')).toLowerCase().includes(f));if(!gs.length)continue;
      body+=\`<div class="node">\${(n.name||'').trim()}</div>\`;
      for(const g of gs)body+=\`<div class="g \${g.done?'done':''} \${g.gid===sel?'sel':''}" onclick="pick('\${g.gid}','\${u.id}')"><span class="nm">\${g.name||''} · \${g.gid}</span><span class="sc">\${g.score!=null?g.score:(g.done?'✓':'')}</span></div>\`;
    }
    if(body)html+=\`<div class="unit">\${u.caption||u.id}</div>\${body}\`;
  }
  $('list').innerHTML=html||'<div class="empty">还没有目录：先点「全部未完成」跑一次，脚本会自动拉取课时表</div>';
}
function pick(g,u){sel=g;curUnit=u;render()}
function renderHist(rows){$('hist').innerHTML=rows.length?rows.map(r=>\`<tr><td>\${new Date((r.t||0)*1000).toLocaleString()}</td><td>\${r.gid||''}</td><td>\${r.status||''}</td><td class="n">\${r.score??''}</td></tr>\`).join(''):'<tr><td colspan="4" class="empty">暂无记录</td></tr>'}
async function doLogin(){const d=await api('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({env:curEnv()})});$('loginInfo').textContent=d.msg||''}
async function run(o){if(o.groups!==undefined&&!o.groups)return alert('先选一个任务');$('log').textContent='';since=0;
  const d=await api('/api/run',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({env:curEnv(),force:$('force').checked,...o})});
  if(!d.ok)alert(d.error||'启动失败')}
async function stop(){await api('/api/stop',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({env:curEnv()})})}
async function newEnv(){const n=prompt('环境名称（例如 账号A）');if(!n)return;
  const d=await api('/api/envs/create',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:n})});
  if(d.ok){localStorage.setItem('env',d.id);location.reload()}}
boot();
</script></body></html>`;

function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Private-Network': 'true' });
  res.end(body);
}

const server = createServer(async (req, res) => {
try {
  const u = new URL(req.url, 'http://127.0.0.1');
  const p = u.pathname;
  const readBody = () => new Promise((r) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { try { r(JSON.parse(b || '{}')); } catch { r({}); } }); });

  if (req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' }); return res.end(); }
  if (p === '/' ) return send(res, 200, PAGE, 'text/html; charset=utf-8');
  if (p === '/api/health') return send(res, 200, JSON.stringify({ ok: true, name: 'utalk-studio-node', root: HERE }));

  if (p === '/api/envs') return send(res, 200, JSON.stringify({ ok: true, envs: envList(), root: HERE }));

  if (p === '/api/ai' && req.method === 'GET') {
    const env = u.searchParams.get('env') || '';
    const dir = env ? envDir(env) : HERE;
    const g = jread(join(HERE, 'ai.json'), {});
    const own = jread(join(dir, 'ai.json'), {});
    const cfg = { ...g, ...own };
    const key = String(cfg.key || '');
    return send(res, 200, JSON.stringify({
      ok: true, base: cfg.base || null, model: cfg.model || null, header: cfg.header || null,
      hasKey: !!key, keyMask: key.length > 8 ? key.slice(0, 4) + '…' + key.slice(-4) : '',
    }));
  }
  if (p === '/api/ai' && req.method === 'POST') {
    const b = await readBody();
    const env = b.env || '';
    if (!env) return send(res, 400, JSON.stringify({ ok: false, error: '缺少 env' }));
    const dir = envDir(env);
    if (!existsSync(dir)) return send(res, 400, JSON.stringify({ ok: false, error: '环境不存在' }));
    const cur = jread(join(dir, 'ai.json'), {});
    for (const k of ['base', 'key', 'model', 'header']) if (b[k] && String(b[k]).trim()) cur[k] = String(b[k]).trim();
    writeFileSync(join(dir, 'ai.json'), JSON.stringify(cur, null, 2));
    return send(res, 200, JSON.stringify({ ok: true }));
  }

  if (p === '/api/envs/create' && req.method === 'POST') {
    const { name = '账号' } = await readBody();
    const dir = join(ENVS, slug(name));
    mkdirSync(join(dir, 'results'), { recursive: true });
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ name, created: now() }, null, 2));
    for (const f of ['mcq_answers.json', 'catalog.json']) {
      if (existsSync(join(HERE, f)) && !existsSync(join(dir, f))) writeFileSync(join(dir, f), readFileSync(join(HERE, f)));
    }
    return send(res, 200, JSON.stringify({ ok: true, id: slug(name) }));
  }

  if (p === '/api/login' && req.method === 'POST') {
    const { env } = await readBody();
    const dir = envDir(env);
    if (!existsSync(dir)) return send(res, 400, JSON.stringify({ ok: false, error: '环境不存在' }));
    if (!runs.has(env)) runs.set(env, { lines: [] });
    const st = runs.get(env);
    if (st.loginBusy) return send(res, 200, JSON.stringify({ ok: true, busy: true, msg: '浏览器已打开，请在窗口里登录' }));
    st.loginBusy = true;
    const p2 = spawn(process.execPath, [join(HERE, 'login.mjs'), '--out', join(dir, 'cookies.json'), '--profile', join(dir, '.browser'), '--wait', '300'], { cwd: HERE, windowsHide: true });
    st.loginProc = p2;
    p2.stdout.on('data', (b) => st.lines.push(String(b).trim()));
    p2.on('exit', () => { st.loginBusy = false; });
    return send(res, 200, JSON.stringify({ ok: true, busy: true, msg: '已打开浏览器，登录后自动完成' }));
  }

  if (p === '/api/login/status') {
    const env = u.searchParams.get('env') || '';
    const ck = jread(join(envDir(env), 'cookies.json'), {});
    const exp = Number(ck['.unipus.cn']?.SSOExpireTime || 0);
    const st = runs.get(env) || {};
    return send(res, 200, JSON.stringify({ ok: true, logged: !!ck.jwtToke && exp > now(), expire: exp, busy: !!st.loginBusy }));
  }

  if (p === '/api/run' && req.method === 'POST') {
    const b = await readBody();
    const argv = [];
    if (b.groups) argv.push('--groups', String(b.groups));
    if (b.unit) argv.push('--unit', String(b.unit));
    if (b.force) argv.push('--force');
    if (b.pureOnly) argv.push('--pure-only');
    if (b.dry) argv.push('--dry');
    if (b.tts) argv.push('--tts', String(b.tts));
    const r = startRun(b.env, argv);
    return send(res, r.ok ? 200 : 400, JSON.stringify(r));
  }

  if (p === '/api/stop' && req.method === 'POST') {
    const { env } = await readBody();
    const st = runs.get(env);
    if (!st?.proc) return send(res, 400, JSON.stringify({ ok: false, error: '没有在跑' }));
    try { spawn('taskkill', ['/PID', String(st.proc.pid), '/T', '/F'], { windowsHide: true }); } catch {}
    return send(res, 200, JSON.stringify({ ok: true }));
  }

  if (p === '/api/log') {
    const env = u.searchParams.get('env') || '';
    const since = Number(u.searchParams.get('since') || 0);
    const st = runs.get(env) || { lines: [] };
    return send(res, 200, JSON.stringify({ active: !!st.proc, total: st.lines.length, lines: st.lines.slice(since), pid: st.proc?.pid || 0 }));
  }

  if (p === '/api/groups') return send(res, 200, JSON.stringify({ ok: true, units: groups(u.searchParams.get('env') || '') }));

  if (p === '/api/history') {
    const rows = history(envDir(u.searchParams.get('env') || '')).reverse();
    return send(res, 200, JSON.stringify({ ok: true, rows }));
  }

  send(res, 404, JSON.stringify({ ok: false, error: 'not found' }));
} catch (e) { try { send(res, 500, JSON.stringify({ ok: false, error: String(e && e.message || e) })); } catch {} }
});

server.listen(PORT, '127.0.0.1', () => {
  if (!envList().length) {
    const dir = join(ENVS, 'account1');
    mkdirSync(join(dir, 'results'), { recursive: true });
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ name: '账号1', created: now() }, null, 2));
    for (const f of ['mcq_answers.json', 'catalog.json']) if (existsSync(join(HERE, f))) writeFileSync(join(dir, f), readFileSync(join(HERE, f)));
  }
  console.log(`Utalk Studio(Node) → http://127.0.0.1:${PORT}`);
  console.log(`数据目录: ${ENVS}`);
  spawn('cmd', ['/C', 'start', '', `http://127.0.0.1:${PORT}`], { windowsHide: true, detached: true, stdio: 'ignore' }).unref();
});
