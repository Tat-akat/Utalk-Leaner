// Evaluate speech audio through Unipus "clio" speech proxy websocket (same protocol as the pc player).
import { CID, loadCookies, makeClient, sleep } from './utalk_api.mjs';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

const APP_KEY = '162787294610001';
const WS_URL = 'wss://speech.unipus.cn/speech/proxy/wss';
export const CORE_TYPES = ['pred.score', 'sent.score', 'word.score', 'sent.choice'];

export async function getSig(req) {
  const r = await req('/course/api/v3/clio/sig');
  if (!r.json || !r.json.sig || !r.json.timestamp) throw new Error('sig failed: ' + r.text.slice(0, 200));
  return r.json;
}

/**
 * pcm: Buffer of raw PCM16LE 16kHz mono.
 * type: 0 paragraph (pred.score), 1 sentence (sent.score), 2 word, 3 choice
 * Returns parsed final message (finalResult...) or throws on {code,msg}.
 */
export function evalPCM(pcm, { text, type = 1, userId, sig, timestamp, pace = 1, frame = 640, log = console.log, timeout } = {}) {
  const coreType = CORE_TYPES[type] || 'sent.score';
  // long paragraphs (60-120 s of audio) take the server much longer than 90 s to score
  const audioSec = pcm.length / 32000;
  const deadline = timeout || Math.max(90_000, Math.round(audioSec * pace * 1000 + 90_000));
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS_URL, { headers: { Origin: 'https://ucontent.unipus.cn' } });
    ws.binaryType = 'arraybuffer';
    let done = false;
    const finish = (fn, v) => { if (done) return; done = true; try { ws.close(); } catch {} fn(v); };
    const timer = setTimeout(() => finish(reject, new Error('clio timeout')), deadline);
    ws.addEventListener('error', (e) => finish(reject, new Error('ws error ' + (e && e.message || ''))));
    ws.addEventListener('close', () => finish(reject, new Error('ws closed before result')));
    ws.addEventListener('message', (ev) => {
      const s = typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8');
      let j; try { j = JSON.parse(s); } catch { log('non-json msg', s.slice(0, 200)); return; }
      if (j.code) { finish(reject, new Error(`clio error code=${j.code} msg=${j.msg}`)); return; }
      if (j.finalResult !== undefined || j.result !== undefined) { clearTimeout(timer); finish(resolve, j); }
      else log('msg', s.slice(0, 200));
    });
    ws.addEventListener('open', async () => {
      try {
        const tokenId = randomUUID();
        const app = { sdk: { version: 16777216, source: 4, protocol: 'websocket' }, app: { applicationId: APP_KEY, sig, timestamp, userId, alg: 'sha1' } };
        const req = { tokenId, audio: { audioType: 'wav', channel: 1, sampleRate: '16000', sampleBytes: 2 }, request: { apiName: coreType, transcript: text, userId, sig } };
        ws.send(JSON.stringify(app));
        ws.send(JSON.stringify(req));
        const t0 = Date.now();
        for (let off = 0; off < pcm.length; off += frame) {
          const chunk = pcm.subarray(off, Math.min(off + frame, pcm.length));
          ws.send(new Uint8Array(chunk));   // copy → ArrayBuffer-backed
          if (pace > 0) await sleep(Math.round(frame / 32 / pace)); // 640 B = 20 ms @16k s16
        }
        ws.send(JSON.stringify({ stop: true }));
        log(`[clio] sent ${(pcm.length / 32000).toFixed(2)}s audio in ${((Date.now() - t0) / 1000).toFixed(1)}s, waiting score...`);
      } catch (e) { finish(reject, e); }
    });
  });
}

// CLI: node clio_eval.mjs <pcm16k file> "<text>" [type]
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())) {
  const [file, text, typeArg] = process.argv.slice(2);
  const ck = loadCookies();
  const { req } = makeClient(ck);
  const { sig, timestamp } = await getSig(req);
  console.log('sig ok', sig.slice(0, 8), timestamp);
  const pcm = readFileSync(file);
  const t0 = Date.now();
  const res = await evalPCM(pcm, { text, type: Number(typeArg || 1), userId: ck.userId, sig, timestamp, pace: Number(process.env.PACE || 1) });
  console.log('elapsed', Date.now() - t0, 'ms');
  console.log(JSON.stringify(res, null, 1).slice(0, 4000));
}
