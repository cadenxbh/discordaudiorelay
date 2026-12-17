import { arch, cpus, homedir, release, totalmem, userInfo, version } from 'node:os';
import { snapshot, type Config } from '../../settings';
import { audioLogName, FFMPEG, PACKAGED, recentLog, run, withoutWindows } from '../../shared';
import { VERSION } from '../updates/update';

/** Log sources worth sharing. Discord's own traffic, songs and account details stay out. */
const SCOPES = new Set(['app', 'audio', 'auth', 'camera', 'capture', 'console', 'crash', 'gateway', 'golive', 'relay', 'rest', 'sound', 'ui', 'usage', 'video', 'voice']);
const MAX_ENTRIES = 80;
const MAX_LINES = 12; // of one entry (a crash has several)
const MAX_WIDTH = 240;

/** What is left of one log entry (its first line may be followed by more), or undefined to leave it out. */
function cleaned(entry: string): string | undefined {
  const m = /^(\S+) \[([\w-]+)\] ([^]*)$/.exec(entry);
  if (!m || !SCOPES.has(m[2])) return undefined;
  const [, at, scope] = m;
  let text = m[3];
  if (scope === 'rest') {
    // Only failed requests, without their contents.
    text = /^#\d+ <- (?:[45]\d\d [^\n]*? in \d+ ms|network error[^\n]*)/.exec(text)?.[0] ?? '';
    if (!text) return undefined;
  }
  if (scope === 'gateway' && /^(<-|->)/.test(text)) return undefined;
  if (scope === 'golive' && /^(<<|>>|frame shape)/.test(text)) return undefined;
  text = text
    .replace(/^(using account|token belongs to|sign out|opened) .*/, '$1 [removed]')
    .replace(/^(preset \w+: ).*/, '$1[removed]')
    .replace(/(password login for|SMS code sent to) \S+/, '$1 [removed]')
    .replace(/(Connected to|Joining|[Rr]ejoining|Could not rejoin) .*/, '$1 [removed]');
  if (scope === 'voice' || scope === 'relay' || / stream in "/.test(text)) text = text.replace(/"[^"\n]*"/g, '"[removed]"');
  const lines = text.split('\n');
  const shown = lines.slice(0, MAX_LINES).map((l) => (l.length > MAX_WIDTH ? `${l.slice(0, MAX_WIDTH)}…` : l));
  if (lines.length > MAX_LINES) shown.push(`  (${lines.length - MAX_LINES} more lines)`);
  return `${at.slice(11, 19)} [${scope}] ${shown.join('\n')}`;
}

/** Takes out what could still identify someone: ids, addresses, the user's folder, and the given names. */
function scrub(text: string, names: string[]): string {
  text = text.replaceAll(homedir(), '~').replaceAll(homedir().replaceAll('\\', '/'), '~').replaceAll(homedir().replaceAll('\\', '\\\\'), '~');
  // Longest first, so a name inside another one does not leave the rest of it behind.
  for (const n of [...new Set(names)].filter((x) => x.length > 2).sort((a, b) => b.length - a.length)) {
    const word = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    text = text.replace(new RegExp(`(?<![\\p{L}\\p{N}])${word}(?![\\p{L}\\p{N}])`, 'giu'), '[name]');
  }
  return text
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]')
    .replace(/\b\d{17,20}\b/g, '[id]')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[address]');
}

export interface ReportInfo {
  cfg: Config;
  /** The latest health numbers, if any. */
  health?: object;
  /** The GPU renderer, or why there is none. */
  gpu: string;
  /** One line on what the app is doing (in a call, streaming). */
  state: string;
  /** Names to take out wherever they appear: accounts, servers, channels. */
  names: string[];
}

/** A description of this copy of the app for a bug report, with secrets and names removed. */
export async function problemReport(i: ReportInfo): Promise<string> {
  const ffmpeg = await run(FFMPEG, ['-hide_banner', '-version']);
  const { layout: _l, paneSizes: _p, ...settings } = withoutWindows(snapshot(i.cfg));
  const { privacyCode: _c, ...health } = (i.health ?? {}) as Record<string, unknown>;
  // Which programs are relayed stays out, and so do the names given to strips.
  if (settings.device) settings.device = audioLogName(settings.device);
  if (settings.mixer) settings.mixer = { strips: settings.mixer.strips.map((s) => ({ ...s, name: '', source: audioLogName(s.source) })) };
  // A custom status, the apps seen playing and the saved call are nobody else's business.
  const more = { theme: i.cfg.theme, captureBufferMs: i.cfg.captureBufferMs, encoderBlockMs: i.cfg.encoderBlockMs,
    nowPlaying: { enabled: i.cfg.nowPlaying.enabled, whitelist: i.cfg.nowPlaying.whitelist } };
  const log = recentLog().split(/\n(?=\d{4}-\d\d-\d\dT[\d:.]+Z \[)/).map((e) => cleaned(e.trimEnd())).filter((e) => e !== undefined);
  const out = [
    `Discord Audio Relay ${VERSION} (${PACKAGED ? 'download' : 'from source'})`,
    `System: ${process.platform} ${arch()}, ${version()} ${release()}`,
    `CPU: ${cpus()[0]?.model.trim() ?? 'unknown'} (${cpus().length} threads), ${Math.round(totalmem() / 2 ** 30)} GB memory`,
    `Graphics: ${i.gpu}`,
    `ffmpeg: ${ffmpeg.code === 0 ? ffmpeg.out.split('\n')[0].trim().slice(0, 120) : 'could not be run'}`,
    `State: ${i.state}, running for ${Math.round(process.uptime() / 60)} min`,
    '', 'Health:', JSON.stringify(health),
    '', 'Settings:', ...Object.entries({ ...settings, ...more }).map(([k, v]) => `  ${k}: ${JSON.stringify(v)}`),
    '', `Log (last ${Math.min(MAX_ENTRIES, log.length)} entries, UTC):`, ...log.slice(-MAX_ENTRIES),
  ].join('\n');
  let user: string[] = [];
  try {
    user = [userInfo().username];
  } catch {
    // no name for this user id (some containers)
  }
  return scrub(out, [...i.names, ...user]);
}
