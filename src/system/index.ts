/** The app as a program on this computer: startup, taskbar, updates, what it needs installed, theme, CPU and GPU use, problem reports. */
export { autostartOn, canAutostart, repairAutostart, setAutostart } from './autostart';
export { checkDependencies, warnMissingLibraries, type Dependency } from './dependencies';
export { problemReport } from './report';
export { systemPrefersLightNow, watchSystemTheme } from './systemTheme';
export { setTaskbarIdentity } from './taskbar';
export { DEPENDENCIES_PAGE, findUpdate, issueUrl, openPage, VERSION, type Update } from './update';
export { UsageMonitor } from './usage';
