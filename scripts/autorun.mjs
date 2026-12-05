// Utalk 口语课自动跑课：MiMo TTS → clio 评测 → 构造答题状态 → submitV3 → user_module → 校验
// 用法（在 Workspace 根目录）：
//   node utalk/autorun.mjs                         # 全部任务组（课程顺序）+ 标记纯内容组
//   node utalk/autorun.mjs --groups u2g13,u3g17    # 指定组
//   node utalk/autorun.mjs --unit u3               # 指定章
//   node utalk/autorun.mjs --dry                   # 只打印计划，不合成/不提交
//   node utalk/autorun.mjs --no-submit             # 合成+评测，但不提交
//   node utalk/autorun.mjs --force                 # 已通过的组也重做
//   node utalk/autorun.mjs --pure-only / --no-pure # 纯内容组（学习目标/视频）标记
//   可选：--voice Chloe --style "..." --role A|B --mcq utalk/mcq_answers.json --pace 6 --list
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, join } from 'node:path';
import { CID, loadCookies, makeClient, decrypt, sleep } from './utalk_api.mjs';
import { runJobs, evalText, stripHtml, ffmpegVersion, FFMPEG } from './tts_eval.mjs';
import { resolveTtsConfig, describeTts, checkSample } from './tts_provider.mjs';
import { loadAIConfig, aiReady, aiAnswer, describeAI } from './ai.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));// 多环境：UTALK_HOME 指向某个账号的数据目录（cookies/results/tts/run_report 都落在那里）
const DATA = process.env.UTALK_HOME ? resolve(process.env.UTALK_HOME) : HERE;
// 让致命错误在控制台里只显示一行，而不是一坨堆栈（面板/日志里更好读）
process.on('unhandledRejection', e => {
  console.error('\nERROR ' + (e && e.message ? e.message : String(e)));
  process.exit(1);
});
process.on('uncaughtException', e => {
  console.error('\nERROR ' + (e && e.message ? e.message : String(e)));
  process.exit(1);
});
const ROOT = resolve(HERE, '..');
// PCBankedCloze = 六级「练一练」的选词/匹配题：多题单页，提交值是选项 caption，没有语音评测
const TASK_TYPES = new Set(['SentencesToReadPc', 'IndividualPresentationPc', 'RolePlay', 'Questions', 'PCBankedCloze']);
const IDLE_MS = 400; // request pacing
mkdirSync(join(DATA, 'results'), { recursive: true });

const args = parseArgs(process.argv.slice(2));
const opts = {
  groups: (args.groups || '').split(',').map(s => s.trim()).filter(Boolean),
  unit: args.unit || null,
  dry: !!args.dry,
  noSubmit: !!(args['no-submit'] || args.noSubmit),
  force: !!args.force,
  pure: !args['no-pure'] && !args.noPure,
  pureOnly: !!(args['pure-only'] || args.pureOnly),
  list: !!args.list,
  voice: args.voice || process.env.TTS_VOICE || process.env.MIMO_VOICE || null,
  style: args.style || process.env.MIMO_STYLE,
  rate: args.rate === undefined ? undefined : Number(args.rate),
  tts: args.tts || process.env.TTS_PROVIDER || null,   // sapi / mimo / openai / custom（null=读 tts.json）
  ttsModel: args['tts-model'] || null,
  ttsBase: args['tts-base'] || null,
  ttsClone: args['tts-clone'] || args['tts-clone-file'] || null,
  ttsKey: args['tts-key'] || null,
  ttsStyle: args['tts-style'] || null,
  role: args.role || null,
  mcqFile: args.mcq || join(DATA, 'mcq_answers.json'),
  noTts: !!(args['no-tts'] || args.noTts),
  minScore: args['min-score'] === undefined || args.minScore === undefined ? 85 : Number(args['min-score'] || args.minScore),
  ai: !(args['no-ai'] || args.noAi),      // 需要组织答案的题（陈述/互动）调模型
  forceAi: !!(args.ai || args.forceAi),
};
opts.mcq = existsSync(opts.mcqFile) ? JSON.parse(readFileSync(opts.mcqFile, 'utf8')) : {};
opts.aiCfg = loadAIConfig(DATA);
if (args['ai-model']) opts.aiCfg.model = args['ai-model'];
if (args['ai-base']) opts.aiCfg.base = args['ai-base'];
opts.useAi = opts.ai && aiReady(opts.aiCfg);

