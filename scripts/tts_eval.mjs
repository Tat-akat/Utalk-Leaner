// MiMo TTS -> 16k mono PCM16 -> Unipus clio evaluation, for Utalk speaking questions.
// usage: node tts_eval.mjs <jobs.json> <out.json>   (jobs: [{id, text, type?, voice?, style?}])
import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { loadCookies, makeClient, sleep } from './utalk_api.mjs';
import { mimoKey } from './mimo_key.mjs';
import { getSig, evalPCM } from './clio_eval.mjs';
import { sapiWav, listVoices } from './sapi_tts.mjs';

const FFMPEG = 'C:\\Users\\Administrator\\Tools\\shotcut\\ffmpeg.exe';
const TTS_DIR = process.env.UTALK_TTS_DIR || (process.env.UTALK_HOME ? process.env.UTALK_HOME + '/tts' : 'utalk/tts');
// TTS backend: 'sapi' (Windows built-in, no network/key) or 'mimo' (api.xiaomimimo.com)
export const PROVIDER = process.env.TTS_PROVIDER || 'sapi';
const DEFAULT_STYLE = process.env.MIMO_STYLE || 'Speak clearly and naturally at a moderate pace, like a college student answering in an English oral exam. Neutral American accent.';
const DEFAULT_VOICE = process.env.TTS_VOICE || process.env.MIMO_VOICE || (PROVIDER === 'sapi' ? 'Microsoft Zira Desktop' : 'Chloe');
const PACE = Number(process.env.PACE || 6);

