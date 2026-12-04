// 可配置 TTS 后端：sapi / mimo / openai 兼容 / 自定义 HTTP。
// 配置来源（优先级从高到低）：
//   环境变量 AUTOUTALK_TTS_* → <UTALK_HOME>/tts.json → utalk/tts.json → 内置默认
//
// tts.json 例：
// {
//   "provider": "mimo",
//   "mimo": { "model": "mimo-v2.5-tts-voiceclone", "voice": "samples/me.wav", "style": "neutral" },
//   "openai": { "base": "https://api.openai.com/v1", "model": "gpt-4o-mini-tts", "voice": "alloy", "key": "sk-..." },
//   "sapi": { "voice": "Microsoft Zira Desktop", "rate": 0 }
// }
//
// voiceclone：`voice` 填一个本地音频路径（mp3/wav，≤10 MB）或 data URI，会自动转成
// `data:audio/wav;base64,...` 传给 MiMo 的 audio.voice。
import { readFileSync, writeFileSync, existsSync, statSync, readdirSync, unlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname, extname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sapiWav } from './sapi_tts.mjs';
import { mimoKey } from './mimo_key.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

export const PRESET_VOICES = ['mimo_default', '冰糖', '茉莉', '苏打', '白桦', 'Mia', 'Chloe', 'Milo', 'Dean'];

function readJson(p) {
  try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; }
}

function homeDir() {
  if (process.env.UTALK_HOME) return resolve(process.env.UTALK_HOME);
  return null;
}

/// 合并配置：环境变量 > <home>/tts.json > utalk/tts.json > 默认
export function resolveTtsConfig(home) {
  const defaults = {
    provider: 'sapi',
    sapi: { voice: 'Microsoft Zira Desktop', rate: 0 },
    mimo: { model: 'mimo-v2.5-tts', voice: 'Chloe', style: '', base: 'https://api.xiaomimimo.com/v1' },
    openai: { base: 'https://api.openai.com/v1', model: 'gpt-4o-mini-tts', voice: 'alloy', key: '', header: 'authorization', format: 'wav' },
    custom: { url: '', body: '', key: '', header: '', audioPath: 'audio.data', format: 'base64' },
  };
  const files = [home ? join(home, 'tts.json') : null, join(HERE, 'tts.json')].filter(Boolean);
  let cfg = { ...defaults };
  for (const f of files) {
    const j = readJson(f);
    if (!j) continue;
    cfg = { ...cfg, ...j, sapi: { ...cfg.sapi, ...(j.sapi || {}) }, mimo: { ...cfg.mimo, ...(j.mimo || {}) }, openai: { ...cfg.openai, ...(j.openai || {}) }, custom: { ...cfg.custom, ...(j.custom || {}) } };
    cfg.__from = f;
  }
  for (const [env, path, cast] of [
    ['AUTOUTALK_TTS_PROVIDER', ['provider']],
    ['TTS_PROVIDER', ['provider']],
    ['AUTOUTALK_TTS_VOICE', ['mimo', 'voice'], null],
    ['TTS_VOICE', ['mimo', 'voice'], null],
    ['AUTOUTALK_TTS_MODEL', ['mimo', 'model'], null],
    ['AUTOUTALK_TTS_STYLE', ['mimo', 'style'], null],
    ['AUTOUTALK_TTS_CLONE', ['mimo', 'voice'], null],
    ['AUTOUTALK_TTS_RATE', ['sapi', 'rate'], Number],
    ['AUTOUTALK_TTS_KEY', ['openai', 'key'], null],
    ['AUTOUTALK_TTS_BASE', ['openai', 'base'], null],
  ]) {
    const v = process.env[env];
    if (v === undefined || v === '') continue;
    const [a, b] = path;
    if (b) cfg[a][b] = cast ? cast(v) : v; else cfg[a] = cast ? cast(v) : v;
  }
  if (cfg.provider === 'mimo' && !cfg.mimo.key) cfg.mimo.key = safeMimoKey();
  return cfg;
}

function safeMimoKey() {
  try { return mimoKey(); } catch { return ''; }
}

