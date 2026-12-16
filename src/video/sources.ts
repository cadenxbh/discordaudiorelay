import { CameraCapture } from './camera';

/** The size and rate every source makes its pictures at. */
export interface PictureSize {
  width: number;
  height: number;
  fps: number;
}

/** What draws the visuals: they come at this size until it is set to undefined. False if it can't. */
export interface Visuals {
  setOutput(o: (PictureSize & { onFrame(bgra: Buffer, atMs: number): void }) | undefined): boolean;
}

/** Something that shows sources: the screenshare, the camera. */
export interface SourceUser {
  /** What it sends; undefined while it is off. */
  readonly wants: PictureSize | undefined;
  /** Only looks on: what it wants counts only while nothing is sent anywhere. */
  readonly follows?: boolean;
  /** A picture from a source it uses. */
  push(id: string, frame: Buffer, atMs: number): void;
  /** All sources have stopped: pictures come at this size from now on (it starts what it shows again). */
  resized(size: PictureSize): void;
  /** A camera it uses stopped or would not open. */
  cameraFailed(id: string, message: string): void;
}

/**
 * Where pictures come from: '' for the visuals, else a camera by name. Each source runs once,
 * however many things show it (a camera can only be opened once, and the visuals are never rendered
 * twice), at the largest size and rate any of them wants. Whoever sends smaller has its encoder
 * scale down. A source nothing shows does not run.
 */
export class VideoSources {
  private readonly users = new Set<SourceUser>();
  /** Who shows each source. */
  private readonly shown = new Map<string, Set<SourceUser>>();
  private readonly cameras = new Map<string, CameraCapture>();
  /** What every source runs at now. */
  size?: PictureSize;

  constructor(private readonly visuals: Visuals) {}

  /**
   * What a user wants has changed (its size, or on / off). Returns false when the pictures stay as
   * they are; else every user, this one included, has been told the new size.
   */
  update(user: SourceUser): boolean {
    if (user.wants) this.users.add(user);
    else {
      this.users.delete(user);
      for (const id of [...this.shown.keys()]) this.release(id, user);
    }
    const senders = [...this.users].filter((u) => !u.follows);
    const all = (senders.length ? senders : [...this.users]).map((u) => u.wants!);
    const old = this.size;
    if (!all.length) {
      this.size = undefined;
      return false;
    }
    const big = all.reduce((a, b) => (b.height > a.height ? b : a));
    const size = { width: big.width, height: big.height, fps: Math.max(...all.map((a) => a.fps)) };
    if (old && old.width === size.width && old.height === size.height && old.fps === size.fps) return false;
    this.size = size;
    for (const id of this.shown.keys()) this.stop(id);
    this.shown.clear();
    for (const u of [...this.users]) {
      if (this.size !== size) break; // one could not start and stopped, which changed the size again
      u.resized(size);
    }
    return true;
  }

  /** Shows a source to a user, starting it if it is not running. False if it can't start. */
  show(id: string, user: SourceUser): boolean {
    if (!this.size) return false;
    const by = this.shown.get(id);
    if (by) {
      by.add(user);
      return true;
    }
    this.shown.set(id, new Set([user]));
    if (id !== '') {
      void this.camera(id).start(this.size);
      return true;
    }
    const ok = this.visuals.setOutput({ ...this.size, onFrame: (frame, at) => this.push('', frame, at) });
    if (!ok) this.shown.delete('');
    return ok;
  }

  /** A user no longer shows a source. */
  release(id: string, user: SourceUser): void {
    const by = this.shown.get(id);
    if (!by?.delete(user) || by.size) return;
    this.shown.delete(id);
    this.stop(id);
  }

  private push(id: string, frame: Buffer, at: number): void {
    for (const u of this.shown.get(id) ?? []) u.push(id, frame, at);
  }

  private stop(id: string): void {
    if (id === '') this.visuals.setOutput(undefined);
    else this.cameras.get(id)?.stop();
  }

  private camera(id: string): CameraCapture {
    let cam = this.cameras.get(id);
    if (!cam) {
      cam = new CameraCapture(id);
      cam.on('frame', (frame: Buffer, at: number) => this.push(id, frame, at));
      cam.on('error', (message: string) => {
        const by = [...(this.shown.get(id) ?? [])];
        this.shown.delete(id); // it is not running: whoever asks again starts it again
        for (const u of by) u.cameraFailed(id, message);
      });
      this.cameras.set(id, cam);
    }
    return cam;
  }
}
