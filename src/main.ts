/**
 * Composition root: creates the core services and the window, and connects them.
 * src/core knows nothing about the UI; src/ui knows nothing about Discord or audio.
 */
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { QApplication } from '@nodegui/nodegui';
import { AppWindow, type ColorSettings } from './ui/appWindow';
import { watchSystemTheme, systemPrefersLightNow } from './core/systemTheme';
import {
  loadConfig, saveConfig, listAccounts, activeAccountId, accountToken, saveAccount,
  setActiveAccount, removeAccount, envToken, dataDir, snapshot, applyPreset,
  type Account, type Visualizer, type Config, type LayoutConfig,
} from './core/config';
import { Gateway } from './core/discord/gateway';
import { Directory, avatarUrl, type VoiceTarget } from './core/discord/directory';
import { fetchImage } from './core/images';
import { login, submitMfaCode, sendSmsCode, submitSmsCode, fetchUser, type LoginResult } from './core/discord/auth';
import { BrowserLogin, cleanBrowserLogin } from './core/discord/browserLogin';
import { QrLogin } from './core/discord/qrLogin';
import { ApiError } from './core/discord/client';
import { listAudioDevices, defaultDevice } from './core/audio/devices';
import { IS_WIN, PACKAGED } from './core/platform';
import { findUpdate, openUpdate, VERSION, type Update } from './core/update';
import { autostartOn, canAutostart, repairAutostart, setAutostart } from './core/autostart';
import { RelayHost } from './core/relayHost';
import { initLog, log } from './core/log';
import { Sounds } from './core/sounds';
import { MediaWatcher, appName, type MediaSession } from './core/media';
import { setTaskbarIdentity } from './core/taskbar';
import { GoLive, type GoLiveState } from './core/discord/golive';
import { H264Encoder, type VideoFormat } from './core/video/h264';
import { CameraCapture, listCameras } from './core/video/camera';
import { VideoMixer } from './core/video/mixer';
import { jpegFromFrame } from './core/video/still';
import { api } from './core/discord/client';
import { SongOverlay, type OverlaySong, type OverlayImage } from './visuals/songOverlay';
import { LyricsOverlay } from './visuals/lyricsOverlay';
import { disposeFlashWarning, flashWarning } from './visuals/flashWarning';
import type { LyricsSource } from './ui/lyricsPanel';
import type { FrameOverlay } from './core/video/mixer';
import { LyricsFinder, lineAt, type Lyrics } from './core/lyrics';
import { UsageMonitor } from './core/usage';
import type { GoLiveLimits } from './ui/types';

initLog();

const CAPTCHA_MESSAGE =
  'Discord is asking for a captcha, which only its own website can show. Choose "Log in with your browser" ' +
  'to solve it there, or use a token instead.';

const app = QApplication.instance();
app.setQuitOnLastWindowClosed(false); // we quit ourselves after leaving voice and closing the gateway

const cfg = loadConfig();
const sounds = new Sounds(join(__dirname, '..', 'assets', 'sounds'), join(dataDir, 'sounds'));
const ui = new AppWindow();
const gateway = new Gateway();
const directory = new Directory(gateway);
let token = '';
let account: Account | undefined;
/** The audio relay runs on its own thread (capture, encoder, voice connection): see RelayHost. */
const relay = new RelayHost(gateway, directory, () => token);

let currentServer = cfg.serverId ?? '@me';
let channelById = new Map<string, VoiceTarget>();
let selected: VoiceTarget | undefined;
let renderSeq = 0;

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ---------- accounts & login ----------

function refreshAccountMenu(): void {
  ui.setAccounts(listAccounts(), account?.id);
}

/** Starts using an account: connects the gateway and shows the main view. */
async function useAccount(acc: Account, t: string, alreadySaved = false): Promise<void> {
  log('app', `using account ${acc.name} (${acc.id})`);
  cancelLogins();
  await relay.stopAndWait(); // the audio thread sends the "left channel" update first
  await gateway.destroy();
  if (alreadySaved) setActiveAccount(acc.id);
  else await saveAccount(acc, t);
  token = t;
  account = acc;
  directory.setToken(t);
  selected = undefined;
  ui.stream.setTarget(null);
  ui.browser.setAccount(acc.name);
  ui.browser.setChannels('Connecting…', []);
  refreshAccountMenu();
  ui.showMain();
  gateway.connect(t);
}

/** Validates a token, then uses it. */
async function signInWithToken(t: string): Promise<void> {
  ui.login.setBusy(true);
  ui.login.setError();
  ui.login.setInfo('Checking account…');
  try {
    const user = await fetchUser(t);
    await useAccount({ id: user.id, name: user.global_name || user.username }, t);
  } catch (e) {
    ui.login.setInfo();
    ui.login.setError(e instanceof ApiError && e.status === 401 ? 'That token is not valid.' : errorText(e));
  } finally {
    ui.login.setBusy(false);
  }
}

let mfaTicket = '';
let smsMode = false;

async function loginStep(run: () => Promise<void>): Promise<void> {
  ui.login.setBusy(true);
  ui.login.setError();
  try {
    await run();
  } catch (e) {
    ui.login.setError(errorText(e));
  } finally {
    ui.login.setBusy(false);
  }
}

ui.login.onLogin = (name, password) => {
  if (!name || !password) return ui.login.setError('Enter your email (or phone) and password.');
  void loginStep(async () => {
    const res = await login(name, password);
    if (res.kind === 'token') return signInWithToken(res.token);
    if (res.kind === 'captcha') return ui.login.setError(CAPTCHA_MESSAGE);
    mfaTicket = res.ticket;
    smsMode = false;
    ui.login.show('mfa', { sms: res.sms });
  });
};

ui.login.onCode = (code) => {
  if (!code.trim()) return;
  void loginStep(async () => {
    const t = smsMode ? await submitSmsCode(mfaTicket, code) : await submitMfaCode(mfaTicket, code);
    await signInWithToken(t);
  });
};

ui.login.onSendSms = () =>
  void loginStep(async () => {
    const phone = await sendSmsCode(mfaTicket);
    smsMode = true;
    ui.login.setInfo(`Code sent to ${phone}. Enter it above.`);
  });

ui.login.onToken = (t) => (t ? void signInWithToken(t) : ui.login.setError('Paste a token first.'));
ui.login.onCancel = () => {
  cancelLogins();
  if (account) ui.showMain();
};

let browserLogin: BrowserLogin | undefined;
let qrLogin: QrLogin | undefined;

/** Stops a browser or QR login that is still waiting. */
function cancelLogins(): void {
  browserLogin?.cancel();
  qrLogin?.cancel();
}

ui.login.onBrowser = async () => {
  if (browserLogin) return;
  const attempt = browserLogin = new BrowserLogin();
  ui.login.show('browser');
  let t: string | undefined;
  let error = '';
  try {
    t = await attempt.run();
  } catch (e) {
    error = errorText(e);
    log('auth', 'browser login failed:', error);
  }
  browserLogin = undefined;
  ui.login.show('credentials');
  if (error) ui.login.setError(error);
  else if (t) await signInWithToken(t);
};
ui.login.onBrowserCancel = () => browserLogin?.cancel();

ui.login.onQr = async () => {
  if (qrLogin) return;
  const attempt = qrLogin = new QrLogin();
  attempt.onCode = (link) => ui.login.setQr(link);
  attempt.onScanned = (name) => ui.login.setQr(undefined, name);
  ui.login.setQr();
  ui.login.show('qr');
  let result: LoginResult | undefined;
  let error: string | undefined;
  try {
    result = await attempt.run();
  } catch (e) {
    error = errorText(e);
  }
  qrLogin = undefined;
  ui.login.show('credentials');
  if (result?.kind === 'captcha') error = CAPTCHA_MESSAGE;
  if (error) ui.login.setError(error);
  else if (result?.kind === 'token') await signInWithToken(result.token);
};
ui.login.onQrCancel = () => qrLogin?.cancel();

