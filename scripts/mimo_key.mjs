// Resolve the MiMo (xiaomi) API key without ever printing it.
import fs from 'node:fs';

export function mimoKey() {
  if (process.env.XIAOMI_API_KEY) return process.env.XIAOMI_API_KEY.trim();
  const cred = 'C:\\Users\\Administrator\\.dsh\\.credentials.yaml';
  if (fs.existsSync(cred)) {
    const m = fs.readFileSync(cred, 'utf8').match(/^\s*XIAOMI_API_KEY:\s*(\S+)/m);
    if (m) return m[1];
  }
  throw new Error('XIAOMI_API_KEY not found (env or ' + cred + ')');
}
