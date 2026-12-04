// verify all groups: task groups via progress/v2, pure groups via course_progress leafs
import { loadCookies, makeClient, CID } from './utalk_api.mjs';
import fs from 'node:fs';

const ck = loadCookies();
const client = makeClient(ck);
const catalog = JSON.parse(fs.readFileSync('utalk/catalog.json', 'utf8'));
const toc = catalog.rt.toc;

const rows = [];
for (const unit of toc) {
  const leaves = {};
  const r = await client.req(`/course/api/v2/course_progress/${CID}/${unit.id}/${ck.openId}/default/`);
  Object.assign(leaves, (r.json && r.json.rt && r.json.rt.leafs) || {});
  const micros = (r.json && r.json.rt && r.json.rt.micros) || {};
  for (const node of unit.children || []) {
    for (const g of node.children || []) {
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
for (const r of rows) console.log(`${r.unit}/${r.node} ${r.gid.padEnd(6)} ${r.tab.padEnd(5)} leaf(pass=${r.pass},pass2=${r.pass2}) ${r.tab === 'task' ? `state=${r.state} avg=${r.avg}` : ''}  ${r.name}`);
console.log(`\nTOTAL ${rows.length} groups; not done: ${bad.length}`);
for (const r of bad) console.log('  NOT DONE', r.gid, r.tab, 'leaf=' + r.pass, 'state=' + r.state, r.name);
