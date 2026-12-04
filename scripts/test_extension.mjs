// 验证 MV3 扩展能否在 Edge/Chrome 里加载并注入悬浮面板。
// 用法: node test_extension.mjs [浏览器exe路径]
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const EXT = join(HERE, 'extension');
const PORT = 9333;
const sleep = ms => new Promise(r => setTimeout(r, ms));

const CANDIDATES = [
  process.argv[2],
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
].filter(Boolean);
const exe = CANDIDATES.find(p => existsSync(p));
if (!exe) { console.error('未找到 Edge/Chrome'); process.exit(1); }
console.log('browser:', exe);

const profile = mkdtempSync(join(tmpdir(), 'utalk-ext-'));
const headed = !process.env.HEADLESS;
const child = spawn(exe, [
  ...(headed ? [] : ['--headless=new']),
  '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--window-size=1280,900',
  `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`,
  'about:blank',
], { stdio: 'ignore', windowsHide: true });

async function version() {
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(`http://127.0.0.1:${PORT}/json/version`); if (r.ok) return r.json(); } catch { }
    await sleep(250);
  }
  throw new Error('CDP 未就绪');
}
async function newTab(url) {
  const r = await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
  return r.json();
}
async function evalIn(wsUrl, expression, waitMs = 0) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0; const pending = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
  const send = (method, params = {}) => new Promise(res => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  await send('Runtime.enable');
  if (waitMs) await sleep(waitMs);
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  ws.close();
  return r.result && r.result.result ? r.result.result.value : r;
}

try {
  const v = await version();
  console.log('CDP:', v.Browser);
  const tab = await newTab('http://utalk.unipus.cn/');
  await sleep(4000);
  const info = await evalIn(tab.webSocketDebuggerUrl, `(() => ({
    url: location.href,
    title: document.title,
    panel: !!document.getElementById('utalk-panel'),
    panelText: (document.getElementById('utalk-panel')||{}).innerText || '',
    meta: ((document.querySelector('#utalk-panel .meta')||{}).textContent||'')
  }))()`);
  console.log(JSON.stringify(info, null, 2));
  // 面板是否打通本地控制台（含页面侧 fetch 能力对照）
  await sleep(4000);
  const probe = await evalIn(tab.webSocketDebuggerUrl, `(async () => {
    let pageFetch = 'ok';
    try { const r = await fetch('http://127.0.0.1:8787/api/health'); pageFetch = (await r.text()).slice(0,80); }
    catch (e) { pageFetch = 'ERR ' + e.message; }
    return {
      meta: ((document.querySelector('#utalk-panel .meta')||{}).textContent||''),
      dot: (document.querySelector('#utalk-panel .dot')||{}).className || '',
      log: ((document.querySelector('#utalk-panel pre')||{}).textContent||'').slice(0,200),
      pageFetch
    };
  })()`);
  console.log(JSON.stringify(probe, null, 2));
  const ok = info && info.panel;
  console.log(ok ? 'RESULT: 扩展已加载，悬浮面板注入成功' : 'RESULT: 面板未注入');
  process.exitCode = ok ? 0 : 2;
} catch (e) {
  console.error('ERR', e.message);
  process.exitCode = 1;
} finally {
  try { child.kill(); } catch { }
}
