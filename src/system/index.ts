/** The app as a program on this computer: startup, taskbar, updates, what it needs installed, theme, CPU and GPU use, problem reports. */
export { autostartOn, canAutostart, repairAutostart, setAutostart } from './desktop/autostart';
export { checkDependencies, warnMissingLibraries, type Dependency, type Surroundings } from './dependencies/dependencies';
export { install, together, type Installer } from './dependencies/install';
export { findRecorder } from './monitoring/recorder';
export { problemReport } from './monitoring/report';
export { systemPrefersLightNow, watchSystemTheme } from './desktop/systemTheme';
export { canInstall, finishUpdate, prepareUpdate } from './updates/selfUpdate';
export { setTaskbarIdentity } from './desktop/taskbar';
export { DEPENDENCIES_PAGE, findUpdate, GUIDE_PAGE, issueUrl, openPage, releaseNotes, RELEASES_PAGE, VERSION, type Update } from './updates/update';
export { UsageMonitor } from './monitoring/usage';
