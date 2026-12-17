/**
 * The studio: everything that makes pictures, on a thread of its own. The Light Show (the OpenGL
 * context lives here), the cameras, screens and windows, the transitions and overlays, and the video encoders all run
 * here, so a busy window can't hold up the video, and drawing can't hold up the window.
 *
 * The main thread says what is wanted and gets finished pictures back in shared memory, at the size
 * of the place that shows them. See Studio for the other side.
 */
import { parentPort, type MessagePort } from 'node:worker_threads';
import { onChildProcess } from '../../audio';
import { setLogSink } from '../../shared';
import { knowScreens, PictureMaker, VideoSources } from '../../video';
import { LightShow, loadNative } from '../lightShow/lightShow';
import type { FromStudio, OutputEvent, ShowEvent, ToStudio } from './studioProtocol';

const port = parentPort!;
const post = (m: FromStudio, transfer: ArrayBuffer[] = []) => port.postMessage(m, transfer);

setLogSink((line) => post({ t: 'log', line }));
onChildProcess((pid, alive) => post({ t: 'pid', pid, alive }));

const { gl } = loadNative();
const shows = new Map<number, LightShow>();
const makers = new Map<string, { maker: PictureMaker; run: number }>();
const framePorts = new Map<string, MessagePort>();

function showOf(id: number): LightShow {
  let show = shows.get(id);
  if (!show) {
    const tell = (event: ShowEvent) => post({ t: 'show', show: id, event });
    show = new LightShow(gl, {
      started: (renderer) => tell({ e: 'started', renderer }),
      failed: (why) => tell({ e: 'failed', why }),
      effects: (names) => tell({ e: 'effects', names }),
      frame: (place, pixels, seq) => tell({ e: 'frame', place, pixels, seq }),
    });
    shows.set(id, show);
  }
  return show;
}

const sources = new VideoSources({
  setOutput: (o) => {
    const ok = showOf(0).setOutput(o);
    post({ t: 'show', show: 0, event: { e: 'sent', on: !!o && ok } });
    return ok;
  },
});

function makerOf(name: string, follows: boolean) {
  let m = makers.get(name);
  if (!m) {
    const tell = (event: OutputEvent, transfer?: ArrayBuffer[]) => post({ t: 'output', name, run: m!.run, event }, transfer);
    const maker = new PictureMaker(name, follows, sources, () => !!gl, {
      frame: (buffer, atMs) => {
        const au = new Uint8Array(buffer); // a copy of its own: the buffer may be part of a bigger one
        const at = performance.timeOrigin + atMs;
        const to = framePorts.get(name);
        if (to) to.postMessage({ au, at }, [au.buffer]);
        else tell({ e: 'frame', au, at }, [au.buffer]);
      },
      size: (size) => tell({ e: 'size', size }),
      shape: (part) => tell({ e: 'shape', part }),
      encoder: (encoder, kbps) => tell({ e: 'encoder', name: encoder, kbps }),
      tap: (pixels, width, height) => tell({ e: 'tap', pixels, width, height }),
      error: (message) => tell({ e: 'error', message }),
      note: (message) => tell({ e: 'note', message }),
      switched: (ms) => tell({ e: 'switched', ms }),
    });
    m = { maker, run: 0 };
    makers.set(name, m);
  }
  return m;
}

function onOutput({ name, follows, run, call }: Extract<ToStudio, { t: 'output' }>): void {
  const m = makerOf(name, follows);
  const { maker } = m;
  m.run = run;
  switch (call.do) {
    case 'set': return maker.set(call.format, call.choice);
    case 'send': return maker.send();
    case 'stop': return maker.stop();
    case 'keyframe': return maker.keyframe();
    case 'feedback': return maker.feedback(call.estimate, call.loss);
    case 'layers': return maker.setLayers(call.layers, call.visualsOnly);
    case 'tap': return maker.setTap(call.size);
    case 'tapTaken': return maker.tapTaken();
    case 'grab': {
      const still = maker.grab();
      post({ t: 'output', name, run, event: { e: 'still', id: call.id, still } }, still ? [still.frame.buffer as ArrayBuffer] : []);
    }
  }
}

port.on('message', (m: ToStudio) => {
  switch (m.t) {
    case 'configure': return showOf(m.show).configure(m.settings);
    case 'play': return showOf(m.show).play(m.layer, m.effect);
    case 'audio': return showOf(m.show).push(m.frame, m.dt);
    case 'places': return showOf(m.show).show(m.places);
    case 'taken': return showOf(m.show).taken(m.place, m.seq);
    case 'cover': return showOf(m.show).setCover(m.data && Buffer.from(m.data.buffer), m.size);
    case 'destroy': return showOf(m.show).destroy();
    case 'output': return onOutput(m);
    case 'screens': return knowScreens(m.list);
    case 'framesPort': framePorts.set(m.name, m.port);
  }
});
