// Utalk 本地控制台：http://127.0.0.1:8787
// 浏览器里点按钮 → 后台跑 autorun.mjs（SAPI 合成 + clio 评测 + 提交），日志实时推送到页面。
// 无第三方依赖，只用 node:http + child_process。
import http from 'node:http';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { CID, loadCookies, makeClient } from './utalk_api.mjs';
import { loadAIConfig, aiReady } from './ai.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || process.argv[2] || 8787);
const nodeBin = process.execPath;

const ck = loadCookies();
const client = makeClient(ck, { log: () => {} });
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- 组目录 + 状态（内存缓存 30s）----------
let cache = { at: 0, groups: [] };
async function loadGroups(force = false) {
  if (!force && Date.now() - cache.at < 30_000 && cache.groups.length) return cache.groups;
  const catFile = join(HERE, 'catalog.json');
  let rt;
  if (existsSync(catFile)) rt = JSON.parse(readFileSync(catFile, 'utf8')).rt;
  else { const r = await client.req(`/course/api/course_catalog/${CID}/default/`); rt = r.json.rt; }
  const groups = [];
  for (const u of rt.toc) for (const n of u.children || []) for (const g of n.children || []) {
    groups.push({ gid: g.id, unit: u.id, node: n.id || n.url, tab: g.tab_type, base: g.base, name: g.name, state: null, avg: null });
  }
  // 状态：task 组看 progress/v2，纯内容组看 course_progress
  const leaves = {};
  for (const unit of [...new Set(groups.map(g => g.unit))]) {
    const r = await client.req(`/course/api/v2/course_progress/${CID}/${unit}/${ck.openId}/default/`);
    Object.assign(leaves, (r.json && r.json.rt && r.json.rt.leafs) || {});
    await sleep(120);
  }
  for (const g of groups) {
    const leaf = leaves[g.gid] && leaves[g.gid].state;
    if (g.tab === 'task') {
      const p = await client.req(`/api/mobile/user_module/${CID}/${g.gid}/progress/v2/`);
      const d = p.json && p.json.data;
      g.state = d && d.state ? d.state.state : null;
      g.avg = d && d.state ? d.state.score_avg : null;
      await sleep(80);
    } else {
      g.state = leaf && leaf.pass === 1 ? 1 : 0;
      g.avg = null;
    }
  }
  cache = { at: Date.now(), groups };
  return groups;
}

// ---------- 运行队列 ----------
const run = { child: null, target: null, lines: [], started: 0 };
const subscribers = new Set();

function push(line) {
  run.lines.push(line);
  if (run.lines.length > 800) run.lines.splice(0, run.lines.length - 800);
  for (const s of subscribers) { try { s.write(`data: ${JSON.stringify(line)}\n\n`); } catch { } }
}

function startRun(args, target, extraEnv) {
  if (run.child) throw new Error('already running');
  const home = (extraEnv && extraEnv.UTALK_HOME) || HERE;
  if (!existsSync(join(home, 'cookies.json'))) throw new Error('还没登录：先在内置浏览器/浏览器里登录 Utalk，点「已登录，抓取登录态」，再跑');
  run.target = target; run.lines = []; run.started = Date.now();
  const child = spawn(nodeBin, [join(HERE, 'autorun.mjs'), ...args], { cwd: resolve(HERE, '..'), windowsHide: true, env: { ...process.env, ...(extraEnv || {}) } });
  run.child = child;
  const onData = b => String(b).split(/\r?\n/).filter(l => l.trim()).forEach(l => { push(l); console.log(l); });
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  child.on('exit', code => {
    push(`[exit ${code}]`);
    run.child = null; run.target = null;
    cache.at = 0; // force status refresh next poll
  });
  return { ok: true, pid: child.pid };
}

// ---------- HTTP ----------
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Allow-Private-Network': 'true',
};
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', ...CORS }); res.end(JSON.stringify(obj)); };

