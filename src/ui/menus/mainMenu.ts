import { QAction, QKeySequence, QMenu, QMenuBar } from '@nodegui/nodegui';
import { EFFECT_GROUPS } from '../../visuals';
import { VISUALIZER_NAMES, type AccountItem, type CameraSettings, type GoLiveSettings, type VisualizerId } from '../common/types';
import type { AppWindow } from '../windows/appWindow';
import { choices, section, submenu } from './menuParts';
import { CAMERA, SCREENSHARE, VideoItems } from './videoMenu';

/**
 * The main window's menu bar. An item changes a setting through the window (`ui.change`), which then
 * ticks the items here; the rest of the settings are in the Preferences window.
 */
export class MainMenu {
  readonly bar = new QMenuBar();
  /** The Video menu's parts. */
  readonly goLive: VideoItems<GoLiveSettings>;
  readonly camera: VideoItems<CameraSettings>;

  private accountMenu = new QMenu();
  private logOut = new QAction();
  private addAccount = new QAction();
  private accountActions: QAction[] = [];
  readonly visualizerActions = new Map<VisualizerId, QAction>();
  readonly healthAction = new QAction();
  readonly levellerAction = new QAction();
  readonly audioToCall = new QAction();
  readonly audioToShare = new QAction();
  readonly lyricsApp = new QAction();
  private lyricsStream = new QAction();
  private lyricsCamera = new QAction();
  /** Menu items with no other owner, kept alive (a dropped action Qt still shows crashes). */
  private kept: QAction[] = [];
  readonly nowPlayingAction = new QAction();
  readonly miniWaveAction = new QAction();
  readonly presenceAction = new QAction();
  readonly streamerAction = new QAction();
  /** Ticks the lyrics' timing. */
  showTiming: (v: number) => void = () => {};
  readonly lockAction = new QAction();
  readonly bgAction = new QAction();
  readonly bgLayers = new QAction();
  private showEffect: (v: string) => void = () => {};
  private showEffect2: (v: string) => void = () => {};
  readonly popoutAction = new QAction();
  readonly muteAction = new QAction();

