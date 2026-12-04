// summarize utalk autorun log per group (handles UTF-16LE logs written by PowerShell `*>`)
import fs from 'node:fs';
const file = process.argv[2] || 'utalk/autorun_full.log';
const buf = fs.readFileSync(file);
const text = (buf[0] === 0xff && buf[1] === 0xfe) || buf[1] === 0 ? buf.toString('utf16le') : buf.toString('utf8');
const L = text.split(/\r?\n/);
let g = '';
for (const l of L) {
  if (l.includes('========')) g = l.replace(/=/g, '').trim();
  if (l.includes('progress/v2') || l.includes('ERROR ') || l.includes('submit →')) console.log(g.padEnd(16), l.trim().slice(0, 120));
}
