import { appId, asioId, audioKind, DEFAULT_OUTPUT, IS_LINUX, IS_MAC, outputId, run, type AudioKind } from '../../shared';
import { listAudioDevices } from './devices';
import { hasTap, pulseStreams, TAP } from './feeds';

/** Something sound can be taken from. */
export interface AudioChoice {
  /** See shared/audioSource.ts. */
  id: string;
  kind: AudioKind;
  name: string;
  /** Playing right now (a program), or the default one (an output). */
  active?: boolean;
}

/** On Linux what an output plays is a source too, "Monitor of Speakers [alsa_output.x.monitor]": as an output. */
export function monitorAsOutput(device: string): string | undefined {
  const m = IS_LINUX ? /^(?:Monitor of )?(.*) \[([^\[\]]+)\.monitor\]$/.exec(device) : null;
  return m ? outputId(m[2], m[1]) : undefined;
}

/** Outputs, programs that play sound, and ASIO drivers (everything but input devices). */
export async function listPlayed(): Promise<AudioChoice[]> {
  const out: AudioChoice[] = [];
  if (IS_LINUX) {
    const apps = new Map<string, AudioChoice>();
    for (const s of await pulseStreams()) {
      if (s.program === 'ffplay') continue; // the app's own sounds
      apps.set(s.program, { id: appId(s.program, s.name), kind: 'app', name: s.name, active: s.playing || !!apps.get(s.program)?.active });
    }
    return [...apps.values()];
  }
  if (!hasTap()) return out;
  for (const line of (await run(TAP, ['list'], { timeoutMs: 10_000 })).out.split(/\r?\n/)) {
    if (!line) continue;
    try {
      const { kind, id, name, active } = JSON.parse(line) as { kind: AudioKind; id: string; name: string; active: boolean };
      out.push({ kind, name, active, id: kind === 'output' ? outputId(id, name) : kind === 'app' ? appId(id, name) : asioId(id, 0, 1) });
    } catch {
      // not one of its lines
    }
  }
  return out;
}

/** Everything there is to capture, in the order it is shown. Rejects when ffmpeg is missing. */
export async function listAudioSources(): Promise<AudioChoice[]> {
  const [played, inputs] = await Promise.all([listPlayed(), listAudioDevices()]);
  const all = [...inputs.map((name): AudioChoice => {
    const id = monitorAsOutput(name) ?? name;
    return { id, kind: audioKind(id), name: id === name ? name : name.replace(/^Monitor of /, '').replace(/ \[[^\]]*\]$/, '') };
  }), ...played];
  if (all.some((s) => s.kind === 'output')) all.push({ id: DEFAULT_OUTPUT, kind: 'output', name: IS_MAC ? 'Everything that plays' : 'Default output' });
  return sortSources(all);
}

const ORDER: AudioKind[] = ['input', 'output', 'app', 'asio', 'mixer'];
export function sortSources(list: AudioChoice[]): AudioChoice[] {
  const first = (s: AudioChoice) => (s.id === DEFAULT_OUTPUT ? 0 : 1);
  return [...list].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || first(a) - first(b) || (a.kind === 'app' ? a.name.localeCompare(b.name) : 0));
}
