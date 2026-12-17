import { MouseButton, QFontMetrics, QMouseEvent, QPainter, TextElideMode, WidgetAttribute, WidgetEventTypes } from '@nodegui/nodegui';
import { audioKind, audioName, STRIP_GAIN, type MixerStrip } from '../../shared';
import { C } from '../common/theme';
import { AUDIO_KINDS, type MeterFrame, type MixerViewSettings, type StripLevels, type StripState } from '../common/types';
import { Canvas, SMALL } from './canvas';
import { color, look } from './colors';
import { FallingLevels, FLOOR } from './falling';

const { min: LOW, max: HIGH } = STRIP_GAIN;
/** Levels older than this are no longer true: the mixer has stopped (ms). */
const OLD_MS = 300;

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
/** Where the parts of one strip (or of the mix, without a strip) are drawn. */
interface Place {
  strip?: MixerStrip;
  mark: Box;
  name: Box;
  bar: Box;
  gain: Box;
  mute: Box;
  solo: Box;
}

const inside = (b: Box, x: number, y: number) => x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h;
const gainText = (db: number) => (db <= LOW ? 'Off' : `${db > 0 ? '+' : ''}${db.toFixed(1)}`);

/**
 * The mixer's strips with their levels and volumes. Dragging a bar changes the volume, a double-click on it
 * goes back to 0 dB, and M and S mute and solo. Level and volume share one scale, -60 to +12 dB.
 */
export class MixerLevels extends Canvas {
  onChange: (id: string, change: Partial<MixerStrip>) => void = () => {};
  /** A double-click beside the controls. */
  onDoubleClick: () => void = () => {};

  private strips: MixerStrip[] = [];
  /** The input in use when that is not the mixer ('': none). */
  private otherInput?: string;
  private states: Record<string, StripState> = {};
  private settings: MixerViewSettings = { upright: false, mix: true };
  private levels?: StripLevels;
  private levelsAt = 0;
  private falling = new Map<string, FallingLevels>();
  private mix = new FallingLevels();
  private places: Place[] = [];
  private drag?: { id: string; at: number; gain: number };
  private metrics = new QFontMetrics(SMALL);

  constructor() {
    super(60);
    const w = this.widget;
    // The card behind would take a double-click as Expand, also one on M or S.
    w.setAttribute(WidgetAttribute.WA_NoMousePropagation, true);
    w.setToolTip('Drag a bar to change the volume, double-click it for 0 dB. M mutes, S solos.');
    w.addEventListener(WidgetEventTypes.MouseButtonPress, (native) => this.pressed(new QMouseEvent(native as any)));
    w.addEventListener(WidgetEventTypes.MouseButtonDblClick, (native) => this.pressed(new QMouseEvent(native as any), true));
    w.addEventListener(WidgetEventTypes.MouseMove, (native) => {
      if (this.drag) this.moved(new QMouseEvent(native as any));
    });
    w.addEventListener(WidgetEventTypes.MouseButtonRelease, () => {
      this.drag = undefined;
    });
  }

  configure(s: MixerViewSettings): void {
    this.settings = s;
    this.widget.update();
  }

  setStrips(strips: MixerStrip[], otherInput?: string): void {
    this.strips = strips;
    this.otherInput = otherInput;
    for (const id of this.falling.keys()) if (!strips.some((s) => s.id === id)) this.falling.delete(id);
    this.widget.update();
  }

  setStates(states: Record<string, StripState>): void {
    this.states = states;
    this.widget.update();
  }

  setLevels(l: StripLevels): void {
    this.levels = l;
    this.levelsAt = performance.now();
  }

  push(_f: MeterFrame, dt: number): void {
    const now = this.otherInput === undefined && performance.now() - this.levelsAt < OLD_MS ? this.levels : undefined;
    let changed = this.mix.push(now?.mix, dt);
    for (const { id } of this.strips) {
      let f = this.falling.get(id);
      if (!f) this.falling.set(id, f = new FallingLevels());
      if (f.push(now?.strips[id], dt)) changed = true;
    }
    if (changed) this.widget.update(); // (silence is not painted again and again)
  }

  // ---------- the mouse ----------

