// 一键登录：起一个带独立用户目录的浏览器 → 你手动登录 utalk → 脚本用 CDP 抓 cookie 存成 cookies.json。
// 用法: node login.mjs [--out utalk/cookies.json] [--profile utalk/.browser] [--port 9334] [--url https://utalk.unipus.cn]
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHmac } from 'node:crypto';

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a.startsWith('--')) args[a.slice(2)] = process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[++i] : true;
}
const OUT = resolve(args.out || 'utalk/cookies.json');
const PROFILE = resolve(args.profile || 'utalk/.browser');
const PORT = Number(args.port || 9334);
const URL0 = args.url || 'https://utalk.unipus.cn';
const WAIT = Number(args.wait || 300);
const HOST = 'https://ucontent.unipus.cn';
const CID = 'course-v1:Unipus+sxcet4speaking+2017_09';
const sleep = ms => new Promise(r => setTimeout(r, ms));

const CANDIDATES = [
  process.env.BROWSER,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].filter(Boolean);
const exe = CANDIDATES.find(p => existsSync(p));
if (!exe) { console.error('找不到 Edge/Chrome，设置环境变量 BROWSER 指向浏览器 exe'); process.exit(1); }

mkdirSync(PROFILE, { recursive: true });
const child = spawn(exe, [
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
  '--no-first-run', '--no-default-browser-check', '--new-window', URL0,
], { stdio: 'ignore', detached: false });

async function cdpJson(path) {
  const r = await fetch(`http://127.0.0.1:${PORT}${path}`);
  if (!r.ok) throw new Error(path + ' ' + r.status);
  return r.json();
}
async function pageWs() {
  // 自己开一个标签页，避免拿到 Edge 首次运行的 edge:// 对话框
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(URL0)}`, { method: 'PUT' });
      if (r.ok) { const t = await r.json(); if (t.webSocketDebuggerUrl) return t.webSocketDebuggerUrl; }
    } catch { }
    await sleep(500);
  }
  for (let i = 0; i < 20; i++) {
    try {
      const list = await cdpJson('/json/list');
      const p = list.find(t => t.type === 'page' && /unipus/.test(t.url)) || list.find(t => t.type === 'page' && !t.url.startsWith('edge://') && !t.url.startsWith('chrome://'));
      if (p && p.webSocketDebuggerUrl) return p.webSocketDebuggerUrl;
    } catch { }
    await sleep(500);
  }
  throw new Error('浏览器 CDP 没起来');
}
async function rpc(wsUrl, method, params = {}) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws fail')); });
  const out = await new Promise(res => {
    ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id === 1) res(m); };
    ws.send(JSON.stringify({ id: 1, method, params }));
    setTimeout(() => res({ error: { message: 'timeout' } }), 15000);
  });
  ws.close();
  return out;
}

function mintJwt(openId) {
  const key = 'a824b379f126b8b7aa5e33dee83fb0a05aa7462c';
  const enc = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  const head = enc({ typ: 'JWT', alg: 'HS256' });
  const body = enc({ open_id: openId, name: '', email: '', administrator: false, exp: Date.now() + 31536e6, iss: 'c4f772063dcfa98e9c50', aud: 'edx.unipus.cn' });
  const sig = createHmac('sha256', key).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}

(async () => {
  console.log('浏览器已打开，请在其中登录 Utalk（登录成功后脚本会自动抓取登录态）…');
  const ws = await pageWs();
  // 新配置的浏览器可能停在欢迎页：显式导航到 Utalk
  await rpc(ws, 'Page.enable');
  await rpc(ws, 'Page.navigate', { url: URL0 });
  let cookies = {};
  const deadline = Date.now() + WAIT * 1000;
  while (Date.now() < deadline) {
    const r = await rpc(ws, 'Network.getAllCookies');
    const list = (r.result && r.result.cookies) || [];
    cookies = {};
    for (const c of list) {
      if (!/unipus\.cn$/.test(c.domain.replace(/^\./, ''))) continue;
      cookies[c.name] = c.value;
    }
    if (process.env.DEBUG) {
      console.log(`[cdp] all=${list.length} unipus=${Object.keys(cookies).length} [${Object.keys(cookies).join(',')}]`);
    }
    if (cookies.jwt || cookies.UTalkSession) break;
    await sleep(1500);
  }
  // 登录成功后补 sessionid / csrftoken：访问一次播放器页再抓
  if (cookies.jwt) {
    await rpc(ws, 'Page.navigate', { url: `${HOST}/_utalk_default/pc.html?cid=1059146` });
    await sleep(5000);
    const r = await rpc(ws, 'Network.getAllCookies');
    for (const c of (r.result && r.result.cookies) || []) {
      if (!/unipus\.cn$/.test(c.domain.replace(/^\./, ''))) continue;
      cookies[c.name] = c.value;
    }
    if (process.env.DEBUG) console.log(`[cdp] after player: [${Object.keys(cookies).join(',')}]`);
  }
  if (!cookies.jwt && !cookies.UTalkSession) {
    console.error('等不到登录态（超时）。再跑一次本脚本，或确认已登录 utalk。');
    child.kill(); process.exit(2);
  }
  // 补 sessionid / csrftoken（登录后访问 ucontent 才会下发），并换出 openId / userId
  const flat = cookies;
  const hdr = Object.entries(flat).map(([k, v]) => `${k}=${v}`).join('; ');
  let me = null;
  try {
    const r = await fetch(`${HOST}/auth/api/user`, {
      headers: {
        Cookie: hdr, 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36',
        'X-CSRFTOKEN': flat.csrftoken || '', 'uni-client-ver': '12040',
        'Content-type': 'application/json', Referer: `https://ucontent.unipus.cn/_utalk_default/pc.html?cid=1059146`,
      },
    });
    me = await r.json();
  } catch (e) { console.warn('取用户信息失败：', e.message); }
  const openId = (me && me.open_id) || flat.openId || '';
  // cookies.json 结构：按域分组（utalk_api.mjs 的 cookieHeader 依赖这个形状）+ 顶部元数据
  const out = {
    'ucontent.unipus.cn': {
      sessionid: flat.sessionid || '', csrftoken: flat.csrftoken || '', ucontent: flat.ucontent || '',
    },
    '.unipus.cn': {
      jwt: flat.jwt || '', 'Y1vJ4IdorMglXdNk': flat.Y1vJ4IdorMglXdNk || '',
      SSOExpireTime: flat.SSOExpireTime || '', AFsyuFERGolRTTwfegrggT: flat.AFsyuFERGolRTTwfegrggT || '',
    },
    jwtToke: mintJwt(openId), openId, userId: (me && me.user_id) || null,
    savedAt: new Date().toISOString(),
  };
  mkdirSync(resolve(OUT, '..'), { recursive: true });
  writeFileSync(OUT, JSON.stringify(out, null, 2), 'utf8');
  console.log(`已保存登录态 → ${OUT}`);
  console.log(`账号: ${(me && me.email) || '?'}  openId: ${openId || '?'}  userId: ${out.userId}`);
  if (!cookies.sessionid) console.log('提示：sessionid 为空，先在新浏览器里打开一次课时页（ucontent）再重跑本脚本。');
  try { child.kill(); } catch { }
  process.exit(0);
})().catch(e => { console.error('ERR', e.message); try { child.kill(); } catch { } process.exit(1); });