process.on('exit', () => browserLogin?.kill());
cleanBrowserLogin();

ui.onAddAccount = () => {
  cancelLogins();
  ui.showLogin(!!account);
};

ui.onSwitchAccount = async (id) => {
  const acc = listAccounts().find((a) => a.id === id);
  const t = acc && (await accountToken(id));
  if (!acc || !t) {
    refreshAccountMenu();
    ui.showLogin(!!account);
    return ui.login.setError('That saved login could not be read. Sign in again.');
  }
  await useAccount(acc, t, true);
};

async function signOut(message?: string): Promise<void> {
  log('app', `sign out ${account?.name ?? ''}${message ? `: ${message}` : ''}`);
  await relay.stopAndWait(); // the audio thread sends the "left channel" update first
  await gateway.destroy();
  if (account) removeAccount(account.id);
  account = undefined;
  token = '';
  refreshAccountMenu();
  ui.showLogin(false);
  ui.setStatus('Signed out');
  ui.setStats('');
  if (message) ui.login.setError(message);
}

ui.onLogOut = () => void signOut();
gateway.on('authFailed', () => void signOut(
  `Discord revoked the login token for ${account?.name ?? 'this account'}. Check that account's email for a ` +
  'security notice from Discord, then sign in again.',
));

// ---------- servers & channels ----------

function renderServers(): void {
  if (!directory.servers().some((s) => s.id === currentServer)) currentServer = '@me';
  ui.browser.setServers(directory.rail(), currentServer);
}

// The UI asks for avatars and icons by URL; core downloads them once and hands the bytes back.
ui.browser.onNeedImage = (url) => {
  void fetchImage(url).then((data) => data && ui.browser.setImage(url, data));
};

async function renderChannels(): Promise<void> {
  const seq = ++renderSeq;
  const server = directory.servers().find((s) => s.id === currentServer);
  const groups = await directory.channels(currentServer);
  if (seq !== renderSeq) return; // a newer render started meanwhile
  channelById = new Map(groups.flatMap((g) => g.channels.map((c) => [c.id, c] as const)));
  ui.browser.setChannels(server?.name ?? '', groups, selected?.id);
}

directory.on('changed', () => {
  renderServers();
  void renderChannels();
});

ui.browser.onServerSelected = (id) => {
  currentServer = id;
  cfg.serverId = id;
  saveConfig(cfg);
  void renderChannels();
};

ui.browser.onChannelSelected = (id) => {
  if (id) selected = channelById.get(id);
};

// One click joins a channel, or moves there when already in another one.
ui.browser.onChannelActivated = (id) => {
  const target = channelById.get(id);
  if (!target) return;
  selected = target;
  if (relay.active?.id === id) return; // already here (or joining)
  goLive();
};
ui.browser.onDisconnect = () => {
  forgetCall(); // left on purpose: do not rejoin after a restart
  relay.stop();
};

// ---------- rejoin after a restart ----------
// Like Discord after a reload: the call you were in is remembered (refreshed every 30 s while in
// it), and joined again on the next start if that is within REJOIN_WINDOW_MS. Leaving it yourself,
// or being disconnected, forgets it.
const REJOIN_WINDOW_MS = 10 * 60 * 1000;
let rejoinTried = false;
/** Channel being rejoined, until it is live (or fails). */
let rejoining: string | undefined;
let callTimer: NodeJS.Timeout | undefined;
const rememberCall = () => {
  const live = relay.active;
  if (!live || !account) return;
  cfg.lastCall = { accountId: account.id, channelId: live.id, at: Date.now() };
  saveConfig(cfg);
};
function forgetCall(): void {
  clearInterval(callTimer);
  callTimer = undefined;
  if (!cfg.lastCall) return;
  cfg.lastCall = undefined;
  saveConfig(cfg);
}
relay.on('phase', (phase) => {
  if (shuttingDown) return; // quitting keeps the call remembered
  if (rejoining && phase === 'streaming') ui.stream.setNotice(`Rejoined ${rejoining}.`, { hideAfterMs: 4000 });
  if (rejoining && phase === 'error') ui.stream.setNotice(`Could not rejoin ${rejoining}.`, { hideAfterMs: 8000 });
  if (phase === 'streaming' && !rejoining) ui.stream.setNotice(); // joined something else: the offer is moot
  if (phase === 'streaming' || phase === 'error') rejoining = undefined;
  if (phase === 'streaming') {
    rememberCall();
    clearInterval(callTimer);
    callTimer = setInterval(rememberCall, 30_000);
  } else if (phase === 'idle') {
    forgetCall();
  }
});
/**
 * After signing in, once: offers the remembered call in a yellow banner with a Rejoin button, or
 * (with automatic rejoin on) joins it with a Cancel button. The channel list needs a moment to fill.
 */
function rejoinLastCall(): void {
  if (rejoinTried) return;
  rejoinTried = true;
  const last = cfg.lastCall;
  if (!last || last.accountId !== account?.id) return;
  if (Date.now() - last.at > REJOIN_WINDOW_MS || !cfg.device) return forgetCall();
  let tries = 0;
  const join = (target: VoiceTarget) => {
    if (relay.active) return ui.stream.setNotice(); // you already joined something yourself
    log('relay', `rejoining ${target.name} after restart`);
    rejoining = target.name;
    ui.stream.setNotice(`Rejoining ${target.name}...`, { button: ['Cancel', () => {
      rejoining = undefined;
      forgetCall();
      relay.stop();
      ui.stream.setNotice();
    }] });
    selected = target;
    goLive();
  };
  const attempt = () => {
    const target = directory.findTarget(last.channelId);
    if (!target) {
      if (++tries < 10) return void setTimeout(attempt, 500);
      log('relay', 'last call not found after restart');
      return forgetCall();
    }
    if (relay.active) return;
    if (cfg.rejoinAfterRestart) return join(target);
    ui.stream.setNotice(`You were in ${target.name} before the app restarted.`, { button: ['Rejoin', () => join(target)] });
  };
  setTimeout(attempt, 300);
}
ui.onRejoinChanged = (on) => {
  cfg.rejoinAfterRestart = on;
  saveConfig(cfg);
};

// ---------- streaming ----------

function goLive(): void {
  if (!selected) return;
  if (!cfg.device) return ui.stream.setPhase('error', 'Choose an input device first.');
  relay.start(selected);
}


// Join / leave sounds. Moving channels reports idle then connecting at once, so the leave
// sound waits a tick and is dropped when a new join follows; a move plays only the join sound.
let inCall = false;
let leaveTimer: NodeJS.Timeout | undefined;
relay.on('phase', (phase) => {
  if (phase === 'streaming' && !inCall) {
    inCall = true;
    sounds.play('join');
  } else if (phase === 'connecting') {
    clearTimeout(leaveTimer);
  } else if (phase === 'idle') {
    if (inCall) leaveTimer = setTimeout(() => sounds.play('leave'), 0);
    inCall = false;
  }
});