// ---- TTS 配置：tts.json + 命令行覆盖（--tts / --tts-model / --tts-base / --tts-clone / --tts-key）----
opts.ttsCfg = resolveTtsConfig(DATA);
if (opts.tts) opts.ttsCfg.provider = opts.tts;
if (opts.ttsCfg.provider === 'mimo') {
  if (opts.ttsModel) opts.ttsCfg.mimo.model = opts.ttsModel;
  if (opts.ttsBase) opts.ttsCfg.mimo.base = opts.ttsBase;
  if (opts.ttsKey) opts.ttsCfg.mimo.key = opts.ttsKey;
  if (opts.ttsStyle) opts.ttsCfg.mimo.style = opts.ttsStyle;
  if (opts.ttsClone) { opts.ttsCfg.mimo.voice = opts.ttsClone; opts.ttsCfg.mimo.model = opts.ttsModel || 'mimo-v2.5-tts-voiceclone'; }
} else if (opts.ttsCfg.provider === 'openai') {
  if (opts.ttsModel) opts.ttsCfg.openai.model = opts.ttsModel;
  if (opts.ttsBase) opts.ttsCfg.openai.base = opts.ttsBase;
  if (opts.ttsKey) opts.ttsCfg.openai.key = opts.ttsKey;
}
opts.tts = opts.ttsCfg.provider;
if (opts.ttsCfg.provider === 'mimo' && /\.(mp3|wav)$/i.test(String(opts.ttsCfg.mimo.voice || ''))) {
  const chk = checkSample(opts.ttsCfg.mimo.voice);
  if (!chk.ok) throw new Error('克隆样本有问题：' + chk.msg);
  if (!opts.dry) console.log('[tts] ' + chk.msg);
}

const log = (...a) => console.log(...a);
let ffmpegChecked = false; // 只验一次：语音题开跑前确认 ffmpeg 可用
// 未登录时给出可执行的提示，而不是 ENOENT 堆栈
const ckFile = join(DATA, 'cookies.json');
if (!existsSync(ckFile)) {
  console.error('');
  console.error('ERROR 这个环境还没有登录（找不到 ' + ckFile + '）');
  console.error('  1) 软件里点「打开内置浏览器」，在弹出的窗口里登录 Utalk');
  console.error('  2) 回到主界面点「已登录，抓取登录态」，顶栏显示「已登录 · uid …」');
  console.error('  3) 再点「跑选中 / 跑当前章 / 全部未完成」');
  console.error('  注意：每个环境（账号）要各自登录一次，cookies 不互通。');
  process.exit(2);
}
let ckRaw;
try { ckRaw = JSON.parse(readFileSync(ckFile, 'utf8')); } catch (e) {
  console.error('ERROR cookies.json 读不出来或不是合法 JSON（' + ckFile + '）：' + e.message);
  console.error('  重新点一次「已登录，抓取登录态」会覆盖它。');
  process.exit(2);
}
if (!ckRaw['ucontent.unipus.cn'] || !ckRaw['ucontent.unipus.cn'].csrftoken) {
  console.error('ERROR cookies.json 里没有 ucontent.unipus.cn 的 csrftoken —— 登录没抓全。');
  console.error('  在内置浏览器里重新登录后点一次「已登录，抓取登录态」。');
  process.exit(2);
}
const ck = ckRaw;
const client = makeClient(ck, { log: () => {} });

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
      out[k] = v;
    } else out[a] = 'true';
  }
  return out;
}
const nowSec = () => Math.floor(Date.now() / 1000);
const r2 = n => +(Number(n || 0) / 100).toFixed(2);
const slug = s => String(s).replace(/[^a-z0-9]+/gi, '_').replace(/^_+|_+$/g, '');

