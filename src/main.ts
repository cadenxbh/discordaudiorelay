/**
 * Starts the app. Each folder here is a package: others use what its index.ts exports, nothing
 * else. They depend on each other in one direction only (no cycles). The bigger ones have a folder
 * for each of their parts:
 *
 *   shared    log, platform differences        (used by all; uses none)
 *   audio     sound in and out                 sources, mixing, analysis
 *   discord   the account's connections        login, client (API, gateway, channels), stream
 *   relay     the audio thread                 -> audio, discord
 *   video     pictures to send                 capture, mixing, encoding -> audio
 *   media     what is playing
 *   lyrics    finding lyrics, their motion
 *   settings  config, presets, saved logins    -> lyrics
 *   system    around the app                   desktop, dependencies, updates, monitoring -> settings
 *   visuals   Light Show and stream overlays   lightShow, overlays, studio, drawing -> lyrics, video
 *   ui        the windows                      windows, menus, channels, panels, views, preferences, guide, login, common
 *                                              -> visuals, lyrics
 *   app       one class per job, connecting the window and the services
 *                                              call, audio, video, songs, settings, support -> all
 *
 * Three threads: the window, the audio and everything sent to Discord's voice servers
 * (relay/relayWorker.ts), and the studio, which makes all the pictures: Light Show, cameras,
 * screens, video encoding (visuals/studio/studioWorker.ts). Only ui, visuals and app use NodeGui;
 * the other threads can't load it.
 */
import { initLog } from './shared';
import { warnMissingLibraries } from './system';

initLog();
warnMissingLibraries();
// Only now: loading the toolkit ends the program if a library it needs is missing.
const { App, Setup } = require('./app') as typeof import('./app');
const setup = new Setup();
(global as any).setup = setup; // keep the windows referenced so they are not garbage-collected
void setup.firstRun().then(() => {
  const app = new App(setup);
  (global as any).ui = app.ui;
  app.start();
});