relay.on('phase', (phase, message) => {
  log('relay', `${phase}: ${message}`);
  ui.stream.setPhase(phase, message);
  ui.setStatus(message);
  if (phase === 'idle') ui.setStats('');
  const live = relay.active;
  ui.browser.setVoice(phase !== 'idle' && live ? { phase, message, channel: live.name, id: live.id } : null);
  ui.stream.setTarget(phase !== 'idle' && live ? live.name : null);
  if (phase === 'idle') ui.stream.setHealth(undefined);
  ui.setVoiceState(phase);
  ui.goLive.setInCall(phase === 'streaming' || screenShare.state !== 'off');
  ui.goLive.setLimits(streamLimits());
  if (phase === 'idle' && liveWanted) stopLive();
  if (phase === 'idle') autoLiveFor = undefined;
  // Go live by itself once per joined call (a manual stop holds until the next join).
  if (phase === 'streaming' && live && cfg.goLive.onJoin && autoLiveFor !== live.id) {
    autoLiveFor = live.id;
    if (!liveWanted && screenShare.state !== 'live' && screenShare.state !== 'starting') {
      log('golive', 'going live on join');
      startLive();
    }
  }
});
// ---------- Go Live: the visuals or a camera as a screen share in the call ----------

const screenShare = new GoLive(gateway);
const video = new H264Encoder();
const usage = new UsageMonitor();
/** Going live was asked for (until stopped or it fails for good). */
let liveWanted = false;
let liveFormat: VideoFormat | undefined;
let wasLive = false;
/** Who is watching (user ids), and everyone who has, this stream (a new one gets a keyframe). */
let viewerIds: string[] = [];
let seenViewers = new Set<string>();
/** The call that went live by itself on join (once per join). */
let autoLiveFor: string | undefined;
/** The last frame sent to the encoder (for the stream's preview image). */
let lastFrame: Buffer | undefined;
let previewTimer: NodeJS.Timeout | undefined;
/** Discord's preview of the stream (the image shown before watching): soon after going live, then every 5 min. */
const PREVIEW_FIRST_MS = 4000;
const PREVIEW_EVERY_MS = 5 * 60 * 1000;
/** Changes to it are sent sooner, but not more often than this. */
const PREVIEW_MIN_MS = 15_000;
const PREVIEW_WIDTH = 640;
let previewAt = 0;
const songOverlay = new SongOverlay();
/** The song card on the stream (newest finished image), when it is on. */
let cardLayer: OverlayImage | undefined;
songOverlay.onReady = (image) => {
  if (overlayTimer && cfg.goLive.overlay) cardLayer = image;
};
const lyricsOverlay = new LyricsOverlay();
let overlayTimer: NodeJS.Timeout | undefined;
/** What the stream shows: '' for the visuals, else a camera name. Only what's on air (and, while
 * switching, the next source) runs. */
const mixer = new VideoMixer();
const cameras = new Map<string, CameraCapture>();
mixer.onOutput = (frame, at) => {
  if (screenShare.state !== 'live') return;
  lastFrame = frame;
  video.write(frame, at);
};
mixer.onRelease = (id) => stopSource(id);

/** Starts producing frames from a source at the stream's format. False if it can't. */
function startSource(id: string, f: VideoFormat): boolean {
  if (id === '') {
    return ui.background.setOutput({
      width: f.width,
      height: f.height,
      fps: f.fps,
      onFrame: (frame, at) => mixer.push('', frame, at),
    });
  }
  let cam = cameras.get(id);
  if (!cam) {
    const c = new CameraCapture(id);
    c.on('frame', (frame: Buffer, at: number) => mixer.push(id, frame, at));
    c.on('error', (message: string) => cameraFailed(id, message));
    cameras.set(id, c);
    cam = c;
  }
  void cam.start(f);
  return true;
}

function stopSource(id: string): void {
  if (id === '') ui.background.setOutput(undefined);
  else cameras.get(id)?.stop();
}

function stopAllSources(): void {
  ui.background.setOutput(undefined);
  for (const c of cameras.values()) c.stop();
}

/** A camera stopped or would not open: drop a switch to it, or fall back to the visuals. */
function cameraFailed(id: string, message: string): void {
  if (!liveWanted || !liveFormat) return;
  const text = `Camera "${id}": ${message}`;
  log('golive', text);
  if (mixer.target !== id) return; // already switched away
  if (mixer.pending === id && mixer.current !== undefined) {
    // Still switching to it: stay on what's on air.
    mixer.switchTo(mixer.current, 'cut', 0);
    ui.goLive.setState(screenShare.state, text);
    return;
  }
  if (ui.background.available && startSource('', liveFormat)) {
    mixer.switchTo('', 'cut', 0);
    refreshPreview();
    ui.goLive.setState(screenShare.state, `${text}. Showing the visuals instead`);
  } else {
    failLive(text);
  }
}

/** Switches the stream to the source in the settings, with the chosen transition. */
function switchSource(): void {
  const to = cfg.goLive.source;
  if (!liveFormat || mixer.target === to) return;
  if (!startSource(to, liveFormat)) {
    ui.goLive.setState(screenShare.state, 'The visuals could not start (GPU renderer)');
    return;
  }
  log('golive', `switching to ${to || 'the visuals'} (${cfg.goLive.transition}${cfg.goLive.transition === 'cut' ? '' : ` ${cfg.goLive.transitionMs} ms`})`);
  mixer.switchTo(to, cfg.goLive.transition, cfg.goLive.transitionMs);
  refreshPreview(cfg.goLive.transitionMs + 2000); // the warning depends on the source
}

/**
 * What Discord lets this account stream at in the current call. Nitro (and Classic) raise it to
 * 1440p 60; a server at boost level 2 or 3 gives everyone 1080p 60; otherwise 720p 30.
 */
function streamLimits(): GoLiveLimits {
  const nitro = gateway.premiumType; // 0 none, 1 Classic, 2 Nitro, 3 Basic
  const boost = relay.active ? directory.streamAccess(relay.active).boostTier : 0;
  if (nitro === 1 || nitro === 2) return { maxHeight: 1440, maxFps: 60, note: 'Nitro: up to 1440p at 60 fps' };
  if (boost >= 2) return { maxHeight: 1080, maxFps: 60, note: `Server boost level ${boost}: up to 1080p at 60 fps` };
  return { maxHeight: 720, maxFps: 30, note: `${nitro === 3 ? 'Nitro Basic' : 'No Nitro'}: up to 720p at 30 fps` };
}

/** The stream format from the settings, within the limits. Auto bitrate scales with pixels per second. */
function liveFormatOf(): VideoFormat {
  const l = streamLimits();
  const height = Math.min(cfg.goLive.height, l.maxHeight);
  const fps = Math.min(cfg.goLive.fps, l.maxFps);
  const width = Math.round((height * 16) / 9 / 2) * 2;
  const auto = Math.round(Math.min(8000, Math.max(1500, (width * height * fps) / 12000)) / 100) * 100;
  return { width, height, fps, kbps: cfg.goLive.kbps || auto };
}

/**
 * Brings the sources and encoder in line with the settings: a new format restarts the source at
 * that size (and the encoder, if live) and tells Discord; a new source alone is a transition.
 */
function applyLiveFormat(): void {
  const f = liveFormatOf();
  const same = liveFormat && f.width === liveFormat.width && f.fps === liveFormat.fps && f.kbps === liveFormat.kbps;
  if (same) return switchSource();
  liveFormat = f;
  stopAllSources();
  const source = cfg.goLive.source;
  mixer.reset(source);
  mixer.width = f.width;
  updateOverlay(true);
  if (!startSource(source, f)) return failLive('The GPU renderer could not start');
  screenShare.setVideo(f);
  if (screenShare.state === 'live') restartEncoder();
}

function restartEncoder(): void {
  if (liveFormat) void video.start(liveFormat);
}

function startLive(): void {
  const target = relay.active;
  if (!target) return ui.goLive.setState('error', 'Join a call first');
  if (!directory.streamAccess(target).allowed) return failLive('No permission to stream in this channel (needs Video)');
  liveWanted = true;
  liveFormat = undefined;
  applyLiveFormat();
  if (!liveWanted) return;
  screenShare.start(target, liveFormat!);
}

function stopLive(): void {
  liveWanted = false;
  screenShare.stop();
  endLiveMedia();
}