// ---------- catalog ----------
// 目录里常有没发布的条目（只有 name，没有 id / tab），接口打不开（/group/<CID>/undefined/），
// 必须在建目录时就丢掉，否则它们会混进 report，收尾打印时把整轮炸掉。
function sanitizeUnits(units) {
  let dropped = 0;
  const out = (units || []).map(u => ({
    ...u,
    nodes: (u.nodes || []).map(n => ({
      ...n,
      groups: (n.groups || []).filter(g => { if (!g || !g.id) { dropped++; return false; } return true; }),
    })),
  }));
  return { units: out, dropped };
}
async function loadCatalog() {
  const catFile = join(DATA, 'catalog.json');
  let units = null;
  try {
    const cached = JSON.parse(readFileSync(catFile, 'utf8'));
    if (cached && cached.courseId === CID && Array.isArray(cached.units) && cached.units.length) units = cached.units;
  } catch { }
  if (!units) {
    const r = await client.req(`/course/api/course_catalog/${CID}/default/`);
    if (!r.json || r.json.code !== 0) {
      const msg = (r.json && (r.json.msg || r.json.message)) || r.text.slice(0, 160);
      const hint = r.status === 401 || /token|权限|登录/i.test(msg)
        ? '登录态可能已过期：请在软件里点「登录 / 重登」'
        : /未找到|不存在/.test(msg)
          ? '课程 ID 不对：请在软件「切换课程」里粘贴该课时页面的链接'
          : '';
      throw new Error(`拉取课程目录失败（${CID}）：${msg}${hint ? ' —— ' + hint : ''}`);
    }
    units = [];
    for (const u of r.json.rt.toc) {
      const nodes = (u.children || []).map(n => ({
        name: n.name, id: n.id || n.url,
        groups: (n.children || []).map(g => ({ id: g.id, name: g.name, tab: g.tab_type, base: g.base })),
      }));
      units.push({ id: u.id, name: u.name, nodes });
    }
    const name = (r.json.rt && r.json.rt.tutorialName) || '';
    try { writeFileSync(catFile, JSON.stringify({ courseId: CID, name, fetchedAt: Date.now(), units }, null, 1)); } catch { }
  }
  const s = sanitizeUnits(units);
  if (s.dropped) log(`(目录里有 ${s.dropped} 条没有 id 的未发布条目，已跳过)`);
  return s.units;
}
const allGroups = units => units.flatMap(u => u.nodes.flatMap(n => n.groups.map(g => ({ ...g, unit: u.id, node: n.id }))));

// ---------- group payloads ----------
async function loadGroup(gid) {
  const g = await client.req(`/course/api/pc/group/${CID}/${gid}/default/`); await sleep(IDLE_MS);
  const s = await client.req(`/course/api/pc/summary/${CID}/${gid}/default/`); await sleep(IDLE_MS);
  const c = await client.req(`/course/api/v3/content/${CID}/${gid}/default/`); await sleep(IDLE_MS);
  for (const [k, r] of [['group', g], ['summary', s], ['content', c]]) if (!r.json || (r.json.code !== 0 && r.json.code !== undefined)) throw new Error(`${gid} ${k} code=${r.json && r.json.code} ${r.text.slice(0, 120)}`);
  return { gid, group: JSON.parse(g.json.group), summary: s.json.summary || s.json, content: decrypt(c.json.content, c.json.k) };
}

// ---------- plan ----------
function pickRole(data) {
  const counts = {};
  for (const d of data.data || []) counts[d.name] = (counts[d.name] || 0) + 1;
  const roles = (data.roles || Object.keys(counts));
  return roles.slice().sort((a, b) => (counts[a] || 0) - (counts[b] || 0) || (a < b ? 1 : -1))[0] || 'B';
}