  private pressed(e: QMouseEvent, double = false): void {
    if (e.button() !== MouseButton.LeftButton) return;
    const [x, y] = [e.x(), e.y()];
    for (const { strip, bar, mute, solo } of this.places) {
      if (!strip) continue;
      const s = this.strips.find(({ id }) => id === strip.id);
      if (!s) continue;
      if (inside(mute, x, y)) return this.onChange(s.id, { mute: !s.mute });
      if (inside(solo, x, y)) return this.onChange(s.id, { solo: !s.solo });
      if (!inside(bar, x, y)) continue;
      if (double) return this.onChange(s.id, { gainDb: 0 });
      this.drag = { id: s.id, at: this.settings.upright ? -y : x, gain: s.gainDb };
      return;
    }
    if (double) this.onDoubleClick();
  }

  private moved(e: QMouseEvent): void {
    const d = this.drag!;
    const s = this.strips.find(({ id }) => id === d.id);
    const bar = this.places.find(({ strip }) => strip?.id === d.id)?.bar;
    if (!s || !bar) return;
    const { upright } = this.settings;
    const by = ((upright ? -e.y() : e.x()) - d.at) / Math.max(1, upright ? bar.h : bar.w) * (HIGH - LOW);
    const gainDb = Math.max(LOW, Math.min(HIGH, Math.round((d.gain + by) * 2) / 2));
    if (gainDb !== s.gainDb) this.onChange(d.id, { gainDb });
  }

  // ---------- drawing ----------

  /** Places the strips side by side or below each other. Returns how many did not fit. */
  private place(w: number, h: number): number {
    const { upright, mix } = this.settings;
    const all = this.strips.length + (mix ? 1 : 0);
    const room = (upright ? w : h) - 4;
    const size = Math.max(upright ? 42 : 15, Math.min(upright ? 110 : 40, room / Math.max(1, all)));
    const fit = Math.max(1, Math.floor(room / size + 0.001));
    // With too many, the last place goes to the mix and the note that says so (or to the note alone).
    const count = all <= fit ? this.strips.length : Math.max(1, fit - 1);
    const shown: (MixerStrip | undefined)[] = this.strips.slice(0, count);
    if (all <= fit ? mix : fit > 1) shown.push(undefined);
    this.places = shown.map((strip, i) => {
      const at = Math.round(2 + i * size);
      const end = Math.round(2 + (i + 1) * size) - 3;
      if (upright) {
        const bw = end - at;
        const half = Math.floor((bw - 2) / 2);
        return {
          strip, mark: { x: at, y: 2, w: bw, h: 3 }, name: { x: at, y: 6, w: bw, h: 12 },
          bar: { x: at, y: 20, w: bw, h: Math.max(8, h - 54) }, gain: { x: at, y: h - 32, w: bw, h: 12 },
          mute: { x: at, y: h - 17, w: half, h: 15 }, solo: { x: at + half + 2, y: h - 17, w: half, h: 15 },
        };
      }
      const rh = end - at;
      const name = Math.round(Math.max(36, Math.min(150, w * 0.24)));
      const bar = 8 + name + 6;
      return {
        strip, mark: { x: 2, y: at, w: 3, h: rh }, name: { x: 8, y: at, w: name, h: rh },
        bar: { x: bar, y: at, w: Math.max(10, w - bar - 80), h: rh }, gain: { x: w - 76, y: at, w: 38, h: rh },
        mute: { x: w - 36, y: at, w: 16, h: rh }, solo: { x: w - 18, y: at, w: 16, h: rh },
      };
    });
    return this.strips.length - count;
  }

  protected draw(p: QPainter, w: number, h: number): void {
    p.setFont(SMALL);
    const says = !this.strips.length ? 'The mixer is empty. The Mixer button opens its window, where you add sources.'
      : this.otherInput === undefined ? '' : this.otherInput ? `Not in use: the input is set to ${this.otherInput}.` : 'Not in use: no input is picked.';
    if (says) {
      p.setPen(look.label);
      this.text(p, { x: 6, y: 2, w: w - 12, h: 14 }, says);
    }
    if (!this.strips.length) return void (this.places = []);
    const top = says ? 16 : 0;
    const left = this.place(w, h - top);
    if (top) for (const pl of this.places) for (const b of [pl.mark, pl.name, pl.bar, pl.gain, pl.mute, pl.solo]) b.y += top;
    const solo = this.strips.some((s) => s.solo);
    for (const pl of this.places) {
      if (pl.strip || this.settings.mix) this.one(p, pl, solo);
      if (pl.strip || left <= 0) continue;
      p.setPen(color(C.yellow));
      this.text(p, pl.name, `${left} more`);
    }
  }