/** Stops encoding and the stream's sources (the window's background carries on if shown). */
function endLiveMedia(): void {
  video.stop();
  liveFormat = undefined;
  lastFrame = undefined;
  clearTimeout(previewTimer);
  updateOverlay();
  stopAllSources();
  mixer.reset(undefined);
  if (wasLive) sounds.play('streamEnd');
  wasLive = false;
}

function failLive(message: string): void {
  log('golive', message);
  liveWanted = false;
  screenShare.stop(false);
  endLiveMedia();
  ui.goLive.setState('error', message);
  ui.setLiveState('error', []);
}

/** Viewer names for the status bar badge (names may arrive after the ids). */
function showViewers(): void {
  const guildId = relay.active?.guildId;
  ui.setLiveState(screenShare.state, viewerIds.map((id) => directory.displayName(id, guildId)));
}

/** Sends a new preview soon: what it should show has changed. */
function refreshPreview(afterMs = 1000): void {
  if (screenShare.state !== 'live') return;
  clearTimeout(previewTimer);
  previewTimer = setTimeout(uploadPreview, Math.max(afterMs, previewAt + PREVIEW_MIN_MS - Date.now()));
}

/** Uploads a frame of the stream as Discord's preview image, then schedules the next. */
function uploadPreview(): void {
  clearTimeout(previewTimer);
  const key = screenShare.key;
  const f = liveFormat;
  if (screenShare.state !== 'live' || !key || !f || !lastFrame || !token) return;
  previewTimer = setTimeout(uploadPreview, PREVIEW_EVERY_MS);
  previewAt = Date.now();
  if (mixer.current !== mixer.target) refreshPreview(); // mid-switch: again once that is over
  // Also while switching to or from the visuals, which may be in the picture then.
  const warn = cfg.goLive.flashWarning && (mixer.current === '' || mixer.target === '');
  let banner: string | undefined;
  try {
    if (warn) banner = flashWarning(PREVIEW_WIDTH);
  } catch (e) {
    return log('golive', `stream preview not sent: ${errorText(e)}`); // better none than one without the warning
  }
  jpegFromFrame(Buffer.from(lastFrame), f.width, f.height, PREVIEW_WIDTH, banner)
    .then((jpeg) => api('POST', `/streams/${key}/preview`, { thumbnail: `data:image/jpeg;base64,${jpeg.toString('base64')}` }, { Authorization: token }))
    .then(() => log('golive', `stream preview updated${banner ? ' (with the flashing lights warning)' : ''}`))
    .catch((e) => log('golive', `stream preview failed: ${(e as Error).message}`));
}

/**
 * The media sessions the app may use: with Now Playing's whitelist on, only the ticked apps. The
 * panel, the Discord status, lyrics and the stream's song card all go through this.
 */
function allowedSessions(): MediaSession[] {
  const np = cfg.nowPlaying;
  return mediaSessions.filter((s) => !np.whitelist || np.apps.includes(s.app));
}

/** The song for the overlay and lyrics: the one playing (the panel's app first), and where it is now. */
function currentSession(): { s: MediaSession; positionMs: number } | undefined {
  const allowed = allowedSessions();
  const s = allowed.find((x) => x.app === shownApp && x.status === 'playing')
    ?? allowed.find((x) => x.status === 'playing')
    ?? allowed.find((x) => x.app === shownApp && x.status === 'paused');
  if (!s || !s.title) return undefined;
  return { s, positionMs: s.positionMs + (s.status === 'playing' ? Date.now() - s.updatedAt : 0) };
}

function streamSong(): OverlaySong | undefined {
  const c = currentSession();
  if (!c) return undefined;
  const s = c.s;
  return { title: s.title, artist: s.artist, positionMs: c.positionMs, durationMs: s.durationMs, coverKey: s.coverKey, cover: covers.get(s.coverKey) };
}

// ---------- lyrics ----------

const lyricsFinder = new LyricsFinder();
/** The song the lyrics are for, and its lyrics once found. */
let lyricsFor = '';
let lyricsNow: Lyrics | undefined;
let lyricsLooking = false;

/**
 * The current song's timed lines, the one being sung (-1 before the first) and the timing-adjusted
 * position. Only songs from the apps Now Playing allows (its whitelist) get lyrics.
 */
function lyricsState(): { key: string; lines: Lyrics['lines']; index: number; ms: number } | undefined {
  const c = currentSession();
  if (!c) return undefined;
  const key = [c.s.app, c.s.title, c.s.artist, Math.round(c.s.durationMs / 1000)].join('\u0001');
  if (key !== lyricsFor) {
    lyricsFor = key;
    lyricsNow = undefined;
    lyricsLooking = true;
    log('lyrics', 'looking up lyrics for the current song');
    void lyricsFinder.find({ title: c.s.title, artist: c.s.artist, album: c.s.album, durationMs: c.s.durationMs })
      .then((l) => {
        if (lyricsFor !== key) return;
        lyricsNow = l;
        lyricsLooking = false;
      });
  }
  const lines = lyricsNow?.lines;
  if (!lines?.length) return undefined;
  const ms = c.positionMs - cfg.lyrics.offsetMs;
  return { key, lines, index: lineAt(lines, ms), ms };
}

/** What the app's lyrics panel shows (asked each frame while it is on). */
function appLyrics(): LyricsSource {
  if (!currentSession()) return { message: 'Nothing playing' };
  const st = lyricsState();
  if (st) return st;
  return { message: lyricsLooking ? 'Looking up lyrics\u2026' : lyricsNow?.instrumental ? 'Instrumental' : 'No synced lyrics for this song' };
}
ui.browser.lyrics.setSource(appLyrics);

/** The layers drawn over each stream frame: the song card, then the lyrics. */
function overlayLayers(): FrameOverlay[] {
  const f = liveFormat;
  if (!f) return [];
  const card = cfg.goLive.overlay ? cardLayer : undefined;
  const out: FrameOverlay[] = card ? [card] : [];
  if (cfg.lyrics.stream) {
    out.push(...lyricsOverlay.layers(lyricsState(), {
      frameW: f.width, frameH: f.height, scale: cfg.goLive.overlayScale, opacity: cfg.goLive.overlayOpacity, cardTop: card?.y,
    }));
  }
  return out;
}

/**
 * Keeps the overlays on the stream while live with either on: the card is redrawn (at most
 * 4 times a second) only when what it shows changes; the lyrics move every frame.
 */
function updateOverlay(now = false): void {
  const on = liveWanted && !!liveFormat && (cfg.goLive.overlay || cfg.lyrics.stream);
  if (!on) {
    clearInterval(overlayTimer);
    overlayTimer = undefined;
    mixer.setOverlay(undefined);
    cardLayer = undefined;
    applyNowPlaying();
    return;
  }
  const draw = () => {
    const f = liveFormat;
    cardLayer = f && cfg.goLive.overlay
      ? songOverlay.render(streamSong(), f.width, f.height, cfg.goLive.overlayScale, cfg.goLive.overlayOpacity)
      : undefined;
  };
  if (!overlayTimer) {
    overlayTimer = setInterval(draw, 250);
    mixer.setOverlay(overlayLayers);
    applyNowPlaying();
  }
  if (now || overlayTimer) draw();
}

