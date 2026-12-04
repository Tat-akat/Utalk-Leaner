// Utalk (ucontent.unipus.cn) API client for the speaking-course automation.
import fs from 'node:fs';
import crypto from 'node:crypto';

export const CID = process.env.UTALK_COURSE_ID || 'course-v1:Unipus+sxcet4speaking+2017_09';
export const CLASS_ID = process.env.UTALK_CLASS_ID || '1059146';
export const HOST = 'https://ucontent.unipus.cn';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export function loadCookies(file) {
  const path = file || (process.env.UTALK_HOME ? process.env.UTALK_HOME + '/cookies.json' : new URL('./cookies.json', import.meta.url));
  const p = String(path);
  if (!fs.existsSync(p)) throw new Error('这个环境还没有登录（找不到 ' + p + '）：先在内置浏览器里登录并点「已登录，抓取登录态」');
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

export function cookieHeader(ck, host = 'ucontent.unipus.cn') {
  const parts = [];
  for (const [dom, bag] of Object.entries(ck)) {
    if (typeof bag !== 'object') continue;
    const applies = dom.startsWith('.') ? host.endsWith(dom.slice(1)) : host === dom;
    if (!applies) continue;
    for (const [k, v] of Object.entries(bag)) parts.push(`${k}=${v}`);
  }
  return parts.join('; ');
}

export function makeClient(ck, { log = console.log, referer = `${HOST}/_utalk_default/pc.html?cid=${CLASS_ID}` } = {}) {
  const headers = {
    'User-Agent': UA,
    'Accept': 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    'Content-type': 'application/json',
    'X-CSRFTOKEN': ck['ucontent.unipus.cn'].csrftoken,
    'X-ANNOTATOR-AUTH-TOKEN': ck.jwtToke,
    'uni-client-ver': '12040',
    'Origin': HOST,
    'Referer': referer,
    'Cookie': cookieHeader(ck),
  };
  async function req(path, { method = 'GET', body, raw = false } = {}) {
    const url = path.startsWith('http') ? path : HOST + path;
    const res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
    const ct = res.headers.get('content-type') || '';
    const capU = res.headers.get('X-UNI-CAP-U');
    const text = await res.text();
    if (capU) log(`[cap] X-UNI-CAP-U=${capU} on ${path}`);
    if (raw) return { status: res.status, headers: res.headers, text };
    let json = null;
    if (ct.includes('application/json') || /^[\s]*[{\[]/.test(text)) { try { json = JSON.parse(text); } catch { /* keep text */ } }
    return { status: res.status, json, text };
  }
  return { req, headers };
}

// AES-128-ECB decrypt of `unipus.<hex>` payloads with key "1a2b3c4d"+k, zero-stripped.
export function decrypt(content, k) {
  if (typeof content !== 'string' || !content.startsWith('unipus.')) return content ? JSON.parse(content) : null;
  const buf = Buffer.from(content.slice(7), 'hex');
  const d = crypto.createDecipheriv('aes-128-ecb', Buffer.from('1a2b3c4d' + k, 'utf8'), null);
  d.setAutoPadding(false); // CryptoJS ZeroPadding in the SPA
  const out = Buffer.concat([d.update(buf), d.final()]);
  let end = out.length;
  while (end > 0 && out[end - 1] === 0) end--;
  return JSON.parse(out.subarray(0, end).toString('utf8'));
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