/// 人读的一行描述（启动日志用）
export function describeTts(cfg) {
  const p = cfg.provider;
  if (p === 'sapi') return `sapi · ${cfg.sapi.voice}${cfg.sapi.rate ? ' rate=' + cfg.sapi.rate : ''}`;
  if (p === 'mimo') {
    const v = String(cfg.mimo.voice || '');
    const kind = v.startsWith('data:') || /\.(mp3|wav)$/i.test(v) ? 'voiceclone' : cfg.mimo.model;
    return `mimo · ${kind}${kind === 'voiceclone' ? ' · ' + shortName(v) : ' · ' + v}`;
  }
  if (p === 'openai') return `openai · ${cfg.openai.model} · ${cfg.openai.voice}`;
  return `custom · ${cfg.custom.url || '(未配置 url)'}`;
}

function shortName(v) {
  if (v.startsWith('data:')) return 'inline sample';
  return v.split(/[\\/]/).pop();
}

/// 把参考音频变成 data URI（voiceclone 用）
export function sampleDataUri(fileOrUri) {
  const v = String(fileOrUri || '');
  if (v.startsWith('data:')) return v;
  const p = isAbsolute(v) ? v : resolve(process.cwd(), v);
  if (!existsSync(p)) throw new Error(`克隆用的音频不存在：${p}`);
  const size = statSync(p).size;
  if (size > 10 * 1024 * 1024) throw new Error(`克隆音频太大（${(size / 1048576).toFixed(1)} MB > 10 MB），请先裁短或降码率`);
  const ext = extname(p).toLowerCase();
  const mime = ext === '.mp3' ? 'audio/mpeg' : ext === '.wav' ? 'audio/wav' : '';
  if (!mime) throw new Error(`克隆音频只支持 mp3 / wav，当前是 ${ext || '(无扩展名)'}`);
  return `data:${mime};base64,${readFileSync(p).toString('base64')}`;
}

async function withRetryLocal(fn, { tries = 3, base = 1200, log = () => {} } = {}) {
  let err;
  for (let i = 1; i <= tries; i++) {
    try { return await fn(); } catch (e) {
      err = e;
      if (i < tries) { log(`tts 第 ${i} 次失败：${e.message}`); await new Promise(r => setTimeout(r, base * i)); }
    }
  }
  throw err;
}