screenShare.on('state', (state: GoLiveState, message: string) => {
  ui.goLive.setState(state, message);
  ui.goLive.setInCall(!!relay.active);
  directory.setSelfStreaming(state === 'live');
  if (state === 'live') {
    restartEncoder(); // starts on a keyframe
    clearTimeout(previewTimer);
    previewTimer = setTimeout(uploadPreview, PREVIEW_FIRST_MS);
    setTimeout(() => {
      if (screenShare.state !== 'live') return;
      const s = screenShare.takeStats();
      log('golive', `first 5 s: ${s.frames} frames, dropped ${s.dropped}; ${s.detail}`);
    }, 5000);
    if (!wasLive) sounds.play('streamStart');
    wasLive = true;
  } else if (state === 'off' || state === 'error') {
    liveWanted = false;
    endLiveMedia();
    viewerIds = [];
    seenViewers = new Set();
  }
  showViewers();
});
/**
 * Adaptive bitrate: follows Discord's bandwidth estimate and packet loss for our video, down
 * quickly when the connection struggles and back up slowly, never above the bitrate picked.
 * Each change hands over to a new encoder on a keyframe (no gap).
 */
const ABR_FLOOR = 500;
let abrChangedAt = 0;
function adaptBitrate(estimate: number | undefined, loss: number | undefined): void {
  const f = liveFormat;
  if (!f || screenShare.state !== 'live' || !video.running) return;
  const ceiling = f.kbps;
  const cur = video.kbps ?? ceiling;
  if (!cfg.goLive.adaptive) {
    if (cur !== ceiling) video.setBitrate(ceiling);
    return;
  }
  const now = Date.now();
  let want = cur;
  let why = '';
  if (loss !== undefined && loss > 0.08) {
    want = cur * 0.75;
    why = `${Math.round(loss * 100)}% loss`;
  } else if (estimate !== undefined && estimate * 0.9 < cur) {
    want = estimate * 0.85;
    why = `estimate ${estimate} kbps`;
  } else if (cur < ceiling && (loss ?? 0) < 0.02 && now - abrChangedAt > 8000) {
    want = Math.min(cur * 1.25, estimate !== undefined ? estimate * 0.85 : Infinity);
    why = 'connection recovered';
  }
  want = Math.max(ABR_FLOOR, Math.min(ceiling, Math.round(want / 100) * 100));
  if (Math.abs(want - cur) < Math.max(100, cur * 0.1)) return;
  if (now - abrChangedAt < (want < cur ? 1500 : 8000)) return;
  if (video.setBitrate(want)) {
    abrChangedAt = now;
    log('golive', `bitrate ${cur} -> ${want} kbps (${why})`);
  }
}
/** The screenshare section of the health panel, once a second while streaming. */
setInterval(() => {
  const f = liveFormat;
  if (screenShare.state !== 'live' || !f) return ui.stream.setStreamStats(undefined);
  const s = screenShare.takeSecond();
  ui.stream.setStreamStats({
    viewers: viewerIds.length, width: f.width, height: f.height, fps: f.fps, sentFps: s.fps,
    encoder: video.encoder ?? '–', sentKbps: s.kbps, targetKbps: video.kbps ?? f.kbps, pickedKbps: f.kbps,
    adaptive: cfg.goLive.adaptive, estimateKbps: s.estimateKbps, loss: s.loss, dropped: s.dropped,
  });
}, 1000);
screenShare.on('feedback', (estimate: number | undefined, loss: number | undefined) => adaptBitrate(estimate, loss));

screenShare.on('viewers', (ids: string[]) => {
  // Someone new: a keyframe now, so their picture starts at once instead of at the next one.
  const fresh = ids.filter((id) => !seenViewers.has(id));
  for (const id of fresh) seenViewers.add(id);
  if (fresh.length && screenShare.state === 'live' && video.keyframe()) log('golive', `new viewer: keyframe sent early`);
  viewerIds = ids;
  showViewers();
});
video.on('frame', (au: Buffer, _key: boolean, at: number) => screenShare.sendFrame(au, at));
video.on('encoder', (name: string) => log('golive', `video encoder: ${name}`));
video.on('error', (message: string) => failLive(message));
setInterval(() => {
  if (screenShare.state !== 'live') return;
  const s = screenShare.takeStats();
  log('golive', `last 30 s: ${s.frames} frames, avg ${Math.round(s.kbps / 30)} kbps, dropped ${s.dropped}; ${s.detail}`);
}, 30000);
directory.on('changed', () => {
  ui.goLive.setLimits(streamLimits());
  if (viewerIds.length) showViewers();
  if (liveWanted) applyLiveFormat(); // e.g. the server's boost level changed
});
ui.goLive.onToggle = (on) => (on ? startLive() : stopLive());
ui.goLive.onChanged = (s) => {
  if (s.flashWarning !== cfg.goLive.flashWarning) refreshPreview();
  cfg.goLive = s;
  saveConfig(cfg);
  log('golive', `settings ${s.height}p ${s.fps} fps ${s.kbps ? `${s.kbps} kbps` : 'auto bitrate'}, `
    + `source ${s.source || 'the visuals'}, ${s.transition} ${s.transitionMs} ms${s.onJoin ? ', live on join' : ''}`);
  if (liveWanted) applyLiveFormat();
  updateOverlay(true);
};
/** Looks for cameras (virtual ones included). */
function findCameras(): void {
  void listCameras().then((names) => {
    log('golive', `cameras: ${names.length ? names.join(', ') : 'none'}`);
    ui.goLive.setCameras(names);
  });
}
ui.goLive.onRefreshCameras = findCameras;
findCameras();
usage.on('usage', (cpu: number, gpu?: number) => ui.setUsage(cpu, gpu));
usage.start();

relay.on('inputError', (message: string) => ui.stream.setPhase('error', `Audio input: ${message} (retrying)`));
relay.on('frame', (f) => {
  ui.stream.pushFrame(f);
  ui.browser.pushFrame(f);
  ui.background.push(f, 1 / 30);
});
ui.background.onLog = (m) => log('ui', m);
if (!ui.background.available) log('ui', `light show unavailable: ${ui.background.problem}`);
ui.onBackgroundChanged = (s) => {
  cfg.background = s;
  saveConfig(cfg);
  relay.setSpectrumEnabled(needsSpectrum(cfg.visualizers));
  log('ui', `background ${s.enabled ? `on: ${s.effect}, panels ${Math.round(s.opacity * 100)}%` : 'off'}`);
};
/**
 * App lag: how late a 20 ms timer on the main thread fires (worst per second). The audio packets
 * go out from this thread too, so when it runs late they bunch up (input gaps, jitter).
 */
let lagWorst = 0;
let lagLast = performance.now();
setInterval(() => {
  const now = performance.now();
  lagWorst = Math.max(lagWorst, now - lagLast - 20);
  lagLast = now;
}, 20);
relay.on('health', (h) => {
  h.appLagMs = Math.max(0, Math.round(lagWorst));
  lagWorst = 0;
  ui.stream.setHealth(h);
  const ping = h.udpPing ?? h.wsPing;
  ui.setStats([`${h.sendKbps} kbps`, `${h.packetsPerSec} pkt/s`, ping !== undefined ? `${Math.round(ping)} ms` : '', h.e2ee ?? '']
    .filter(Boolean).join('  |  '));
});
gateway.on('status', (text: string) => {
  ui.browser.setLive(text);
  ui.setStatus(text);
});
gateway.on('resumed', () => ui.browser.setLive(''));
gateway.on('ready', (d: any) => {
  rejoinLastCall();
  ui.browser.setLive('');
  ui.setStatus(`Signed in as ${d.user.username}`);
  ui.browser.setAccount(d.user.global_name || d.user.username, avatarUrl(d.user));
});

