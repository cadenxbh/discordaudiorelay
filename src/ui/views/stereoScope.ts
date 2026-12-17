import { QPainter } from '@nodegui/nodegui';
import type { MeterFrame } from '../common/types';
import { AutoGain, KEEP, peakOf } from './autoGain';
import { Canvas } from './canvas';
import { look, surface } from './colors';
import { Phosphor, rgb } from './raster';

/**
 * Shared base of the two stereo views: every sample since the last repaint is plotted on a
 * phosphor screen that fades a little each frame (trails), with auto-gain for quiet material.
 */
export abstract class StereoScope extends Canvas {
  protected readonly screen = new Phosphor();
  protected readonly auto = new AutoGain(50, 0.9, 0.7);
  /** Sample blocks (interleaved L,R) waiting to be drawn, and frames since the last repaint. */
  private pending: Float32Array[] = [];
  private frames = 0;
  protected trails = 1;

  setTrails(level: number): void {
    this.trails = level;
    this.screen.decay(0);
    this.widget.update();
  }

  push(f: MeterFrame, dt: number): void {
    const s = f.wave ?? f.scope;
    this.auto.update(peakOf(s), dt);
    this.pending.push(s);
    if (this.pending.length > 4) this.pending.shift();
    this.frames++;
    this.after(f, dt);
    this.widget.update();
  }

  protected after(_f: MeterFrame, _dt: number): void {}

  /** Square plot area (logical px): centre and half-size. */
  protected abstract area(w: number, h: number): { cx: number; cy: number; r: number };
  /** Plots one block of samples onto the screen (buffer px, k = scale). */
  protected abstract plot(s: Float32Array, cx: number, cy: number, r: number): void;
  /** Grid, labels and readouts over the picture (logical px). */
  protected abstract overlay(p: QPainter, w: number, h: number): void;

  protected draw(p: QPainter, w: number, h: number): void {
    const sc = this.screen;
    if (sc.fit(w, h)) this.frames = 1;
    sc.decay(this.frames ? KEEP[this.trails] ** this.frames : 1);
    this.frames = 0;
    const { cx, cy, r } = this.area(w, h);
    for (const s of this.pending) this.plot(s, cx / sc.scale, cy / sc.scale, r / sc.scale);
    this.pending = [];
    sc.render(surface(), rgb(look.scopeHex));
    sc.blit(p, w, h, look.seeThrough);
    this.overlay(p, w, h);
  }
}