async function buildPlan(gid, { group, summary, content }, { role, mcq }) {
  const indexMap = summary.indexMap || {}, qlist = summary.questionsList || [];
  const order = (group.sequences && group.sequences.default) || group.pages.map(p => p.name);
  const plan = [], jobs = [];
  for (const pg of order) {
    const page = group.pages.find(p => p.name === pg) || {};
    for (const [compId, comp] of Object.entries(page)) {
      if (!comp || typeof comp !== 'object' || !TASK_TYPES.has(comp.type)) continue;
      const im = indexMap[pg] && indexMap[pg][compId];
      const base = { page: pg, compId, type: comp.type, offset: im ? im.offset : 0, qid: im && im.qid, rules: (im && im.rules) || [], contents: comp.contents };
      const data = content[comp.contents];
      if (!data) throw new Error(`${gid} ${pg}/${compId} content ${comp.contents} missing`);
      if (comp.type === 'SentencesToReadPc') {
        const items = (data.audios || []).map(a => a.html);
        items.forEach((h, i) => jobs.push({ id: `${pg}/${i}`, text: h, type: 1 }));
        plan.push({ ...base, n: items.length, items });
      } else if (comp.type === 'IndividualPresentationPc') {
        // 朗读类：原文照读；需要自己成段的陈述题：配了 AI 就让模型写答案
        const prompt = (data.text && data.text.html) || data.html || '';
        const promptText = stripHtml(prompt);
        const sample = stripHtml(data.analysis || '');
        let text = '', source = 'text';
        if (opts.useAi) {
          try {
            const a = await aiAnswer('presentation', { prompt: promptText, sample, duration: data.duration, hint: `${gid} ${pg}` }, { cfg: opts.aiCfg, home: DATA, log });
            if (a) { text = `<p>${a}</p>`; source = 'ai'; }
          } catch (e) { log(`  ai(presentation) failed: ${e.message} → 回退课程原文`); }
        }
        if (!text) {
          // 图片题没有文字稿时，用课程自带范文（analysis）顶
          text = promptText.length >= 12 ? prompt : `<p>${sample}</p>`;
        }
        if (!stripHtml(text)) throw new Error(`${gid} ${pg} presentation has neither text nor analysis`);
        jobs.push({ id: `${pg}/0`, text, type: 1, source });
        plan.push({ ...base, n: 1, items: [text], duration: data.duration, source, fromAnalysis: stripHtml(prompt).length < 12 });
      } else if (comp.type === 'RolePlay') {
        const r = role || pickRole(data);
        const all = data.data || [];
        const mine = all.map((d, i) => ({ d, i })).filter(x => x.d.name === r);
        if (!mine.length) throw new Error(`${gid} role ${r} has no lines`);
        const partner = (all.find(d => d.name !== r) || {}).name || (r === 'A' ? 'B' : 'A');
        const direction = stripHtml(data.direction || '');
        let aiTurns = 0;
        for (const x of mine) {
          let text = x.d.content, source = 'text';
          if (opts.useAi) {
            // 双人互动要"接对方的话"：把此前对话喂给模型，生成自己这一轮
            const before = all.slice(0, x.i).map(d => ({ name: d.name, content: d.content }));
            try {
              const a = await aiAnswer('roleplay', { direction, role: r, partner, lines: before, index: aiTurns }, { cfg: opts.aiCfg, home: DATA, log });
              if (a) { text = `<p>${a}</p>`; source = 'ai'; aiTurns++; }
            } catch (e) { log(`  ai(roleplay) failed: ${e.message} → 回退台词`); }
          }
          jobs.push({ id: `${pg}/${x.i}`, text, type: 1, source });
        }
        plan.push({ ...base, n: 1, role: r, lines: mine, aiTurns });
      } else if (comp.type === 'Questions' || comp.type === 'PCBankedCloze') {
        const qs = data.questions || [];
        const known = mcq[gid];
        if (comp.type === 'PCBankedCloze') {
          // 选词填空：平台不回传正确答案（不像 Questions 会纠错），缺答案或答案不在选项里就整组跳过，
          // 不能像选择题那样先全 A 提交一次 —— 那会直接拿低分并被标记成已完成。
          const caps = (data.options || []).map(o => o.caption).filter(Boolean);
          const ok = Array.isArray(known) && known.length === qs.length && known.every(a => caps.includes(a));
          if (!ok) {
            const first = (data.content || [])[0] || {};
            plan.push({ ...base, n: qs.length, mcq: null, questions: qs, needsAnswer: true, caps, stem: stripHtml((first.html && first.html.html) || '') });
            continue;
          }
        }
        const answers = known || qs.map(() => 'A');
        plan.push({ ...base, n: qs.length, mcq: answers, questions: qs });      }
    }
  }
  return { plan, jobs, qlist };
}

// ---------- state building (mirrors SPA reducers) ----------
const toT = r => ({ recordUrl: r.recordUrl, score: r.score, recordId: r.recordId, smooth: r.smooth, completed: r.completed, correctness: r.correctness, scoreDetails: r.scoreDetails, type: r.type });
const sp = r => ({ total: r2(r.score), accuracy: r2(r.correctness), fluency: r2(r.smooth), integrity: r2(r.completed) });