let deviceTimer: NodeJS.Timeout | undefined;
let deviceScan = 0;
/** `waitMs`: how long to keep looking for the saved input before using another one. */
async function loadDevices(waitMs = 0): Promise<void> {
  clearTimeout(deviceTimer);
  const scan = ++deviceScan;
  const again = () => { deviceTimer = setTimeout(() => void loadDevices(waitMs - 3000), 3000); };
  try {
    const list = await listAudioDevices();
    if (scan !== deviceScan) return; // a newer scan, or an input was picked meanwhile
    log('audio', `devices: ${list.join(' | ')}`);
    if (waitMs > 0 && cfg.device && !list.includes(cfg.device)) {
      ui.setStatus(`Waiting for ${cfg.device}…`);
      return again();
    }
    if (!cfg.device || !list.includes(cfg.device)) {
      // Default to VoiceMeeter's B3 bus (or the like on other systems).
      cfg.device = defaultDevice(list) ?? cfg.device;
      if (cfg.device) saveConfig(cfg);
    }
    ui.stream.setDevices(list, cfg.device);
    if (cfg.device && list.includes(cfg.device)) relay.setInput(cfg.device, cfg.bitrate);
  } catch (e) {
    if (scan !== deviceScan) return;
    log('audio', 'device scan failed:', errorText(e));
    if (waitMs > 0 && cfg.device) return again();
    ui.stream.setPhase('error', errorText(e));
  }
}

ui.stream.onRefreshDevices = () => void loadDevices();
ui.stream.onDeviceChanged = (device) => {
  clearTimeout(deviceTimer);
  deviceScan++;
  cfg.device = device;
  saveConfig(cfg);
  relay.setInput(device, cfg.bitrate);
};
ui.stream.onBitrateChanged = (kbps) => {
  if (kbps === cfg.bitrate) return;
  cfg.bitrate = kbps;
  saveConfig(cfg);
  if (cfg.device) relay.setInput(cfg.device, kbps);
};

// The analyzer's spectrum is needed by the spectrum views and by the animated background.
const needsSpectrum = (ids: string[]) => ids.includes('spectrum') || ids.includes('spectrogram') || cfg.background.enabled;
ui.onVisualizersChanged = (ids) => {
  cfg.visualizers = ids as Visualizer[];
  ui.stream.setVisualizers(ids);
  cfg.layout = ui.stream.layout() as LayoutConfig;
  saveConfig(cfg);
  relay.setSpectrumEnabled(needsSpectrum(ids));
  applySpectrograms();
};
ui.stream.onLayoutChanged = (layout) => {
  cfg.layout = layout as LayoutConfig;
  saveConfig(cfg);
};
ui.onLockChanged = (locked) => {
  cfg.layout = { ...(ui.stream.layout() as LayoutConfig), locked };
  saveConfig(cfg);
};
ui.onXYTrailsChanged = (level) => {
  cfg.xyTrails = level;
  saveConfig(cfg);
};

// ---------- presets ----------

const showPresets = () => ui.showPresets(cfg.presets.map((p) => p.name));
ui.onSavePreset = (name) => {
  cfg.presets = [...cfg.presets.filter((p) => p.name !== name), { name, settings: snapshot(cfg) }];
  saveConfig(cfg);
  showPresets();
  log('app', `preset saved: ${name}`);
};
ui.onUpdatePreset = (name) => {
  const p = cfg.presets.find((x) => x.name === name);
  if (!p) return;
  p.settings = snapshot(cfg);
  saveConfig(cfg);
  log('app', `preset updated: ${name}`);
};
ui.onRenamePreset = (from, to) => {
  const p = cfg.presets.find((x) => x.name === from);
  if (!p || cfg.presets.some((x) => x.name === to)) return;
  p.name = to;
  saveConfig(cfg);
  showPresets();
};
ui.onDeletePreset = (name) => {
  cfg.presets = cfg.presets.filter((p) => p.name !== name);
  saveConfig(cfg);
  showPresets();
  log('app', `preset deleted: ${name}`);
};
ui.onLoadPreset = (name) => {
  const p = cfg.presets.find((x) => x.name === name);
  if (!p) return;
  ui.stream.collapse();
  applyPreset(cfg, p);
  saveConfig(cfg);
  applySettings();
  refreshPreview(); // the preset may change its warning
  void loadDevices(); // switches the input (and bitrate) if the preset's differ
  ui.setStatus(`Loaded preset ${name}`);
  log('app', `preset loaded: ${name}`);
};

/** Has the analyzer make columns only for spectrograms on screen (card shown, or expanded). */
const applySpectrograms = () =>
  relay.setSpectrograms({
    card: cfg.visualizers.includes('spectrogram') ? cfg.spectrograms.card : undefined,
    expanded: ui.stream.expandedId === 'spectrogram' ? cfg.spectrograms.expanded : undefined,
  });