  constructor(private readonly ui: AppWindow) {
    const { bar } = this;
    const file = new QMenu();
    file.setTitle('&File');
    const fileItem = (text: string, run: () => void) => {
      const a = new QAction();
      a.setText(text);
      a.addEventListener('triggered', run);
      file.addAction(a);
      this.kept.push(a);
      return a;
    };
    fileItem('Preferences...', () => this.ui.openPreferences()).setShortcut(new QKeySequence('Ctrl+,'));
    file.addSeparator();
    fileItem('Export settings...', () => this.ui.askExport());
    fileItem('Import settings...', () => this.ui.askImport());
    file.addSeparator();
    fileItem('Check for updates now', () => this.ui.onCheckUpdates());
    file.addSeparator();
    fileItem('Quit', () => this.ui.onQuit());
    bar.addMenu(file);

    this.accountMenu.setTitle('&Account');
    this.addAccount.setText('Add account…');
    this.addAccount.addEventListener('triggered', () => this.ui.onAddAccount());
    this.logOut.setText('Log out');
    this.logOut.addEventListener('triggered', () => this.ui.onLogOut());
    bar.addMenu(this.accountMenu);

    // Audio menu
    const audio = new QMenu();
    audio.setTitle('A&udio');
    this.muteAction.setText('Mute');
    this.muteAction.setCheckable(true);
    this.muteAction.setShortcut(new QKeySequence('Ctrl+M'));
    this.muteAction.addEventListener('triggered', () => this.ui.onMuteToggled(this.muteAction.isChecked()));
    audio.addAction(this.muteAction);
    const mixer = new QAction();
    mixer.setText('Mixer...');
    mixer.addEventListener('triggered', () => this.ui.onMixer());
    audio.addAction(mixer);
    this.kept.push(mixer);
    audio.addSeparator();
    this.toggle(audio, this.audioToCall, 'Send from the account', (call) => this.ui.change.audioTo({ call }));
    this.toggle(audio, this.audioToShare, 'Send through the screenshare', (share) => this.ui.change.audioTo({ share }));
    audio.addSeparator();
    this.toggle(audio, this.levellerAction, 'Loudness levelling', (enabled) => this.ui.change.leveller({ enabled }));
    const reset = new QAction();
    reset.setText('Reset integrated loudness');
    reset.addEventListener('triggered', () => this.ui.onResetLoudness());
    audio.addAction(reset);
    this.kept.push(reset);
    audio.addSeparator();
    this.more(audio, 'Audio settings...', 'audio');
    bar.addMenu(audio);

    // View: what is shown.
    const view = new QMenu();
    view.setTitle('&View');
    const visMenu = submenu(view, 'Visualizers');
    for (const [id, name] of Object.entries(VISUALIZER_NAMES) as [VisualizerId, string][]) {
      const a = new QAction();
      a.setText(name);
      a.setCheckable(true);
      a.addEventListener('triggered', () => this.ui.change.visualizers(this.checkedVisualizers()));
      visMenu.addAction(a);
      this.visualizerActions.set(id, a);
    }
    this.toggle(view, this.healthAction, 'Health panel', this.ui.change.healthPanel);
    this.toggle(view, this.miniWaveAction, 'Mini oscilloscope', this.ui.change.miniWaveform);
    this.toggle(view, this.lyricsApp, 'Synced lyrics above the player', (app) => this.ui.change.lyrics({ app }));
    this.toggle(view, this.lockAction, 'Lock panel layout', this.ui.change.locked);
    view.addSeparator();
    this.toggle(view, this.streamerAction, 'Streamer mode (hide personal details)', (enabled) => this.ui.change.streamerMode({ enabled }));
    this.streamerAction.setShortcut(new QKeySequence('Ctrl+Shift+S'));
    view.addSeparator();
    this.more(view, 'Appearance settings...', 'appearance');
    this.more(view, 'Panel and meter settings...', 'meters');
    bar.addMenu(view);
    bar.addMenu(this.lightShowMenu());

    // Video: the screenshare and the camera.
    const video = new QMenu();
    video.setTitle('Vi&deo');
    const visualsProblem = this.ui.background.available ? undefined : this.ui.background.problem ?? 'no GPU renderer';
    this.goLive = new VideoItems(video, SCREENSHARE, {
      visualsProblem, lyrics: () => this.ui.now.lyrics.stream, setLyrics: (stream) => this.ui.change.lyrics({ stream }),
    });
    video.addSeparator();
    this.camera = new VideoItems(video, CAMERA, {
      visualsProblem, lyrics: () => (this.ui.now.camera.same ? this.ui.now.lyrics.stream : this.ui.now.camera.lyrics), setLyrics: (lyrics) => this.ui.change.camera({ lyrics }),
      borrowed: () => (this.ui.now.camera.same ? this.ui.now.goLive : undefined), borrowedText: "the screenshare's",
    });
    this.goLive.onRefreshSources = this.camera.onRefreshSources = () => this.ui.onRefreshSources();
    video.addEventListener('aboutToShow', () => {
      for (const items of [this.goLive, this.camera]) items.render(); // if it was open when something changed
      this.ui.onLookForWindows();
    });
    this.goLive.onShown = () => {
      this.ui.now.goLive = { ...this.goLive.current };
      if (this.ui.now.camera.same) this.camera.render();
      this.ui.refreshPreferences();
    };
    this.camera.onShown = () => {
      const was = this.ui.now.camera.same;
      this.ui.now.camera = { ...this.camera.current };
      if (this.ui.now.camera.same !== was) this.camera.render();
      this.showLyricsTicks();
      this.ui.refreshPreferences();
    };
    video.addSeparator();
    this.more(video, 'Video settings...', 'video');
    bar.addMenu(video);

    this.ui.follow.onShown = () => {
      this.ui.now.follow = { ...this.ui.follow.current };
      this.ui.refreshPreferences();
    };
    this.ui.follow.onMore = () => this.ui.openPreferences('follow');
    bar.addMenu(this.ui.follow.menu);

    // Now Playing: the panel and the Discord status.
    const media = new QMenu();
    media.setTitle('&Now Playing');
    this.toggle(media, this.nowPlayingAction, 'Show now playing panel', (enabled) => this.ui.change.nowPlaying({ enabled }));
    this.toggle(media, this.presenceAction, 'Show as my Discord status ("Listening to ...")', this.ui.change.presence);
    media.addSeparator();
    this.more(media, 'Now Playing settings (allowed apps)...', 'nowplaying');
    bar.addMenu(media);
    bar.addMenu(this.lyricsMenu());
    bar.addMenu(this.ui.presets.menu);
    bar.addMenu(this.helpMenu());
  }

  /** Rebuilds the Account menu: one checkable entry per saved account. */
  setAccounts(list: AccountItem[], activeId?: string): void {
    this.accountMenu.clear();
    this.accountActions = [];
    for (const acc of list) {
      const a = new QAction();
      a.setText(acc.name);
      a.setCheckable(true);
      a.setChecked(acc.id === activeId);
      a.addEventListener('triggered', () => {
        a.setChecked(true); // re-clicking the active one must not uncheck it
        if (acc.id !== activeId) this.ui.onSwitchAccount(acc.id);
      });
      this.accountMenu.addAction(a);
      this.accountActions.push(a);
    }
    if (list.length) this.accountMenu.addSeparator();
    this.accountMenu.addAction(this.addAccount);
    this.logOut.setEnabled(!!activeId);
    this.accountMenu.addAction(this.logOut);
  }