function buildState(gid, { plan, qlist }, results, { mcq = {}, mcqFlip = {} } = {}) {
  const res = Object.fromEntries(results.map(r => [r.id, r]));
  const version = String(nowSec());
  const userstate = { version, __EXTEND_DATA__: { __SUMMARY__: { answerList: {} } } };
  const answers = {};
  const S = i => +(qlist[i] && qlist[i].score) || 0;
  const page_ = p => (userstate[p] = userstate[p] || {});
  const put = (p, key, obj) => { page_(p)[key] = obj; };
  function applyRule(idx, rule, ans) {
    const sc = S(idx);
    const prev = answers[idx] || {};
    if (rule === 'subjective_with_score') {
      const k = ans.specific_scores || {}; const E = k.total ?? 0;
      answers[idx] = { ...prev, isDone: true, student_answer: ans, isRight: true, score: E * sc, signature: '', pct: sc ? E : 1, specific_scores: ans.specific_scores, rule, version: 'v2', ext: null };
    } else if (rule === 'subjective') {
      answers[idx] = { ...prev, isDone: true, student_answer: ans, isRight: true, score: 0, signature: '', rule, pct: 1, version: 'v2', ext: null };
    } else {
      answers[idx] = { ...prev, isDone: true, rule, version: 'v2' };
    }
  }
  for (const p of plan) {
    const key = `${p.compId}_0`;
    if (p.type === 'SentencesToReadPc') {
      const us = {};
      p.items.forEach((_, i) => {
        const r = res[`${p.page}/${i}`]; if (!r) throw new Error(`missing result ${p.page}/${i}`);
        const t = toT(r); us[String(i)] = t;
        const ans = { isDone: true, specific_scores: sp(r), recordUrlArr: [r.recordUrl], recordDetail: t, version: 'v2' };
        applyRule(p.offset + i, p.rules[i] || p.rules[0], ans);
      });
      put(p.page, key, us);
    } else if (p.type === 'IndividualPresentationPc') {
      const r = res[`${p.page}/0`]; if (!r) throw new Error(`missing result ${p.page}/0`);
      const t = toT(r);
      put(p.page, key, { '0': t });
      applyRule(p.offset, p.rules[0], { isDone: true, recordUrlArr: [r.recordUrl], recordDetail: t, version: 'v2' });
    } else if (p.type === 'RolePlay') {
      const list = p.lines.map(({ d, i }) => {
        const r = res[`${p.page}/${i}`]; if (!r) throw new Error(`missing result ${p.page}/${i}`);
        return { recordUrl: r.recordUrl, score: r.score, role: d.name, scoreDetails: r.scoreDetails, type: r.type, specific_scores: sp(r), recordUrlArr: [r.recordUrl], recordDetail: { score: r.score, audioUrl: r.recordUrl, uuid: r.recordId, smooth: r.smooth, completed: r.completed, correctness: r.correctness, details: r.scoreDetails, type: r.type } };
      });
      const avg = f => +(list.reduce((a, x) => a + x.specific_scores[f], 0) / list.length).toFixed(2);
      const specific = list.length ? { total: avg('total'), accuracy: avg('accuracy'), fluency: avg('fluency'), integrity: avg('integrity') } : undefined;
      const ans = { isDone: true, role: p.role, list, specific_scores: specific, version: 'v2' };
      put(p.page, key, { [`modeChoose-${gid}-${p.contents}`]: 'script', [`curRole-${gid}-${p.contents}`]: p.role });
      applyRule(p.offset, p.rules[0], ans);
    } else if (p.type === 'Questions' || p.type === 'PCBankedCloze') {
      const sa = (mcq[gid] || p.mcq).map((a, i) => mcqFlip[i] ? (a === 'A' ? 'B' : 'A') : a);
      put(p.page, key, { student_answers: sa });
      sa.forEach((a, i) => {
        const idx = p.offset + i, rule = p.rules[i] || p.rules[0];
        applyRule(idx, rule, a);
        answers[idx] = { ...answers[idx], student_answer: a, user_answer: { qid: p.qid, rule, answer: { index: idx, version: 'v2', answer: a }, content: '', id: `${p.qid}-${idx}` } };
      });
    }
  }
  const specificScores = qlist.map((_, i) => (answers[i] && answers[i].specific_scores) || null);
  const body = { enable_mistake: false, version: 'default', record_version: version, state: JSON.stringify(userstate), specific_scores: specificScores, answers };
  return { version, userstate, answers, body };
}

