import { join } from 'node:path';
import { SHARE_ENV, Worker, type MessagePort, type Transferable } from 'node:worker_threads';
import { log, writeLogLine } from '../../shared';
import type { FrameOverlay } from '../../video';
import type { FromStudio, OutputCall, OutputEvent, ShowEvent, Still, ToStudio } from './studioProtocol';

/** The main thread's hold on one of the pictures going out. */
export interface OutputLink {
  call(c: OutputCall): void;
  /** Stops it. Nothing it still says after this is heard. */
  stop(): void;
  grab(): Promise<Still | undefined>;
}

/**
 * The studio thread (see studioWorker.ts), from the main thread's side: passes on what is wanted, and
 * hands what comes back to whoever it is for.
 */
export class Studio {
  private readonly worker: Worker;
  private readonly shows = new Map<number, (e: ShowEvent) => void>();
  private readonly outputs = new Map<string, (run: number | undefined, e: OutputEvent) => void>();
  /** Programs the thread started (killed from here if the app exits abruptly). */
  private readonly pids = new Set<number>();
  private gone = false;
  /** Why nothing works any more, once the thread has died. */
  private dead?: string;
  private nextId = 1;

  constructor() {
    // One environment: an ffmpeg installed while the app runs is then found there too (system/dependencies/dependencies.ts).
    this.worker = new Worker(join(__dirname, 'studioWorker.js'), { env: SHARE_ENV });
    this.worker.on('message', (m: FromStudio) => this.onMessage(m));
    this.worker.on('error', (e) => log('crash', 'studio thread error:', e));
    this.worker.on('exit', (code) => {
      if (!this.gone) this.lost(code);
    });
  }

  /** The Light Show (id 0) or a preview of one: gets its events. */
  show(id: number, on: (e: ShowEvent) => void): void {
    this.shows.set(id, on);
  }

  /** One of the pictures going out, by name. `follows`: it only looks on, and never changes what others are sent. */
  output(name: string, follows: boolean, on: (e: OutputEvent) => void): OutputLink {
    let run = 1;
    const stills = new Map<number, (s: Still | undefined) => void>();
    this.outputs.set(name, (of, e) => {
      if (e.e === 'still') {
        stills.get(e.id)?.(e.still);
        stills.delete(e.id);
      } else if (of === run || of === undefined) {
        on(e);
      }
    });
    const call = (c: OutputCall) => {
      const { dead } = this;
      if (!dead) return this.post({ t: 'output', name, follows, run, call: c });
      if (c.do === 'set') setImmediate(() => on({ e: 'error', message: dead }));
      if (c.do === 'grab') setImmediate(() => stills.get(c.id)?.(undefined));
    };
    return {
      call,
      stop: () => {
        run++;
        call({ do: 'stop' });
      },
      grab: () => new Promise((resolve) => {
        const id = this.nextId++;
        stills.set(id, resolve);
        call({ do: 'grab', id });
      }),
    };
  }

  /** Sends an output's encoded frames here instead of through the main thread. */
  sendFramesTo(name: string, port: MessagePort): void {
    this.post({ t: 'framesPort', name, port }, [port]);
  }

  post(m: ToStudio, transfer: readonly Transferable[] = []): void {
    if (!this.gone) return this.worker.postMessage(m, transfer);
    const { dead } = this;
    if (dead && m.t === 'places' && m.places.length) setImmediate(() => this.shows.get(m.show)?.({ e: 'failed', why: dead }));
  }

  /** At process exit: kills the programs it started and the thread (nothing async left). */
  killNow(): void {
    this.gone = true;
    for (const pid of this.pids) {
      try {
        process.kill(pid);
      } catch {
        // already gone
      }
    }
    this.pids.clear();
    void this.worker.terminate();
  }

  /** The thread has died: everything on it has stopped. */
  private lost(code: number): void {
    log('crash', `studio thread exited (code ${code})`);
    this.gone = true;
    const why = this.dead = 'the picture thread stopped (see latest.log); restart the app';
    for (const on of this.shows.values()) on({ e: 'failed', why });
    for (const on of this.outputs.values()) on(undefined, { e: 'error', message: why });
  }

  private onMessage(m: FromStudio): void {
    switch (m.t) {
      case 'show':
        return this.shows.get(m.show)?.(m.event);
      case 'output':
        return this.outputs.get(m.name)?.(m.run, m.event);
      case 'log':
        return writeLogLine(m.line);
      case 'pid':
        if (m.alive) this.pids.add(m.pid);
        else this.pids.delete(m.pid);
    }
  }
}

const shared = new WeakMap<Uint8Array, Uint8Array>();

/** Layers with their pictures in shared memory: copied once each, however many times they are sent. */
export function shareLayers(layers: FrameOverlay[]): FrameOverlay[] {
  return layers.map((l) => {
    let data = shared.get(l.data);
    if (!data) {
      data = new Uint8Array(new SharedArrayBuffer(l.data.length));
      data.set(l.data);
      shared.set(l.data, data);
    }
    return { ...l, data };
  });
}