ui.stream.onExpandedChanged = () => applySpectrograms();
ui.onSpectrogramsChanged = (card, expanded) => {
  cfg.spectrograms = { card, expanded };
  saveConfig(cfg);
  applySpectrograms();
  log('ui', `spectrograms: card ${JSON.stringify(card)}, expanded ${JSON.stringify(expanded)}`);
};
ui.onGateChanged = (g) => {
  cfg.silenceGate = g;
  saveConfig(cfg);
  relay.setSilenceGate(g.enabled, g.thresholdDb, g.holdMs);
};
ui.onLyricsChanged = (l) => {
  cfg.lyrics = l;
  saveConfig(cfg);
  log('lyrics', `app ${l.app ? `on, ${l.appBefore}+1+${l.appAfter} lines, ${l.appSize}` : 'off'}; `
    + `screenshare ${l.stream ? `on, ${l.streamBefore}+1+${l.streamAfter} lines` : 'off'}; ${l.animation} scroll, ${l.fill} highlight, `
    + `background vocals ${l.backing}, wrap ${l.wrap ? 'on' : 'off'}; timing ${l.offsetMs} ms`);
  ui.goLive.setLyricsOnStream(l.stream);
  lyricsOverlay.setSettings(l);
  applyNowPlaying();
  updateOverlay(true);
};
ui.goLive.onLyricsOnStream = (on) => {
  ui.showLyrics({ ...cfg.lyrics, stream: on });
  ui.onLyricsChanged({ ...cfg.lyrics, stream: on });
};
ui.onLevellerChanged = (l) => {
  cfg.leveller = l;
  saveConfig(cfg);
  relay.setLeveller(l.enabled, l.targetLufs, l.strength);
};
ui.onLimiterChanged = (l) => {
  cfg.limiter = l;
  saveConfig(cfg);
  relay.setLimiter(l.enabled, l.ceilingDb, l.releaseMs);
};
ui.onPauseAloneChanged = (on) => {
  cfg.pauseWhenAlone = on;
  saveConfig(cfg);
  relay.setPauseWhenAlone(on);
};
ui.onTrailsChanged = (level) => {
  cfg.goniometerTrails = level;
  saveConfig(cfg);
};
ui.onWaveformWindowChanged = (ms) => {
  cfg.waveformWindowMs = ms;
  saveConfig(cfg);
};
ui.onScopeWindowChanged = (ms) => {
  cfg.scopeWindowMs = ms;
  saveConfig(cfg);
};
relay.on('serverMute', (muted: boolean, deafened: boolean) => {
  ui.stream.setServerMuted(muted, deafened);
  ui.browser.setServerMuted(muted, deafened);
});
relay.on('bitrate', (sending: number, picked: number) => ui.stream.setSendingBitrate(sending, picked));
ui.onForceBitrateChanged = (on) => {
  cfg.forceChannelBitrate = on;
  saveConfig(cfg);
  relay.setForceChannelBitrate(on);
};
ui.onScopeTrailsChanged = (level) => {
  cfg.scopeTrails = level;
  saveConfig(cfg);
};
ui.onMiniWaveformChanged = (on) => {
  cfg.miniWaveform = on;
  saveConfig(cfg);
};
// Now playing: what the system says is playing, shown under the voice panel.
const media = new MediaWatcher();
const covers = new Map<string, Buffer>(); // recent covers by key, so switching sessions shows one at once
let mediaSessions: MediaSession[] = [];
let shownApp: string | undefined;
// "Listening to <track>" on the profile, from the track the panel shows (so the whitelist applies).
// Sent only when the track or play state changes, and at most every 5 s (Discord limits presence updates).
let presenceKey = '';
let presenceTimer: NodeJS.Timeout | undefined;
let presenceSentAt = 0;
let presenceStart = 0;
const updatePresence = (s: MediaSession | undefined) => {
  const playing = cfg.nowPlayingPresence && s?.status === 'playing' && s.title ? s : undefined;
  const key = playing ? `${playing.app}|${playing.title}|${playing.artist}` : '';
  // When the track started, by the player's clock: moves when you seek.
  const start = playing ? Date.now() - (playing.positionMs + (Date.now() - playing.updatedAt)) : 0;
  if (key === presenceKey && Math.abs(start - presenceStart) < 3000) return;
  presenceKey = key;
  presenceStart = start;
  clearTimeout(presenceTimer);
  presenceTimer = setTimeout(() => {
    presenceSentAt = Date.now();
    if (!playing) return gateway.setActivities([]);
    gateway.setActivities([{
      type: 2, // Listening
      name: playing.title.slice(0, 128),
      details: playing.title.slice(0, 128),
      state: (playing.artist || appName(playing.app)).slice(0, 128),
      ...(playing.durationMs > 0 ? { timestamps: { start, end: start + playing.durationMs } } : {}),
    }]);
  }, Math.max(0, presenceSentAt + 5000 - Date.now()));
};
const showMedia = () => {
  const np = cfg.nowPlaying;
  const allowed = np.enabled ? allowedSessions() : [];
  const playing = allowed.filter((s) => s.status === 'playing');
  // Stay on the current app while it plays (or nothing else does); else the first one playing.
  const current = allowed.find((s) => s.app === shownApp);
  const pick = current && (current.status === 'playing' || !playing.length) ? current : (playing[0] ?? allowed[0]);
  shownApp = pick?.app;
  ui.browser.media.setMedia(pick && { ...pick, appName: appName(pick.app) });
  updatePresence(pick);
  const cover = pick && covers.get(pick.coverKey);
  if (pick && cover) ui.browser.media.setCover(pick.coverKey, cover);
};
media.on('sessions', (list: MediaSession[]) => {
  mediaSessions = list;
  const fresh = list.filter((s) => !(s.app in cfg.nowPlaying.seen));
  if (fresh.length) {
    for (const s of fresh) {
      cfg.nowPlaying.seen[s.app] = appName(s.app);
      log('media', `new app seen playing: ${s.app}`);
    }
    saveConfig(cfg);
    ui.showNowPlaying(cfg.nowPlaying, cfg.nowPlaying.seen);
  }
  showMedia();
});
media.on('cover', (key: string, data: Buffer) => {
  covers.set(key, data);
  if (covers.size > 20) covers.delete(covers.keys().next().value!);
  ui.browser.media.setCover(key, data);
});
ui.browser.media.onAction = (action, app, arg) => media.command(action, app, arg);
const applyNowPlaying = () => {
  // The stream's song overlay needs the watcher too.
  if (cfg.nowPlaying.enabled || overlayTimer || cfg.lyrics.app) media.start();
  else media.stop();
  showMedia();
};
ui.browser.onStatusChanged = (status, text) => {
  cfg.presenceStatus = status;
  cfg.customStatus = text;
  saveConfig(cfg);
  gateway.setStatus(status, text);
  log('app', `status ${status}${text ? ' with custom text' : ''}`);
};
ui.onPresenceChanged = (on) => {
  cfg.nowPlayingPresence = on;
  saveConfig(cfg);
  showMedia();
};
ui.onNowPlayingChanged = (s) => {
  cfg.nowPlaying = { ...cfg.nowPlaying, ...s };
  saveConfig(cfg);
  applyNowPlaying();
};

// Theme: fixed, or following the system's light / dark mode (checked every few seconds).
let stopThemeWatch: (() => void) | undefined;
const applyThemeMode = (mode: Config['theme']) => {
  stopThemeWatch?.();
  stopThemeWatch = undefined;
  if (mode !== 'system') return ui.setTheme(mode);
  ui.setTheme(systemPrefersLightNow() ? 'light' : 'dark'); // at once, so the window never flashes
  stopThemeWatch = watchSystemTheme((light) => ui.setTheme(light ? 'light' : 'dark'));
};
ui.onThemeModeChanged = (mode) => {
  cfg.theme = mode;
  saveConfig(cfg);
  ui.showThemeMode(mode);
  applyThemeMode(mode);
  log('ui', `theme ${mode}`);
};
ui.onColorsChanged = (c) => {
  cfg.colors = c;
  saveConfig(cfg);
};

ui.onSpectrumColorsChanged = (on) => {
  cfg.spectrumColors = on;
  saveConfig(cfg);
};
ui.onResetLoudness = () => relay.resetLoudness();

// mute, mono, fade
const toggleMute = (muted: boolean) => relay.setMuted(muted);
ui.onMuteToggled = toggleMute;
ui.browser.onMuteToggled = toggleMute;
relay.on('muted', (muted: boolean) => {
  sounds.play(muted ? 'mute' : 'unmute');
  ui.setMuted(muted);
  ui.setStatus(muted ? 'Muted' : relay.active ? `Connected to ${relay.active.name}` : 'Unmuted');
});
ui.onMonoChanged = (mono) => {
  cfg.mono = mono;
  saveConfig(cfg);
  relay.setMono(mono);
};
// Gain applies live while dragging; the config is written once the slider settles.
let gainSaveTimer: NodeJS.Timeout | undefined;
ui.stream.onGainChanged = (db) => {
  cfg.gainDb = db;
  relay.setGain(db);
  clearTimeout(gainSaveTimer);
  gainSaveTimer = setTimeout(() => {
    saveConfig(cfg);
    log('relay', `gain ${db >= 0 ? '+' : ''}${db.toFixed(1)} dB`);
  }, 500);
};
ui.onSoundsChanged = (enabled, volume) => {
  cfg.soundEffects = enabled;
  cfg.soundVolume = volume;
  saveConfig(cfg);
  sounds.configure(enabled, volume);
  if (enabled) setTimeout(() => sounds.play('unmute'), 400); // a preview at the new volume
};
ui.onBuffersChanged = (captureMs, encoderBlockMs) => {
  cfg.captureBufferMs = captureMs;
  cfg.encoderBlockMs = encoderBlockMs;
  saveConfig(cfg);
  relay.setBuffers({ captureMs, encoderBlockMs });
};
ui.onFadeChanged = (enabled, ms) => {
  cfg.fadeOnMute = enabled;
  cfg.fadeMs = ms;
  saveConfig(cfg);
  relay.setFade(enabled, ms);
};
ui.onHealthPanelChanged = (on) => {
  cfg.healthPanel = on;
  saveConfig(cfg);
};

// ---------- shutdown ----------

let shuttingDown = false;
async function shutdown(): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  log('app', 'shutting down');
  if (relay.active) rememberCall(); // rejoined on the next start (if that is soon)
  stopLive(); // tells Discord the stream ended
  usage.stop();
  sounds.stop();
  media.stop();
  ui.background.destroy();
  ui.window.hide();
  await relay.shutdown(); // leaves voice (sends the "left channel" update) and stops ffmpeg
  await gateway.destroy(); // then closes the gateway with a normal close
  log('app', 'gateway closed, quitting');
  app.quit();
  process.exit(0);
}

ui.onClose = () => void shutdown();
ui.onQuit = () => void shutdown();

const showAutostart = async () => ui.showAutostart(canAutostart ? await autostartOn() : undefined);
ui.onFileMenu = () => void showAutostart();
ui.onAutostartChanged = async (on) => {
  try {
    await setAutostart(on);
  } catch (e) {
    log('app', 'launch on startup not changed:', errorText(e));
    ui.setStatus(`Launch on startup was not changed: ${errorText(e)}`);
  }
  void showAutostart();
};
void repairAutostart().then(showAutostart);