  private one(p: QPainter, { strip: s, mark, name, bar, gain, mute, solo }: Place, anySolo: boolean): void {
    const { upright } = this.settings;
    const f = s ? this.falling.get(s.id) : this.mix;
    const silent = !!s && (s.mute || (anySolo && !s.solo));
    const state = s && this.otherInput === undefined ? this.states[s.id] : undefined;
    p.fillRect(mark.x, mark.y, mark.w, mark.h, color(s ? AUDIO_KINDS[audioKind(s.source)].color : C.accent));
    p.setPen(silent ? look.label : look.seeThrough ? look.label : color(C.text));
    if (s) this.text(p, name, s.name || audioName(s.source), upright);
    else if (this.places.length > this.strips.length) this.text(p, name, 'Mix', upright);

    // The bar: left and right side by side, the peaks held, and the volume as a line across.
    const long = upright ? bar.h : bar.w;
    const pos = (db: number) => ((Math.max(LOW, Math.min(HIGH, db)) - LOW) / (HIGH - LOW)) * long;
    const part = (from: number, to: number, ch: number, c: ReturnType<typeof color>) => {
      const wide = ((upright ? bar.w : bar.h) - 1) / 2;
      if (upright) p.fillRect(bar.x + ch * (wide + 1), bar.y + bar.h - to, wide, to - from, c);
      else p.fillRect(bar.x + from, bar.y + ch * (wide + 1), to - from, wide, c);
    };
    for (const ch of [0, 1]) {
      part(0, long, ch, look.trough);
      if (!f) continue;
      look.zones.forEach(([lo, hi, c], i) => {
        const end = Math.min(f.level[ch], i === 2 ? HIGH : hi);
        if (end > lo) part(pos(lo), pos(end), ch, c);
      });
      const held = f.hold[ch];
      if (held > FLOOR) part(Math.max(0, pos(held) - 1), pos(held), ch, held > 0 ? look.zones[2][2] : look.label);
    }
    const line = (db: number, thick: number, c: ReturnType<typeof color>) => {
      const at = Math.max(0, Math.min(long - thick, pos(db) - thick / 2));
      if (upright) p.fillRect(bar.x, bar.y + bar.h - at - thick, bar.w, thick, c);
      else p.fillRect(bar.x + at, bar.y, thick, bar.h, c);
    };
    if (silent) p.fillRect(bar.x, bar.y, bar.w, bar.h, color(look.bg, 150));
    line(0, 1, look.grid);
    if (s) line(s.gainDb, 3, color(silent ? C.muted : C.header));
    if (state && (state.state === 'error' || state.state === 'waiting')) {
      p.setPen(color(state.state === 'error' ? C.red : C.yellow));
      this.text(p, { ...bar, x: bar.x + 4, w: bar.w - 8 }, upright ? (state.state === 'error' ? 'Error' : 'Waiting') : state.message || 'Waiting');
    }

    p.setPen(look.label);
    const loudest = Math.max(...this.mix.hold);
    this.text(p, gain, s ? gainText(s.gainDb) : loudest > 0 ? 'Limited' : loudest > FLOOR ? loudest.toFixed(1) : '-∞', upright);
    if (!s) return;
    this.button(p, mute, 'M', s.mute ? C.red : '');
    this.button(p, solo, 'S', s.solo ? C.yellow : '');
  }

  private button(p: QPainter, b: Box, label: string, on: string): void {
    p.fillRect(b.x, b.y, b.w, b.h, on ? color(on) : look.trough);
    p.setPen(on ? color(on === C.yellow ? '#111111' : '#ffffff') : look.label);
    this.text(p, b, label, true);
  }

  /** Text cut to fit its box, in the middle of its height. */
  private text(p: QPainter, b: Box, t: string, center = false): void {
    const cut = this.metrics.elidedText(t, TextElideMode.ElideRight, Math.max(0, b.w));
    const x = center ? b.x + Math.max(0, (b.w - this.metrics.horizontalAdvance(cut)) / 2) : b.x;
    p.drawText(Math.round(x), Math.round(b.y + b.h / 2 + 4), cut);
  }
}
