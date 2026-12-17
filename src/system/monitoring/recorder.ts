import { readdir, readFile } from 'node:fs/promises';
import { IS_LINUX, IS_WIN, run } from '../../shared';

/** Programs that stream or record the screen, by the name their process has (lower case, without .exe). */
const PROGRAMS: Record<string, string> = {
  obs: 'OBS', obs32: 'OBS', obs64: 'OBS', 'streamlabs obs': 'Streamlabs', 'streamlabs desktop': 'Streamlabs',
};

/** The names of the processes that could be one of them. Throws when the system does not tell. */
async function candidates(): Promise<string[]> {
  if (IS_LINUX) {
    const ids = (await readdir('/proc')).filter((name) => /^\d+$/.test(name));
    return Promise.all(ids.map((id) => readFile(`/proc/${id}/comm`, 'utf8').catch(() => ''))); // (it may just have ended)
  }
  // Only asking for these names is several times cheaper than listing every process.
  const asked = IS_WIN
    ? ['obs*', 'streamlabs*'].map((name) => run('tasklist.exe', ['/NH', '/FO', 'CSV', '/FI', `IMAGENAME eq ${name}`], { timeoutMs: 10_000 }))
    : [run('ps', ['-axco', 'comm'])];
  const answers = await Promise.all(asked);
  if (answers.some((r) => r.code !== 0)) throw new Error('the running programs could not be listed');
  return answers.flatMap((r) => r.out.split('\n')).map((line) => (IS_WIN ? /^"([^"]+)"/.exec(line)?.[1] ?? '' : line));
}

/** The streaming program that is running, if any. */
export async function findRecorder(): Promise<string | undefined> {
  for (const name of await candidates()) {
    const known = name.trim().toLowerCase().replace(/\.exe$/, '');
    if (Object.hasOwn(PROGRAMS, known)) return PROGRAMS[known];
  }
  return undefined;
}
