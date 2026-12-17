import type { PictureSettings } from '../../common/types';
import type { AppWindow } from '../../windows/appWindow';
import type { PreferencePage, PreferenceRow } from '../preferenceTypes';
import { button, check, choice, CORNERS, COUNTS, percent, seconds, slider, type Extra, type SettingsDraft } from './rowMakers';

/** The screenshare and the camera: the same settings for each, and the lyrics over both. */
export function video(ui: AppWindow, draft: SettingsDraft): PreferencePage {
  const { now, change } = draft;
  const l = () => now.lyrics;
  const set = change.lyrics;
  const same = () => now.camera.same;
  const warning = check('Flashing lights warning on the stream preview', () => now.goLive.flashWarning, (flashWarning) => change.goLive({ flashWarning }),
    { hint: 'On while the stream shows the visuals, so people see it before they watch.', words: 'epilepsy strobe' });
  return {
    id: 'video', title: 'Video', rows: [], children: [
      picturePages(ui, draft, 'goLive', [warning]),
      picturePages(ui, draft, 'camera'),
      {
        id: 'lyricsStream', title: 'Lyrics overlay', preview: 'bothVideos', rows: [
          check('Show on the screenshare', () => l().stream, (stream) => set({ stream })),
          check('Show on the camera', () => (same() ? l().stream : now.camera.lyrics), (lyrics) => change.camera({ lyrics }), { enabled: () => !same() }),
          choice('Lines before the sung one', COUNTS, () => l().streamBefore, (streamBefore) => set({ streamBefore })),
          choice('Lines after the sung one', COUNTS, () => l().streamAfter, (streamAfter) => set({ streamAfter })),
          slider('Text size', [0.5, 3, 0.05], percent, () => l().streamSize, (streamSize) => set({ streamSize }), { hint: "On top of the song overlay's size." }),
          slider('Width', [0.2, 1, 0.05], percent, () => l().streamWidth, (streamWidth) => set({ streamWidth }), { hint: 'Of the picture.' }),
          choice('Position', [
            ['card', 'With the song card, in its corner'], ['center', 'Bottom center'], ['top', 'Top center'],
            ['top-left', 'Top left'], ['top-right', 'Top right'], ['bottom-left', 'Bottom left'], ['bottom-right', 'Bottom right'],
          ], () => l().streamPlace, (streamPlace) => set({ streamPlace }), { hint: 'Margins and background opacity are those of the song overlay.' }),
          choice('Alignment', [['left', 'Left'], ['center', 'Center'], ['right', 'Right']], () => l().streamAlign, (streamAlign) => set({ streamAlign })),
        ],
      },
    ],
  };
}