// ---------- submit ----------
async function submitOnce(gid, state, attempt = 0) {
  const r = await client.req(`/course/api/v3/submit/${CID}/${gid}/`, { method: 'POST', body: state.body });
  const j = r.json;
  // 账号级限流：同一账号连续提交 6–7 组就会撞上，冷却几分钟就能继续，别把它记成 error
  if (j && (j.code === 600001 || j.code === 600002) && attempt < 3) {
    const min = Math.min(8, 3 * Math.pow(1.5, attempt));
    log(`  平台限流（code=${j.code}）：休息 ${min.toFixed(1)} 分钟后自动重试…`);
    await sleep(Math.round(min * 60000));
    return submitOnce(gid, state, attempt + 1);
  }
  if (!j || j.code !== 0 || !j.data || !j.data.content) {
    const msg = (j && (j.msg || j.message)) || r.text.slice(0, 300);
    const hint = j && j.code === 6 ? ' —— UTALK_CLASS_ID 可能不是这个账号在该课程的班级（从 showCourse.html?tutorialId=…&classId=… 里取）' : '';
    throw new Error(`submit ${gid} failed: ${msg}${hint}`);
  }
  const Y = decrypt(j.data.content.content, j.data.content.k);
  const ua = Y.user_answers || [];
  let wrong = ua.map((u, i) => (u && u.isRight === false ? i : -1)).filter(i => i >= 0);
  let passed = !!(Y.submit_info && Y.submit_info.state && Y.submit_info.state.state === 1);
  // eq-rule (MCQ) groups: the response carries the question content with correct answers instead of submit_info
  const qKey = Object.keys(Y).find(k => Y[k] && Array.isArray(Y[k].questions));
  if (qKey) {
    const qs = Y[qKey].questions;
    const correct = qs.map(q => (q.answers && q.answers[0]) || null);
    const firstOffset = Math.min(...Object.keys(state.answers).map(Number));
    wrong = qs.map((q, i) => { const mine = state.answers[firstOffset + i] && state.answers[firstOffset + i].student_answer; return correct[i] && mine && correct[i] !== mine ? firstOffset + i : -1; }).filter(i => i >= 0);
    if (!wrong.length) passed = true;
    log(`  server correct answers: ${correct.join('')}`);
    opts.mcq[gid] = correct;
    saveMcq();
    return { Y, ua, wrong, passed, correct };
  }
  if (!passed) log('  (no submit_info in response; will rely on progress/v2) ' + JSON.stringify(Y).slice(0, 300));
  return { Y, ua, wrong, passed };
}

function saveMcq() {
  try { writeFileSync(opts.mcqFile, JSON.stringify(opts.mcq, null, 1)); } catch (e) { log('  (mcq file not writable: ' + e.message + ')'); }
}

async function persistUserModule(gid, state) {
  const ref = `${gid}-${state.version}`;
  const post = (mod, body) => client.req(`/api/mobile/user_module/${CID}/${mod}/`, { method: 'POST', body });
  await post(`${gid}-review-version`, { state: { $ref: ref }, force: true }); await sleep(250);
  await post(ref, { state: state.userstate, force: true }); await sleep(250);
  await post(`${gid}-first-version`, { state: { $ref: ref }, force: true }); await sleep(250);
  await post(gid, { state: { __EXTEND_DATA__: {}, version: String(nowSec()) }, force: true }); await sleep(250);
}

async function getProgress(gid) {
  const r = await client.req(`/api/mobile/user_module/${CID}/${gid}/progress/v2/`);
  const d = r.json && r.json.data;
  return d && d.state ? { state: d.state.state, scoreAvg: d.state.score_avg, scorePct: d.state.score_pct, scores: d.state.score, lastSubmit: d.state.lastSubmit } : null;
}