/// 合成一段 wav。返回 Buffer。
export async function synth(text, { cfg, voice, style, rate, log = () => {} } = {}) {
  cfg = cfg || resolveTtsConfig(homeDir());
  const provider = cfg.provider;

  if (provider === 'sapi') {
    const v = voice || cfg.sapi.voice;
    const r = rate === undefined ? Number(cfg.sapi.rate || 0) : rate;
    return withRetryLocal(async () => sapiWav(text, { voice: v, rate: r }), { log });
  }

  if (provider === 'mimo') {
    const key = cfg.mimo.key || safeMimoKey();
    if (!key) throw new Error('MiMo TTS 没配 key（tts.json 的 mimo.key，或环境变量 XIAOMI_API_KEY）');
    let v = voice || cfg.mimo.voice || 'Chloe';
    const isClone = v.startsWith('data:') || /\.(mp3|wav)$/i.test(v);
    if (/voiceclone/.test(cfg.mimo.model || '') && !isClone) {
      throw new Error('model 是 mimo-v2.5-tts-voiceclone 但没给样本：把「音色」填成 .wav/.mp3 的完整路径（或用 --tts-clone），10–30 秒干净人声、≤10 MB');
    }
    if (isClone) v = sampleDataUri(v); // voiceclone：传样本 audio.voice
    // 传了样本但模型还是预置音色模型时，自动切到 voiceclone（否则服务端报 Unknown voice: data:...）
    const model = isClone && !/voiceclone/.test(cfg.mimo.model || '') ? 'mimo-v2.5-tts-voiceclone' : (cfg.mimo.model || 'mimo-v2.5-tts');
    const messages = [{ role: 'assistant', content: text }];
    const st = style === undefined ? cfg.mimo.style : style;
    if (st) messages.push({ role: 'user', content: st });
    const body = { model, messages, audio: { voice: v, format: 'wav' } };
    const url = (cfg.mimo.base || 'https://api.xiaomimimo.com/v1').replace(/\/+$/, '') + '/chat/completions';
    return withRetryLocal(async () => {
      const res = await fetch(url, { method: 'POST', headers: { 'api-key': key, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const txt = await res.text();
      if (!res.ok) throw new Error(`mimo http ${res.status}: ${txt.slice(0, 300)}`);
      const j = JSON.parse(txt);
      const b64 = j.choices?.[0]?.message?.audio?.data;
      if (!b64) throw new Error('mimo 没返回音频：' + txt.slice(0, 300));
      return Buffer.from(b64, 'base64');
    }, { log });
  }

  if (provider === 'openai') {
    const o = cfg.openai;
    if (!o.key) throw new Error('OpenAI 兼容 TTS 没配 key（tts.json 的 openai.key）');
    const url = String(o.base || '').replace(/\/+$/, '') + '/audio/speech';
    const body = { model: o.model, input: text, voice: voice || o.voice, response_format: o.format || 'wav' };
    if (o.speed) body.speed = Number(o.speed);
    const headers = { 'Content-Type': 'application/json' };
    if (o.header === 'api-key') headers['api-key'] = o.key; else headers['Authorization'] = `Bearer ${o.key}`;
    return withRetryLocal(async () => {
      const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
      if (!res.ok) { const t = await res.text(); throw new Error(`openai tts http ${res.status}: ${t.slice(0, 300)}`); }
      return Buffer.from(await res.arrayBuffer());
    }, { log });
  }

  if (provider === 'custom') {
    // 完全自定义：body 里用 {{text}} / {{voice}} 占位；audioPath 指定音频在响应 JSON 里的路径
    const c = cfg.custom;
    if (!c.url) throw new Error('custom TTS 没配 url');
    const payload = String(c.body || '{"text":"{{text}}","voice":"{{voice}}"}')
      .replace(/\{\{text\}\}/g, JSON.stringify(text).slice(1, -1))
      .replace(/\{\{voice\}\}/g, JSON.stringify(voice || '').slice(1, -1));
    const headers = { 'Content-Type': 'application/json' };
    if (c.key) { if (c.header === 'api-key') headers['api-key'] = c.key; else headers['Authorization'] = `Bearer ${c.key}`; }
    return withRetryLocal(async () => {
      const res = await fetch(c.url, { method: 'POST', headers, body: payload });
      const buf = Buffer.from(await res.arrayBuffer());
      if (!res.ok) throw new Error(`custom tts http ${res.status}: ${buf.toString().slice(0, 300)}`);
      if ((c.format || 'base64') === 'raw') return buf;
      const j = JSON.parse(buf.toString());
      const node = String(c.audioPath || 'audio.data').split('.').reduce((o, k) => (o ? o[k] : undefined), j);
      if (!node) throw new Error('custom tts 响应里找不到音频：' + (c.audioPath || 'audio.data'));
      return Buffer.from(node, 'base64');
    }, { log });
  }

  throw new Error(`未知 TTS provider：${provider}（可用 sapi / mimo / openai / custom）`);
}

/// 缓存键：把影响发音的所有因素都算进去（克隆时含样本内容哈希）
export function ttsFingerprint(cfg, { voice, style, rate } = {}) {
  const p = cfg.provider;
  let parts;
  if (p === 'sapi') parts = [p, voice || cfg.sapi.voice, rate === undefined ? cfg.sapi.rate : rate];
  else if (p === 'mimo') {
    let v = voice || cfg.mimo.voice || 'Chloe';
    if (v.startsWith('data:') || /\.(mp3|wav)$/i.test(v)) v = createHash('sha1').update(sampleDataUri(v)).digest('hex').slice(0, 12);
    parts = [p, cfg.mimo.model, v, style === undefined ? cfg.mimo.style : style];
  } else if (p === 'openai') parts = [p, cfg.openai.base, cfg.openai.model, voice || cfg.openai.voice];
  else parts = [p, cfg.custom.url, String(cfg.custom.body || ''), voice || ''];
  return createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 12);
}

/// 克隆样本体检（返回给人看的说明）
export function checkSample(file) {
  try {
    const uri = sampleDataUri(file);
    const bytes = Math.round(uri.length * 0.75);
    return { ok: true, msg: `样本 ${shortName(file)} · ${(bytes / 1024).toFixed(0)} KB`, uri };
  } catch (e) {
    return { ok: false, msg: e.message };
  }
}

/// 清理合成缓存（保留最近 keep 个文件）
export function pruneCache(dir, keep = 0) {
  if (!existsSync(dir)) return { removed: 0, freed: 0 };
  const files = readdirSync(dir).filter(f => /\.(wav|pcm)$/i.test(f)).map(f => ({ f, t: statSync(join(dir, f)).mtimeMs, s: statSync(join(dir, f)).size })).sort((a, b) => b.t - a.t);
  let removed = 0, freed = 0;
  for (const x of files.slice(keep)) {
    try { unlinkSync(join(dir, x.f)); removed++; freed += x.s; } catch {}
  }
  return { removed, freed };
}
