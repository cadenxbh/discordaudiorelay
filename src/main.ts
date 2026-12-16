/**
 * Starts the app. Each folder here is a package: others use what its index.ts exports, nothing
 * else. They depend on each other in one direction only (no cycles):
 *
 *   shared    log, platform differences        (used by all; uses none)
 *   audio     capture, encoding, analysis
 *   discord   logins, API, gateway, channels, screenshare connection
 *   relay     the audio thread                 -> audio, discord
 *   video     cameras, mixing, H.264           -> audio
 *   media     what is playing
 *   lyrics    finding lyrics, their motion
 *   settings  config, presets, saved logins    -> lyrics
 *   system    startup, updates, usage, reports -> settings
 *   visuals   Light Show and stream overlays   -> lyrics, video
 *   ui        the windows                      -> visuals, lyrics
 *   app       one class per job, connecting the window and the services -> all
 *
 * Three threads: the window, the audio (relay/relayWorker.ts) and the studio, which makes all the
 * pictures: Light Show, cameras, video encoding (visuals/studioWorker.ts). Only ui, visuals and app
 * use NodeGui; the other threads can't load it.
 */
import { initLog } from './shared';
import { warnMissingLibraries } from './system';

initLog();
warnMissingLibraries();
// Only now: loading the toolkit ends the program if a library it needs is missing.
const { App } = require('./app') as typeof import('./app');
const app = new App();
app.start();

(global as any).ui = app.ui; // keep the window referenced so it is not garbage-collected