// ---------- updates ----------

let update: Update | undefined;
/** `asked`: from the menu, so the answer is always shown, also for a version dismissed before. */
async function checkUpdates(asked = false): Promise<void> {
  if (!asked && !cfg.checkUpdates) return;
  try {
    update = await findUpdate();
    log('app', update ? `version ${update.version} is available (this is ${VERSION})` : `version ${VERSION} is the newest`);
    const show = update && (asked || update.version !== cfg.dismissedUpdate);
    ui.stream.setUpdate(show ? `Version ${update!.version} is available. You have ${VERSION}.` : undefined);
    if (asked && !update) ui.setStatus(`You have the newest version (${VERSION})`);
  } catch (e) {
    log('app', 'update check failed:', errorText(e));
    if (asked) ui.setStatus(`Could not check for updates: ${errorText(e)}`);
  }
}
ui.stream.onDownloadUpdate = () => {
  if (update) openUpdate(update.url).catch((e) => ui.setStatus(`Could not open the download: ${errorText(e)}`));
};
ui.stream.onDismissUpdate = () => {
  ui.stream.setUpdate();
  if (!update) return;
  cfg.dismissedUpdate = update.version;
  saveConfig(cfg);
};
ui.onCheckUpdates = () => void checkUpdates(true);
ui.onAutoUpdateCheckChanged = (on) => {
  cfg.checkUpdates = on;
  saveConfig(cfg);
  if (on) void checkUpdates();
  else ui.stream.setUpdate();
};
ui.showAutoUpdateCheck(cfg.checkUpdates);
setTimeout(() => void checkUpdates(), 5000); // not while the app is busy starting
setInterval(() => void checkUpdates(), 6 * 3600_000);
process.on('SIGINT', () => void shutdown());
// Logging out, or the terminal closing (Windows ends the app its own way).
if (!IS_WIN) for (const s of ['SIGTERM', 'SIGHUP'] as const) process.on(s, () => void shutdown());
process.on('exit', () => {
  video.stop();
  for (const c of cameras.values()) c.stop();
  songOverlay.dispose();
  lyricsOverlay.dispose();
  disposeFlashWarning();
  usage.stop();
  relay.killNow(); // never leave ffmpeg running (the audio thread can't clean up at exit)
  sounds.stop();
  media.stop();
});

// ---------- start ----------

/** Shows and applies every setting a preset can change (at start, and when a preset is loaded). */
function applySettings(): void {
  cfg.bitrate = ui.stream.setBitrate(cfg.bitrate); // snapped to the nearest dropdown choice
  ui.stream.setGain(cfg.gainDb);
  relay.setGain(cfg.gainDb);
  ui.setSizes(cfg.paneSizes);
  if (cfg.layout) ui.stream.setLayout(cfg.layout);
  ui.setVisualizers(cfg.visualizers);
  cfg.layout ??= ui.stream.layout() as LayoutConfig; // an older config: its rows become the first layout
  ui.showLocked(cfg.layout.locked);
  ui.setHealthPanel(cfg.healthPanel);
  ui.setMono(cfg.mono);
  relay.setMono(cfg.mono);
  relay.setSpectrumEnabled(needsSpectrum(cfg.visualizers));
  ui.showSpectrograms(cfg.spectrograms.card, cfg.spectrograms.expanded);
  ui.showSpectrumColors(cfg.spectrumColors);
  ui.showGate(cfg.silenceGate);
  relay.setSilenceGate(cfg.silenceGate.enabled, cfg.silenceGate.thresholdDb, cfg.silenceGate.holdMs);
  ui.showLyrics(cfg.lyrics);
  ui.goLive.setLyricsOnStream(cfg.lyrics.stream);
  lyricsOverlay.setSettings(cfg.lyrics);
  ui.showLeveller(cfg.leveller);
  relay.setLeveller(cfg.leveller.enabled, cfg.leveller.targetLufs, cfg.leveller.strength);
  ui.showLimiter(cfg.limiter);
  relay.setLimiter(cfg.limiter.enabled, cfg.limiter.ceilingDb, cfg.limiter.releaseMs);
  ui.showPauseAlone(cfg.pauseWhenAlone);
  relay.setPauseWhenAlone(cfg.pauseWhenAlone);
  ui.showTrails(cfg.goniometerTrails);
  ui.showXYTrails(cfg.xyTrails);
  ui.showWaveformWindow(cfg.waveformWindowMs);
  ui.showMiniWaveform(cfg.miniWaveform);
  ui.showScopeWindow(cfg.scopeWindowMs);
  ui.showScopeTrails(cfg.scopeTrails);
  ui.showForceBitrate(cfg.forceChannelBitrate);
  relay.setForceChannelBitrate(cfg.forceChannelBitrate);
  ui.showBackground(cfg.background);
  ui.goLive.show(cfg.goLive);
  if (liveWanted) applyLiveFormat();
  applySpectrograms();
}

applySettings();
ui.onSizesChanged = (sizes) => {
  cfg.paneSizes = sizes;
  saveConfig(cfg);
};
showPresets();
ui.showRejoin(cfg.rejoinAfterRestart);
ui.showFade(cfg.fadeOnMute, cfg.fadeMs);
ui.showSounds(cfg.soundEffects, cfg.soundVolume);
sounds.configure(cfg.soundEffects, cfg.soundVolume);
relay.setBuffers({ captureMs: cfg.captureBufferMs, encoderBlockMs: cfg.encoderBlockMs });
ui.showColors(cfg.colors as ColorSettings);
ui.showThemeMode(cfg.theme);
applyThemeMode(cfg.theme);
ui.showNowPlaying(cfg.nowPlaying, cfg.nowPlaying.seen);
ui.showPresence(cfg.nowPlayingPresence);
ui.browser.showStatus(cfg.presenceStatus, cfg.customStatus);
gateway.setStatus(cfg.presenceStatus, cfg.customStatus);
applyNowPlaying();
ui.showBuffers(cfg.captureBufferMs, cfg.encoderBlockMs);
relay.setFade(cfg.fadeOnMute, cfg.fadeMs);
refreshAccountMenu();
// Signed in before: open straight on the main view while the saved login is read (no sign-in flash).
const savedId = activeAccountId();
if (process.env.DISCORD_TOKEN || existsSync('.env') || (savedId && listAccounts().some((a) => a.id === savedId))) {
  ui.browser.setChannels('Connecting…', []);
  ui.showMain();
} else {
  ui.showLogin(false);
}
ui.show();
// Own taskbar button and icon instead of qode's (the window must exist first).
setTaskbarIdentity(ui.window.winId(), 'DiscordAudioRelay', join(__dirname, '..', 'assets', 'app.ico'), 'Discord Audio Relay',
  PACKAGED ? `"${process.execPath}"` : `"${process.execPath}" "${process.argv[1]}"`);
void loadDevices(30_000); // launched at sign-in, the app can be up before the sound devices are

(async () => {
  const fromEnv = envToken();
  if (fromEnv) {
    await signInWithToken(fromEnv);
    if (!account) {
      ui.showLogin(false); // the main view was shown early; the token did not work
      ui.login.setError('The DISCORD_TOKEN in .env could not be used. Sign in or paste a token.');
    }
    return;
  }
  const id = activeAccountId();
  const acc = id ? listAccounts().find((a) => a.id === id) : undefined;
  const t = acc && (await accountToken(acc.id));
  if (acc && t) await useAccount(acc, t, true);
  else ui.showLogin(false);
})();

(global as any).ui = ui; // keep the window referenced so it is not garbage-collected
