// Windows built-in speech synthesis (SAPI / System.Speech) → 16 kHz mono 16-bit WAV.
// No network, no API key: uses the voices installed in Windows (en-US: Zira / David, zh-CN: Huihui).
import { writeFileSync, readFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const PS = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

/** list installed SAPI voices: [{name, culture, gender}] */
export function listVoices() {
  const ps1 = join(tmpdir(), `sapi-voices-${process.pid}.ps1`);
  writeFileSync(ps1, "Add-Type -AssemblyName System.Speech;$s=New-Object System.Speech.Synthesis.SpeechSynthesizer;$s.GetInstalledVoices()|%{ $_.VoiceInfo.Name + '|' + $_.VoiceInfo.Culture + '|' + $_.VoiceInfo.Gender };$s.Dispose()");
  try {
    const out = execFileSync(PS, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1], { encoding: 'utf8' });
    return out.split(/\r?\n/).filter(Boolean).map(l => { const [name, culture, gender] = l.split('|'); return { name, culture, gender }; });
  } finally { try { rmSync(ps1, { force: true }); } catch { } }
}

/**
 * synthesize `text` to a 16k mono 16-bit WAV, returns the WAV bytes.
 * @param {string} text
 * @param {{voice?:string, rate?:number, keepWav?:string}} opts  rate: -10..10 (0 = normal)
 */
export function sapiWav(text, { voice = 'Microsoft Zira Desktop', rate = 0, keepWav = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'sapi-'));
  const wav = keepWav || join(dir, 'out.wav');
  const ps1 = join(dir, 'synth.ps1');
  const b64 = Buffer.from(text, 'utf8').toString('base64');
  const esc = s => String(s).replace(/'/g, "''");
  writeFileSync(ps1, [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Speech',
    `$text = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}'))`,
    '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
    `$s.Rate = ${Number(rate) || 0}`,
    `try { $s.SelectVoice('${esc(voice)}') } catch { }`,
    '$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)',
    `$s.SetOutputToWaveFile('${esc(wav)}', $fmt)`,
    '$s.Speak($text)',
    '$s.Dispose()',
    '',
  ].join('\r\n'), 'utf8');
  try {
    execFileSync(PS, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1], { stdio: ['ignore', 'pipe', 'pipe'] });
    if (!existsSync(wav)) throw new Error('sapi produced no wav');
    return readFileSync(wav);
  } finally { try { rmSync(dir, { recursive: true, force: true }); } catch { } }
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}`) {
  const argv = process.argv.slice(2);
  if (argv[0] === '--list' || argv[0] === '-l') {
    for (const v of listVoices()) console.log(`${v.name}  (${v.culture}, ${v.gender})`);
    process.exit(0);
  }
  const [text = 'Good morning. My name is Wang Hua.', voice = 'Microsoft Zira Desktop', rate = '0'] = argv;
  console.log('voices:', listVoices().map(v => v.name).join(' / '));
  const b = sapiWav(text, { voice, rate: Number(rate) || 0, keepWav: 'utalk/tts/sapi_cli.wav' });
  console.log('wav bytes', b.length, 'seconds', ((b.length - 44) / 32000).toFixed(2), 'voice', voice, 'rate', rate);
}