const PAGE = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Utalk 口语自动跑</title>
<style>
:root{color-scheme:dark}body{margin:0;font:14px/1.5 system-ui,"Microsoft YaHei",sans-serif;background:#0f1116;color:#e6e8ee}
header{display:flex;gap:12px;align-items:center;padding:14px 18px;border-bottom:1px solid #23262f;position:sticky;top:0;background:#0f1116}
h1{font-size:15px;margin:0;font-weight:600}.dot{width:9px;height:9px;border-radius:50%;background:#3b3f4a}.dot.on{background:#39d98a}.dot.run{background:#ffb020}
button{background:#20242e;color:#e6e8ee;border:1px solid #2c313d;border-radius:8px;padding:6px 12px;cursor:pointer;font-size:13px}
button:hover{background:#2a2f3b}button:disabled{opacity:.45;cursor:default}
button.primary{background:#2f6feb;border-color:#2f6feb}button.primary:hover{background:#3d7bf5}
main{display:grid;grid-template-columns:1.1fr .9fr;gap:0;height:calc(100vh - 100px)}
#list{overflow:auto;padding:12px 10px 40px}
.unit{margin:14px 0 6px;color:#8b93a7;font-size:12px;letter-spacing:.04em}
.g{display:flex;gap:10px;align-items:center;padding:7px 10px;border-radius:8px}
.g:hover{background:#171a21}
.g .nm{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tag{font-size:11px;padding:1px 6px;border-radius:5px;background:#23262f;color:#9aa3b5}
.ok{color:#39d98a}.todo{color:#ffb020}
#log{overflow:auto;padding:12px;border-left:1px solid #23262f;font:12px/1.5 ui-monospace,Consolas,monospace;white-space:pre-wrap;color:#b9c0cf}
#aibar{display:flex;gap:8px;align-items:center;padding:8px 18px;border-bottom:1px solid #23262f;flex-wrap:wrap}
#aibar input{background:#20242e;border:1px solid #2c313d;border-radius:8px;color:#e6e8ee;font:12px/1.4 inherit;padding:5px 9px;min-width:200px}
</style>
<header>
  <span class="dot" id="dot"></span><h1>Utalk 口语自动跑</h1>
  <button class="primary" onclick="runAll()">全部未完成</button>
  <button onclick="runThis()">跑当前组</button>
  <button onclick="runUnit()">跑当前章</button>
  <span id="jobs" style="margin-left:auto;color:#8b93a7;font-size:12px"></span>
</header>
<div id="aibar">
  <span class="tag">AI</span>
  <input id="aiBase" placeholder="接口地址 例如 https://api.openai.com/v1">
  <input id="aiModel" placeholder="模型 例如 gpt-4o-mini">
  <input id="aiKey" type="password" placeholder="API Key（只存本机 ai.json）">
  <button onclick="saveAI()">保存</button>
  <span id="aiState" style="color:#8b93a7">—</span>
</div>
<main><div id="list">加载中…</div><div id="log"></div></main>
<script>
let groups=[];
const q=new URLSearchParams(location.search);
async function api(p,opt){const r=await fetch(p,opt);return r.json()}
async function refresh(){
  try{const d=await api('/api/groups');groups=d.groups;document.getElementById('dot').className='dot on';render()}
  catch(e){document.getElementById('dot').className='dot';}
  try{const s=await api('/api/run/status');document.getElementById('jobs').textContent=s.running?('运行中 '+s.target):'';document.getElementById('dot').className='dot '+(s.running?'run':'on')}catch{}
}
function render(){
  const byUnit={};for(const g of groups){(byUnit[g.unit]=byUnit[g.unit]||[]).push(g)}
  document.getElementById('list').innerHTML=Object.entries(byUnit).map(([u,gs])=>'<div class="unit">'+u+'</div>'+gs.map(g=>{
    const done=g.tab==='task'?g.state===1:g.state===1;
    return '<div class="g"><span class="'+ (done?'ok':'todo') +'">'+(done?'✓':'○')+'</span>'+
    '<span class="nm">'+g.gid+' · '+g.name+'</span><span class="tag">'+g.tab+'</span>'+
    (g.avg!=null?'<span class="tag">'+g.avg+'</span>':'')+
    '<button onclick="runOne(\\''+g.gid+'\\')">跑</button></div>'}).join('')).join('');
}
function cur(){const m=location.hash.match(/courseware\\/([^/]+)\\/([^/]+)\\/([^/]+)/);return m?{unit:m[1],node:m[2],gid:m[3]}:{}}
function runOne(gid){post('/api/run',{groups:[gid],force:true})}
function runThis(){const c=cur();if(!c.gid)return alert('请先在 Utalk 播放器里打开一个课时');post('/api/run',{groups:[c.gid],force:true})}
function runUnit(){const c=cur();if(!c.unit)return alert('请先在 Utalk 播放器里打开一个课时');post('/api/run',{unit:c.unit})}
function runAll(){post('/api/run',{all:true})}
async function post(p,b){const d=await api(p,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)});if(d.error)alert(d.error);refresh()}
const es=new EventSource('/api/events');
es.onmessage=e=>{const el=document.getElementById('log');el.textContent+=JSON.parse(e.data)+'\\n';el.scrollTop=el.scrollHeight};
setInterval(refresh,4000);refresh();
async function aiLoad(){
  try{
    const a=await api('/api/ai');
    document.getElementById('aiBase').value=a.base||'';
    document.getElementById('aiModel').value=a.model||'';
    const k=document.getElementById('aiKey');k.value='';
    k.placeholder=a.hasKey?('已保存 '+a.keyMask+'（留空不改）'):'API Key（只存本机 ai.json）';
    const on=!!(a.hasKey&&a.base&&a.model);
    const st=document.getElementById('aiState');
    st.textContent=on?('已配置 · '+a.model):'未配置 · 陈述/互动题回退课程原文';
    st.style.color=on?'#39d98a':'#ffb020';
  }catch(e){}
}
async function saveAI(){
  const b={base:document.getElementById('aiBase').value.trim(),model:document.getElementById('aiModel').value.trim(),key:document.getElementById('aiKey').value.trim()};
  const d=await api('/api/ai',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)});
  if(d.ok){document.getElementById('aiKey').value='';aiLoad()}else alert(d.error||'保存失败');
}
aiLoad();
</script></html>`;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  try {
    if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
    if (url.pathname === '/' ) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(PAGE); }
    if (url.pathname === '/api/health') return json(res, 200, { ok: true, running: !!run.child, provider: process.env.TTS_PROVIDER || 'sapi' });
    if (url.pathname === '/api/groups') {
      const groups = await loadGroups();
      return json(res, 200, { groups });
    }
    if (url.pathname === '/api/run/status') return json(res, 200, { running: !!run.child, target: run.target, lines: run.lines.slice(-200) });
    if (url.pathname === '/api/ai' && req.method === 'GET') {
      const cfg = loadAIConfig(HERE);
      const key = String(cfg.key || '');
      return json(res, 200, {
        ok: true, base: cfg.base || null, model: cfg.model || null, hasKey: !!key,
        keyMask: key.length > 8 ? key.slice(0, 4) + '…' + key.slice(-4) : '', ai: aiReady(cfg),
      });
    }
    if (url.pathname === '/api/ai' && req.method === 'POST') {
      let body = '';
      for await (const c of req) body += c;
      const b = body ? JSON.parse(body) : {};
      let cur = {};
      try { cur = JSON.parse(readFileSync(join(HERE, 'ai.json'), 'utf8')); } catch {}
      for (const k of ['base', 'key', 'model', 'header']) if (b[k] && String(b[k]).trim()) cur[k] = String(b[k]).trim();
      writeFileSync(join(HERE, 'ai.json'), JSON.stringify(cur, null, 2));
      return json(res, 200, { ok: true });
    }
    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', ...CORS });
      res.write(': connected\n\n');
      for (const l of run.lines.slice(-100)) res.write(`data: ${JSON.stringify(l)}\n\n`);
      subscribers.add(res);
      req.on('close', () => subscribers.delete(res));
      return;
    }
    if (url.pathname === '/api/run' && req.method === 'POST') {
      let body = '';
      for await (const c of req) body += c;
      const b = body ? JSON.parse(body) : {};
      const args = [];
      let target = 'all';
      if (b.groups && b.groups.length) { args.push('--groups', b.groups.join(',')); target = b.groups.join(','); }
      else if (b.unit) { args.push('--unit', b.unit); target = b.unit; }
      if (b.force) args.push('--force');
      if (b.pureOnly) args.push('--pure-only');
      if (b.dry) args.push('--dry');
      if (b.tts) args.push('--tts', b.tts);
      // 任意课程：面板/页面会把当前课时 URL 里的 courseId(哈希) 与 cid(查询串) 带上来
      const extraEnv = {};
      const cid = b.courseId || (b.course && b.course.courseId);
      const cls = b.classId || (b.course && b.course.classId);
      if (cid && /^course-v1:/.test(String(cid))) extraEnv.UTALK_COURSE_ID = String(cid);
      if (cls && /^\d+$/.test(String(cls))) extraEnv.UTALK_CLASS_ID = String(cls);
      try { return json(res, 200, startRun(args, target, extraEnv)); }
      catch (e) { return json(res, 409, { error: e.message }); }
    }
    if (url.pathname === '/api/stop' && req.method === 'POST') {
      if (run.child) { run.child.kill(); return json(res, 200, { ok: true }); }
      return json(res, 200, { ok: false, error: 'not running' });
    }
    res.writeHead(404, CORS); res.end('not found');
  } catch (e) {
    json(res, 500, { error: e.message });
  }
});

mkdirSync(join(HERE, 'results'), { recursive: true });
server.listen(PORT, '127.0.0.1', () => {
  console.log(`Utalk 控制台: http://127.0.0.1:${PORT}  (TTS=${process.env.TTS_PROVIDER || 'sapi'})`);
});
