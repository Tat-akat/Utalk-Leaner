// Bundle search: node bsearch.mjs <file> <regex> [before=200] [after=400] [max=20] [filterRegexOnContext='-']
import fs from 'node:fs';
const [file, pat, b = '200', a = '400', max = '20', filt = '-'] = process.argv.slice(2);
const t = fs.readFileSync(file, 'utf8');
const re = new RegExp(pat, 'g');
const fr = filt && filt !== '-' ? new RegExp(filt) : null;
let n = 0, shown = 0;
for (const m of t.matchAll(re)) {
  n++;
  const ctx = t.slice(Math.max(0, m.index - +b), m.index + +a);
  if (fr && !fr.test(ctx)) continue;
  if (shown >= +max) continue;
  shown++;
  console.log(`\n--- @${m.index}`);
  console.log(ctx);
}
console.log(`\n[total matches ${n}, shown ${shown}]`);
