// AI 兜底答题：只有"需要自己组织答案"的题（个人陈述、双人互动）才调模型；
// 朗读类（句子/短文/台词）一律直接读原文，不花 token。
//
// 配置来源（优先级从高到低）：
//   1. 环境变量 AUTOUTALK_AI_KEY / AUTOUTALK_AI_BASE / AUTOUTALK_AI_MODEL
//   2. <UTALK_HOME>/ai.json（每个环境可不同）
//   3. utalk/ai.json（全局），或 .credentials.yaml 里的同名 key
// 文件形如：{ "base": "https://api.openai.com/v1", "key": "sk-...", "model": "gpt-4o-mini" }
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

const readJson = (p) => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };

export function loadAIConfig(home = process.env.UTALK_HOME || HERE) {
  const file = readJson(join(home, 'ai.json')) || readJson(join(HERE, 'ai.json')) || {};
  const cfg = {
    base: process.env.AUTOUTALK_AI_BASE || file.base || '',
    key: process.env.AUTOUTALK_AI_KEY || file.key || '',
    model: process.env.AUTOUTALK_AI_MODEL || file.model || '',
    header: (file.header || 'authorization').toLowerCase(),
    temperature: Number(file.temperature ?? 0.7),
    maxTokens: Number(file.maxTokens ?? 500),
  };
  if (!cfg.key && cfg.base) {
    // 只给了接口地址、没给 key 时，退回到本机 DSH 凭据里的通用 key
    try {
      const cred = readFileSync(join(process.env.USERPROFILE || '', '.dsh', '.credentials.yaml'), 'utf8');
      const m = cred.match(/^\s*(?:OPENAI_API_KEY|AUTOUTALK_AI_KEY|ZAI_CODING_CN_API_KEY):\s*(\S+)/m);
      if (m) cfg.key = m[1];
    } catch {}
  }
  return cfg;
}

export const aiReady = (cfg) => !!(cfg && cfg.key && cfg.base && cfg.model);

function endpoint(base) {
  // 与 OpenAI SDK 的 base_url 约定一致：base 里已包含版本段（/v1、/v4、/coding/paas/v4…）
  const b = String(base).replace(/\/+$/, '');
  if (/\/chat\/completions$/.test(b)) return b;
  return b + '/chat/completions';
}

export async function chat(cfg, messages, { maxTokens, temperature } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (cfg.header === 'api-key') headers['api-key'] = cfg.key;
  else if (cfg.header === 'x-api-key') headers['x-api-key'] = cfg.key;
  else headers['Authorization'] = 'Bearer ' + cfg.key;
  const body = {
    model: cfg.model,
    messages,
    temperature: temperature ?? cfg.temperature,
    max_tokens: maxTokens ?? cfg.maxTokens,
  };
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 60_000);
  try {
    const r = await fetch(endpoint(cfg.base), { method: 'POST', headers, body: JSON.stringify(body), signal: ctl.signal });
    const text = await r.text();
    if (!r.ok) throw new Error(`AI ${r.status}: ${text.slice(0, 200)}`);
    const j = JSON.parse(text);
    const msg = j.choices && j.choices[0] && (j.choices[0].message || j.choices[0].delta);
    return String((msg && msg.content) || '').trim();
  } finally { clearTimeout(t); }
}

const clean = (s) => String(s || '')
  .replace(/^```[a-z]*\n?|```$/g, '')
  .replace(/^\s*(Answer|Response|回答)[:：]\s*/i, '')
  .replace(/^["'“”]|["'“”]$/g, '')
  .replace(/\s+/g, ' ')
  .trim();

const SYS_PRESENTATION = `You are a Chinese college student taking the CET-SET4 (Band 4) spoken English test, Task 3 "Individual Presentation".
Rules: speak in first person, natural spoken English at B1-B2 level, 90-120 words, no markdown, no headings, no stage directions.
Start directly with the answer; do not repeat the question.`;

const SYS_ROLEPLAY = `You are a Chinese college student taking the CET-SET4 (Band 4) spoken English test, Task 4 "Pair Work".
You must say ONLY your own lines, one short natural turn at a time (8-25 words each), reacting to what the partner just said.
Use first person, contractions are fine, no markdown, no explanations, no stage directions, no speaker labels.`;

/** 生成一条口语答案。kind: 'presentation' | 'roleplay' */
export async function aiAnswer(kind, ctx, { cfg, home = process.env.UTALK_HOME || HERE, log = () => {}, useCache = true } = {}) {
  const prompt = kind === 'roleplay' ? roleplayPrompt(ctx) : presentationPrompt(ctx);
  const key = createHash('sha1').update(kind + '|' + prompt).digest('hex').slice(0, 16);
  const cacheFile = join(home, 'ai_cache.json');
  const cache = (useCache && readJson(cacheFile)) || {};
  if (cache[key] && cache[key].text) { log(`  ai: cache hit ${kind} ${key}`); return cache[key].text; }
  const out = await chat(cfg, [
    { role: 'system', content: kind === 'roleplay' ? SYS_ROLEPLAY : SYS_PRESENTATION },
    { role: 'user', content: prompt },
  ], { maxTokens: kind === 'roleplay' ? 120 : 400 });
  const text = clean(out);
  if (!text) throw new Error('AI 返回空内容');
  if (useCache) {
    cache[key] = { kind, model: cfg.model, text, at: new Date().toISOString() };
    try { writeFileSync(cacheFile, JSON.stringify(cache, null, 1)); } catch {}
  }
  log(`  ai: ${kind} ${text.split(/\s+/).length} words via ${cfg.model}`);
  return text;
}

function presentationPrompt(ctx) {
  const q = clean(ctx.prompt).slice(0, 1200);
  const sample = clean(ctx.sample).slice(0, 600);
  const secs = ctx.duration || 45;
  return [
    `Exam instruction: ${q || '(none)'}`,
    sample ? `The course's model answer (use its ideas, do not copy it word for word): ${sample}` : '',
    `Produce one ${secs}-second spoken answer on this prompt.`,
    ctx.hint ? `Extra context: ${clean(ctx.hint)}` : '',
  ].filter(Boolean).join('\n');
}

function roleplayPrompt(ctx) {
  const lines = (ctx.lines || []).map((l) => `${l.name || l.speaker}: ${clean(l.content)}`).join('\n');
  return [
    ctx.direction ? `Task: ${clean(ctx.direction)}` : '',
    `Your role: ${ctx.role}. Your partner is ${ctx.partner}.`,
    `Conversation so far:\n${lines}`,
    ctx.index != null ? `Write your next turn (#${ctx.index + 1}) only.` : 'Write your next turn only.',
  ].filter(Boolean).join('\n');
}

export function describeAI(cfg) {
  return aiReady(cfg) ? `${cfg.model} @ ${cfg.base}` : '未配置（朗读类不受影响）';
}