  /** Lyrics: where they are shown, and the timing. (The one above the player is in View too, with the other panels.) */
  private lyricsMenu(): QMenu {
    const menu = new QMenu();
    menu.setTitle('Ly&rics');
    menu.addAction(this.lyricsApp);
    this.toggle(menu, this.lyricsStream, 'Synced lyrics on the screenshare', (stream) => this.ui.change.lyrics({ stream }));
    this.toggle(menu, this.lyricsCamera, 'Synced lyrics on the camera', (lyrics) => this.ui.change.camera({ lyrics }));
    menu.addSeparator();
    this.showTiming = choices<number>(submenu(menu, 'Timing'), [[-1000, 'Earlier by 1 s'], [-500, 'Earlier by 0.5 s'], [-250, 'Earlier by 0.25 s'], [0, 'As published'],
      [250, 'Later by 0.25 s'], [500, 'Later by 0.5 s'], [1000, 'Later by 1 s']], (offsetMs) => this.ui.change.lyrics({ offsetMs }));
    menu.addSeparator();
    this.more(menu, 'Lyrics settings...', 'lyrics');
    return menu;
  }

  /** The Light Show menu: the GPU visuals behind the panels. */
  private lightShowMenu(): QMenu {
    const menu = new QMenu();
    menu.setTitle('&Light Show');
    const bg = this.ui.background;
    this.toggle(menu, this.bgAction, bg.available ? 'Light show behind the panels' : 'Light show behind the panels (not built: npm run build:native)',
      (enabled) => this.ui.change.background({ enabled }));
    this.bgAction.setEnabled(bg.available);
    this.toggle(menu, this.popoutAction, 'Light show in its own window', (on) => this.ui.setPopout(on));
    this.popoutAction.setEnabled(bg.available);
    menu.addSeparator();
    this.showEffect = this.effectMenu(submenu(menu, 'Effect'), (effect) => this.ui.change.background({ effect }));
    bg.onEffect = () => {
      this.showPlaying();
      this.ui.refreshPreferences();
    };
    const layer = submenu(menu, 'Second layer');
    this.toggle(layer, this.bgLayers, 'Layer a second effect over the first', (layers) => this.ui.change.background({ layers }));
    layer.addSeparator();
    // Picking one means you want to see it.
    this.showEffect2 = this.effectMenu(layer, (effect2) => this.ui.change.background({ effect2, layers: true }));
    menu.addSeparator();
    this.more(menu, 'Light Show settings...', 'lightshow');
    return menu;
  }

  /** Ticks the effects playing (auto-switching may have moved on from the chosen ones). */
  showPlaying(): void {
    const [first, second] = this.ui.background.playing;
    this.showEffect(first);
    this.showEffect2(second);
  }

  /** Fills a menu with every effect, by group; returns a function that ticks one. */
  private effectMenu(menu: QMenu, onPick: (name: string) => void): (name: string) => void {
    const shows = EFFECT_GROUPS.map(([group, names], i) => {
      if (i) menu.addSeparator();
      section(menu, group);
      return choices(menu, names.map((n) => [n, n]), onPick);
    });
    return (name) => shows.forEach((show) => show(name));
  }

  /** Where the lyrics are shown on what people see (the camera may follow the screenshare). */
  showLyricsTicks(): void {
    const { camera, lyrics } = this.ui.now;
    this.lyricsStream.setChecked(lyrics.stream);
    this.lyricsCamera.setChecked(camera.same ? lyrics.stream : camera.lyrics);
    this.lyricsCamera.setEnabled(!camera.same);
  }

  /** A menu item that is on or off. */
  private toggle(menu: QMenu, a: QAction, text: string, change: (on: boolean) => void): void {
    a.setText(text);
    a.setCheckable(true);
    a.addEventListener('triggered', () => change(a.isChecked()));
    menu.addAction(a);
  }

  /** A menu's last item: the rest of its settings. */
  private more(menu: QMenu, text: string, page: string): void {
    const a = new QAction();
    a.setText(text);
    a.addEventListener('triggered', () => this.ui.openPreferences(page));
    menu.addAction(a);
    this.kept.push(a);
  }

  /** Help menu: what to send when something is wrong or missing. */
  private helpMenu(): QMenu {
    const menu = new QMenu();
    menu.setTitle('&Help');
    const item = (text: string, run: () => void) => {
      const a = new QAction();
      a.setText(text);
      a.addEventListener('triggered', run);
      menu.addAction(a);
      this.kept.push(a);
      return a;
    };
    item('Guide...', () => this.ui.guide?.open('tutorials')).setShortcut(new QKeySequence('F1'));
    item('Dependencies...', () => this.ui.guide?.open('dependencies'));
    item("What's new...", () => this.ui.onShowNotes());
    menu.addSeparator();
    item('Copy problem report', () => this.ui.onCopyReport());
    item('Report a problem on GitHub...', () => this.ui.onOpenIssue('problem'));
    menu.addSeparator();
    item('Suggest a feature...', () => this.ui.onOpenIssue('feature'));
    return menu;
  }

  private checkedVisualizers(): VisualizerId[] {
    return [...this.visualizerActions].filter(([, a]) => a.isChecked()).map(([id]) => id);
  }
}