/** The screenshare's pages, or the camera's (which may go by the screenshare's settings). */
function picturePages(ui: AppWindow, { now, change }: SettingsDraft, key: 'goLive' | 'camera', extra: PreferenceRow[] = []): PreferencePage {
  const camera = key === 'camera';
  const items = camera ? ui.camera : ui.goLive;
  const id = camera ? 'camera' : 'screenshare';
  const same = () => camera && now.camera.same;
  const s = (): PictureSettings => (same() ? now.goLive : now[key]);
  const set = (c: Partial<PictureSettings>) => change[key](c);
  const own = (more: Extra = {}): Extra => ({ ...more, enabled: () => !same() && (more.enabled?.() ?? true) });
  /** Said at the top of each greyed page. */
  const why = () => (same() ? "The same as the screenshare's. Change that under Video > Camera." : '');
  const { heights, fps, kbps } = items.kind;
  const offered = (key: 'heights' | 'fps' | 'kbps') => () => (same() ? ui.goLive.kind[key] : { heights, fps, kbps }[key]);
  const margin = (label: string, k: 'overlayMarginX' | 'overlayMarginY', max: number) =>
    slider(label, [0, max, 1], (v) => (v ? `${v} px` : 'At the edge'), () => s()[k], (v) => set({ [k]: v }),
      own({ hint: k === 'overlayMarginX' ? 'Pixels of a 720p picture; bigger ones scale it.' : undefined, words: 'margin position' }));
  const start = check(camera ? 'Turn the camera on when joining a call' : 'Screenshare when joining a call', () => now[key].onJoin, (onJoin) => set({ onJoin }), { words: 'automatic' });
  return {
    id, title: camera ? 'Camera' : 'Screenshare', preview: key,
    rows: camera ? [
      check("Use the screenshare's settings for the camera too", () => now.camera.same, (on) => change.camera({ same: on }),
        { hint: 'Source, overlays and quality, so there is one set to keep. The camera stays within the 720p at 30 fps that Discord allows it.', words: 'same both link copy' }),
      start,
    ] : [start, ...extra],
    children: [
      {
        id: `${id}Source`, title: 'Source', rows: [
          choice('Source', () => items.sourceList(s().source), () => s().source, (source) => set({ source }), own({ words: 'webcam obs visuals screen window monitor desktop capture', hint: why })),
          button('Cameras, screens and windows', 'Look again', () => ui.onRefreshSources()),
          choice('Shape', [['fit', 'That of the source'], ['wide', 'Always widescreen']], () => (s().fit ? 'fit' : 'wide'), (v) => set({ fit: v === 'fit' }),
            own({ hint: 'Always widescreen puts black bars around sources of other shapes. The visuals are widescreen either way.', words: 'aspect ratio size black bars 4:3 vertical' })),
          choice('Transition', [['cut', 'Cut'], ['fade', 'Crossfade'], ['dip', 'Fade through black']], () => s().transition, (transition) => set({ transition }), own({ hint: 'When the source changes.' })),
          slider('Transition length', [100, 5000, 100], seconds, () => s().transitionMs, (transitionMs) => set({ transitionMs }), own({ enabled: () => s().transition !== 'cut' })),
        ],
      },
      {
        id: `${id}Overlay`, title: 'Overlays', rows: [
          check('Show the current song', () => s().overlay, (overlay) => set({ overlay }), own({ words: 'now playing card', hint: why })),
          check('Show synced lyrics', () => (camera && !same() ? now.camera.lyrics : now.lyrics.stream), (on) => (camera ? change.camera({ lyrics: on }) : change.lyrics({ stream: on })),
            own({ hint: 'How they look is in Video > Lyrics overlay.' })),
          check('Only over the visuals', () => s().overlayVisualsOnly, (overlayVisualsOnly) => set({ overlayVisualsOnly }),
            own({ hint: 'The song and the lyrics go away while something else is the source.', words: 'hide camera screen window source' })),
          choice('Corner', CORNERS, () => s().overlayCorner, (overlayCorner) => set({ overlayCorner }), own({ words: 'position' })),
          margin('Distance from the side', 'overlayMarginX', 600),
          margin('Distance from the top or bottom', 'overlayMarginY', 340),
          slider('Size', [0.5, 3, 0.05], percent, () => s().overlayScale, (overlayScale) => set({ overlayScale }), own({ words: 'scale' })),
          slider('Background opacity', [0, 1, 0.05], percent, () => s().overlayOpacity, (overlayOpacity) => set({ overlayOpacity }), own({ words: 'transparency' })),
        ],
      },
      {
        id: `${id}Quality`, title: 'Quality', rows: [
          choice('Resolution', offered('heights'), () => s().height, (height) => set({ height }), own({ hint: () => why() || items.limitNote })),
          choice('Frame rate', offered('fps'), () => s().fps, (v) => set({ fps: v }), own()),
          choice('Bitrate', offered('kbps'), () => s().kbps, (v) => set({ kbps: v }), own()),
          check('Adapt the bitrate to the connection', () => s().adaptive, (adaptive) => set({ adaptive }), own({ hint: 'Lower while it struggles, up to the one picked.' })),
        ],
      },
    ],
  };
}