const ENTITIES = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", rsquo: "'", lsquo: "'", ldquo: '"', rdquo: '"', ndash: '–', mdash: '—', hellip: '…', times: '×', middot: '·', bull: '•', copy: '©', reg: '®', eacute: 'é', egrave: 'è' };
export function stripHtml(s) {
  if (!s) return '';
  return String(s).replace(/<[^>]+>/g, ' ').replace(/&([a-z#0-9]+);/gi, (m, e) => (e in ENTITIES ? ENTITIES[e] : m)).replace(/\s+/g, ' ').trim();
}
export function evalText(s) { return stripHtml(s).replace(/ˈ/g, '').replace(/[“”]/g, '"').replace(/[‘’]/g, "'").trim(); }
export function wordCount(s) { return (s.match(/[A-Za-z0-9']+/g) || []).length; }
// Mirror the SPA: sentence (type 1) longer than 15 words becomes paragraph (type 0).
export function normalizeType(text, type) { if (type === undefined || type === null) type = 1; if (type === 1 && wordCount(text) > 15) type = 0; return type; }

async function tts(text, { voice = DEFAULT_VOICE, style = DEFAULT_STYLE, rate = 0, provider = PROVIDER, log = console.log } = {}) {
  mkdirSync(TTS_DIR, { recursive: true });
  const cf = ttsCacheFile(text, voice, style, rate, provider);
  if (existsSync(cf) && statSync(cf).size > 1000) return readFileSync(cf);
  let lastErr;
  if (provider === 'sapi') {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try { const wav = sapiWav(text, { voice, rate }); writeFileSync(cf, wav); return wav; }
      catch (e) { lastErr = e; log(`sapi attempt ${attempt} failed: ${e.message}`); await sleep(800 * attempt); }
    }
    throw lastErr;
  }
  const key = mimoKey();
  const body = { model: 'mimo-v2.5-tts', messages: [{ role: 'assistant', content: text }, { role: 'user', content: style }], audio: { voice, format: 'wav' } };
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const res = await fetch('https://api.xiaomimimo.com/v1/chat/completions', { method: 'POST', headers: { 'api-key': key, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const txt = await res.text();
      if (!res.ok) throw new Error(`tts http ${res.status}: ${txt.slice(0, 300)}`);
      const j = JSON.parse(txt);
      const b64 = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.audio && j.choices[0].message.audio.data;
      if (!b64) throw new Error('tts no audio: ' + txt.slice(0, 300));
      const wav = Buffer.from(b64, 'base64');
      writeFileSync(cf, wav);
      return wav;
    } catch (e) { lastErr = e; log(`tts attempt ${attempt} failed: ${e.message}`); await sleep(1500 * attempt); }
  }
  throw lastErr;
}

function toPcm16k(wav, name) {
  mkdirSync(TTS_DIR, { recursive: true });
  const h = name || createHash('sha1').update(wav).digest('hex').slice(0, 16);
  const wf = `${TTS_DIR}/${h}.wav`, pf = `${TTS_DIR}/${h}.pcm`;
  if (!existsSync(wf) || !existsSync(pf)) {
    if (!existsSync(wf)) writeFileSync(wf, wav);
    execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-i', wf, '-ac', '1', '-ar', '16000', '-sample_fmt', 's16', '-f', 's16le', pf]);
  }
  return { pcm: readFileSync(pf), pcmFile: pf, wavFile: wf };
}

const MIN_SCORE = Number(process.env.MIN_SCORE || 0); // retry TTS with style variants when total < MIN_SCORE (0 = off)
const STYLE_VARIANTS = ['', 'Speak slowly and clearly with distinct pronunciation of every word.', 'Use a lively, expressive tone with crisp articulation.']; // mimo only
export const NET_RETRY = Number(process.env.NET_RETRY || 5);

// TTS backend: 'sapi' (Windows built-in, no network) or 'mimo' (api.xiaomimimo.com)
// PROVIDER is exported at the top of this module.
// SAPI retries slow the voice down (ASR scores a slow, distinct reading higher)
const SAPI_RATE_VARIANTS = [0, -2, -4];

// TTS audio cache keyed by provider|voice|style|rate|text (so re-runs never re-synthesize)
function ttsCacheFile(text, voice, style, rate = 0, provider = PROVIDER) {
  const key = createHash('sha1').update(`${provider}|${voice}|${style}|${rate}|${text}`).digest('hex').slice(0, 16);
  return `${TTS_DIR}/tts_${key}.wav`;
}

// retry helper for transient network failures ("fetch failed", ECONNRESET, DNS)
export async function withRetry(fn, { tries = NET_RETRY, base = 2500, log = console.log, what = 'request' } = {}) {
  let err;
  for (let i = 1; i <= tries; i++) {
    try { return await fn(); }
    catch (e) { err = e; const transient = /fetch failed|ECONN|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|socket|ws error|network/i.test(e.message + ' ' + (e.cause && e.cause.code)); if (!transient || i === tries) break; log(`[net] ${what} failed (${e.message}${e.cause ? ' / ' + (e.cause.code || e.cause.message) : ''}) — retry ${i}/${tries - 1}`); await sleep(base * i); }
  }
  throw err;
}

/** returns [{id, text, type, score, smooth, completed, correctness, recordUrl, recordId, scoreDetails, audioSeconds}]
 *  onResult(rec, index) is called after each finished job (for incremental persistence). */
export async function runJobs(jobs, { voice, style, rate, provider = PROVIDER, log = console.log, keepResults = null, minScore = MIN_SCORE, onResult = null } = {}) {
  const ck = loadCookies();
  const client = makeClient(ck);
  const out = [];
  let sig = await withRetry(() => getSig(client.req), { log, what: 'clio sig' });
  let sigTime = Date.now();
  const useSapi = provider === 'sapi';
  for (let ji = 0; ji < jobs.length; ji++) {
    const job = jobs[ji];
    if (keepResults && keepResults[job.id] && keepResults[job.id].recordUrl) { out.push({ ...job, ...keepResults[job.id] }); onResult && onResult(out[out.length - 1], ji); continue; }
    const text = evalText(job.text);
    const type = normalizeType(text, job.type);
    let best = null, err;
    const attempts = minScore ? 3 : 1;
    for (let attempt = 0; attempt < attempts; attempt++) {
      // mimo: style variants; sapi: slower rate variants
      const st = useSapi ? '' : (style || job.style || DEFAULT_STYLE) + (STYLE_VARIANTS[attempt] ? ' ' + STYLE_VARIANTS[attempt] : '');
      const rt = useSapi ? (rate !== undefined ? rate : SAPI_RATE_VARIANTS[attempt] ?? 0) : 0;
      log(`[tts] ${job.id} type=${type}${attempt ? ' retry#' + attempt : ''}${useSapi ? ' rate=' + rt : ''} "${text.slice(0, 60)}${text.length > 60 ? '…' : ''}"`);
      const wav = await tts(text, { voice: voice || job.voice || DEFAULT_VOICE, style: st, rate: rt, provider, log });
      const { pcm, pcmFile } = toPcm16k(wav, ttsCacheFile(text, voice || job.voice || DEFAULT_VOICE, st, rt, provider).replace(/.*[\\\/]/, '').replace(/\.wav$/, ''));
      const seconds = pcm.length / 32000;
      if (Date.now() - sigTime > 5 * 60_000) { sig = await withRetry(() => getSig(client.req), { log, what: 'clio sig' }); sigTime = Date.now(); }
      log(`[clio] ${job.id} ${seconds.toFixed(1)}s audio`);
      let r;
      for (let k = 1; k <= 3; k++) {
        try { r = await withRetry(() => evalPCM(pcm, { text, type, userId: ck.userId, sig: sig.sig, timestamp: sig.timestamp, pace: PACE, log: () => {} }), { log, what: 'clio eval' }); break; }
        catch (e) { err = e; log(`[clio] attempt ${k} failed: ${e.message}`); sig = await withRetry(() => getSig(client.req), { log, what: 'clio sig' }); sigTime = Date.now(); await sleep(1500); }
      }
      if (!r) throw err;
      const fr = r.finalResult, a = fr.result, l = a.fluency || {};
      const rec = { id: job.id, text, type, score: a.total, smooth: l.overall, completed: a.completeness, correctness: a.accuracy, recordUrl: fr.url, recordId: fr.uuid, scoreDetails: a.details || [], audioSeconds: +seconds.toFixed(2), pcmFile, provider, voice: voice || job.voice || DEFAULT_VOICE };
      log(`[ok] ${job.id} total=${rec.score} fluency=${rec.smooth} completeness=${rec.completed} accuracy=${rec.correctness}`);
      if (!best || rec.score > best.score) best = rec;
      if (best.score >= minScore) break;
      await sleep(300);
    }
    out.push(best);
    onResult && onResult(best, ji);
    await sleep(300);
  }
  return out;
}

if (process.argv[1] && process.argv[1].endsWith('tts_eval.mjs') && process.argv.length >= 4) {
  const jobs = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  const outFile = process.argv[3];
  const prev = existsSync(outFile) ? JSON.parse(readFileSync(outFile, 'utf8')) : null;
  const keep = prev && prev.results ? Object.fromEntries(prev.results.map(r => [r.id, r])) : {};
  const results = await runJobs(jobs, { keepResults: keep });
  writeFileSync(outFile, JSON.stringify({ results }, null, 1));
  console.log('wrote', outFile, results.length);
}