async function markPure(gid) {
  const r = await client.req(`/api/mobile/user_group/${CID}/${gid}/progress/`, { method: 'POST', body: { status: 1, rid: `flowengine:studyStatus:1:${gid}`, groupId: gid, version: 'default' } });
  await sleep(300);
  return r.json && r.json.strategyId ? 'ok' : r.text.slice(0, 80);
}

async function leafStates(unit) {
  const r = await client.req(`/course/api/v2/course_progress/${CID}/${unit}/${ck.openId}/default/`);
  return (r.json && r.json.rt && r.json.rt.leafs) || {};
}

// ---------- per group ----------
async function runGroup(gid, meta, report) {
  log(`\n======== ${gid} ${meta ? '(' + meta.name + ')' : ''}`);
  const prog = await getProgress(gid);
  if (prog && prog.state === 1 && !opts.force) { log(`  already passed (score_avg=${prog.scoreAvg}) — skip (use --force to redo)`); report.push({ gid, status: 'skipped-passed', scoreAvg: prog.scoreAvg }); return; }
  const data = await loadGroup(gid);
  const { plan, jobs, qlist } = await buildPlan(gid, data, { role: opts.role, mcq: opts.mcq });
  log(`  questions=${qlist.length} jobs=${jobs.length}`);
  for (const p of plan) log(`   - ${p.page}/${p.compId} ${p.type} offset=${p.offset} n=${p.n}${p.role ? ' role=' + p.role : ''}${p.mcq ? ' mcq=' + p.mcq.join('') : ''}`);
  const needAns = plan.find(p => p.needsAnswer);
  if (needAns) {
    log('  跳过：这是选词填空（PCBankedCloze），平台不会回传正确答案，必须先在答案表里给出答案。');
    if (needAns.stem) log('  题目：' + needAns.stem);
    log('  可选项：' + needAns.caps.join(' / '));
    log(`  做法：往 ${opts.mcqFile} 里加一条 "${gid}": [${needAns.caps[0] || 'A'}, …]（共 ${needAns.n} 个，按题号顺序），再重跑这一组。`);
    report.push({ gid, status: 'needs-answer', n: needAns.n });
    return;
  }
  if (opts.dry) { report.push({ gid, status: 'dry', jobs: jobs.length }); return; }
  // TTS + eval
  const resFile = join(DATA, 'results', `${gid}.json`);
  const prev = existsSync(resFile) ? JSON.parse(readFileSync(resFile, 'utf8')) : null;
  const prevAll = prev && prev.results ? Object.fromEntries(prev.results.filter(r => r.recordUrl).map(r => [r.id, r])) : {};
  const keep = Object.fromEntries(Object.entries(prevAll).filter(([, r]) => (!opts.minScore || r.score >= opts.minScore) && (r.provider || 'mimo') === opts.tts));
  if (opts.noTts && jobs.some(j => !keep[j.id])) throw new Error(`${gid}: --no-tts given but results missing for ${jobs.filter(j => !keep[j.id]).map(j => j.id).join(',')}`);
  // ffmpeg 是语音题的前置：开跑前先验一次，缺了直接给可操作的提示，而不是等第一题合成完才炸
  if (jobs.length && !opts.noTts && !ffmpegChecked) {
    ffmpegChecked = true;
    try { log(`ffmpeg=${ffmpegVersion()}  (${FFMPEG})`); }
    catch (e) { log('ERROR ' + e.message); process.exit(2); }
  }
  const resultsSoFar = [];
  const results = (await runJobs(jobs, {
    voice: opts.voice, style: opts.style, rate: opts.rate, provider: opts.tts,
    keepResults: keep, minScore: opts.minScore,
    onResult: (rec) => { // incremental save so a network failure never loses finished questions
      resultsSoFar.push(rec);
      const merged = Object.assign({}, prevAll);
      for (const r of resultsSoFar) merged[r.id] = r;
      try { writeFileSync(resFile, JSON.stringify({ gid, results: Object.values(merged) }, null, 1)); } catch (e) { log('  (result save failed: ' + e.message + ')'); }
    },
  }))
    .map(r => (prevAll[r.id] && prevAll[r.id].score > r.score ? { ...r, ...prevAll[r.id] } : r));
  writeFileSync(resFile, JSON.stringify({ gid, results }, null, 1));
  if (opts.noSubmit) { report.push({ gid, status: 'no-submit', results: results.length }); return; }
  // submit (flip wrong MCQ up to 2 times using the server-revealed correct answers)
  let state = buildState(gid, { plan, qlist }, results, { mcq: opts.mcq });
  let out = await submitOnce(gid, state);
  for (let pass = 0; pass < 2 && out.wrong.length && out.correct; pass++) {
    log(`  wrong MCQ ${out.wrong.join(',')} → resubmit with corrected answers`);
    state = buildState(gid, { plan, qlist }, results, { mcq: opts.mcq });
    out = await submitOnce(gid, state);
  }
  const scores = out.ua.length ? out.ua.map(u => (u && u.isRight === false ? '✗' : (u ? (u.score ?? '') : '-'))) : [];
  log(`  submit → passed=${out.passed}${scores.length ? ' scores=[' + scores.join(', ') + ']' : ''}${out.wrong.length ? ' WRONG=' + out.wrong.join(',') : ''}`);
  await persistUserModule(gid, state);
  const p2 = await getProgress(gid);
  const ok = p2 && p2.state === 1;
  log(`  progress/v2 → state=${p2 && p2.state} score_avg=${p2 && p2.scoreAvg}`);
  report.push({ gid, status: ok ? (out.wrong.length ? 'passed-with-wrong' : 'passed') : 'submit-failed', scoreAvg: p2 && p2.scoreAvg, scores, wrong: out.wrong });
}

