// verify all groups: task groups via progress/v2, pure groups via course_progress leafs
import { loadCookies, makeClient, CID } from './utalk_api.mjs';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA = process.env.UTALK_HOME ? resolve(process.env.UTALK_HOME) : HERE;
const ck = loadCookies();
const client = makeClient(ck);
const catFile = [join(DATA, 'catalog.json'), join(HERE, 'catalog.json'), 'utalk/catalog.json'].find(p => fs.existsSync(p));
if (!catFile) {
  console.error('ERROR 找不到 catalog.json（先跑一次 autorun.mjs 让它把目录拉下来）');
  process.exit(2);
}
const catalog = JSON.parse(fs.readFileSync(catFile, 'utf8'));
// 兼容两种结构：autorun.mjs 写出的 {courseId,name,units[]}，以及接口原始的 {rt:{toc}}
const toc = catalog.rt && catalog.rt.toc ? catalog.rt.toc : (catalog.units || []).map(u => ({
  id: u.id,
  children: (u.nodes || []).map(n => ({
    url: n.id, name: n.name,
    children: (n.groups || []).map(g => ({ id: g.id, name: g.name, tab_type: g.tab })),
  })),
}));

const rows = [];
for (const unit of toc) {
  const leaves = {};
  const r = await client.req(`/course/api/v2/course_progress/${CID}/${unit.id}/${ck.openId}/default/`);
  Object.assign(leaves, (r.json && r.json.rt && r.json.rt.leafs) || {});
  const micros = (r.json && r.json.rt && r.json.rt.micros) || {};
  for (const node of unit.children || []) {
    for (const g of node.children || []) {
      if (!g.id) continue; // 未发布条目（只有 name），接口打不开
      const leaf = leaves[g.id];
      const st = leaf && leaf.state;
      let passed = null, avg = null;
      if (g.tab_type === 'task') {
        const p = await client.req(`/api/mobile/user_module/${CID}/${g.id}/progress/v2/`);
        const d = p.json && p.json.data;
        passed = d && d.state ? d.state.state : null;
        avg = d && d.state ? d.state.score_avg : null;
        await new Promise(r2 => setTimeout(r2, 120));
      }
      rows.push({ unit: unit.id, node: node.url, gid: g.id, tab: g.tab_type, name: g.name, pass: st && st.pass, pass2: st && st.pass2, state: passed, avg });
    }
  }
}
const bad = rows.filter(r => (r.tab === 'task' ? r.state !== 1 : r.pass !== 1));
for (const r of rows) console.log(`${r.unit}/${r.node} ${String(r.gid || '?').padEnd(6)} ${String(r.tab || '?').padEnd(5)} leaf(pass=${r.pass},pass2=${r.pass2}) ${r.tab === 'task' ? `state=${r.state} avg=${r.avg}` : ''}  ${r.name}`);
console.log(`\nTOTAL ${rows.length} groups; not done: ${bad.length}`);
for (const r of bad) console.log('  NOT DONE', r.gid, r.tab, 'leaf=' + r.pass, 'state=' + r.state, r.name);