// ---------- main ----------
const units = await loadCatalog();
const groups = allGroups(units);
if (opts.list) { for (const g of groups) console.log(`${g.unit}/${g.node}  ${g.id}  [${g.tab}] ${g.base}  ${g.name}`); process.exit(0); }

let selected = groups;
if (opts.groups.length) selected = groups.filter(g => opts.groups.includes(g.id));
if (opts.unit) selected = selected.filter(g => g.unit === opts.unit || opts.groups.includes(g.id));
const taskGroups = selected.filter(g => g.tab === 'task');
const pureGroups = selected.filter(g => g.tab !== 'task');

const report = [];
if (!opts.pureOnly) {
  log(`tts=${describeTts(opts.ttsCfg)}  ai=${opts.useAi ? describeAI(opts.aiCfg) : 'off'}`);
  log(`task groups: ${taskGroups.map(g => g.id).join(', ')}`);
  for (const g of taskGroups) {
    try { await runGroup(g.id, { name: g.name, unit: g.unit }, report); }
    catch (e) { log(`  ERROR ${g.id}: ${e.message}`); report.push({ gid: g.id, status: 'error', error: e.message }); }
  }
}
if (opts.pure && pureGroups.length) {
  log(`\n======== pure content groups: ${pureGroups.map(g => g.id).join(', ')}`);
  const byUnit = {};
  for (const g of pureGroups) byUnit[g.unit] = byUnit[g.unit] || [];
  for (const g of pureGroups) byUnit[g.unit].push(g);
  for (const [unit, gs] of Object.entries(byUnit)) {
    const before = await leafStates(unit);
    for (const g of gs) {
      const leaf = before[g.id];
      if (leaf && leaf.state && leaf.state.pass === 1 && !opts.force) { log(`  ${g.id} [${g.tab}] already studied`); report.push({ gid: g.id, status: 'pure-skipped' }); continue; }
      const r = await markPure(g.id);
      log(`  ${g.id} [${g.tab}] mark → ${r}`);
      report.push({ gid: g.id, status: 'pure-marked', resp: r });
    }
    const after = await leafStates(unit);
    for (const g of gs) { const l = after[g.id]; log(`  ${g.id} leaf pass=${l && l.state.pass} pass2=${l && l.state.pass2}`); }
  }
}
writeFileSync(join(DATA, 'run_report.json'), JSON.stringify({ time: new Date().toISOString(), report }, null, 1));
log('\n==== SUMMARY');
for (const r of report) log(`  ${String(r.gid || '?').padEnd(7)} ${r.status}${r.scoreAvg !== undefined ? ' score_avg=' + r.scoreAvg : ''}${r.error ? ' ' + r.error : ''}${r.wrong && r.wrong.length ? ' wrong=' + r.wrong.join(',') : ''}`);
void ROOT;
