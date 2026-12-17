import { join } from 'node:path';
import { APP_DIR } from '../../shared';
import { FONT_FAMILY, scalePoints } from '../../visuals';

/** The mark in a ticked box, as stylesheets want paths. */
const TICK = join(APP_DIR, 'assets', 'icons', 'tick.svg').replaceAll('\\', '/');

/** Compact, neutral utility palettes. C holds the active one; applyTheme swaps it in place. */
const DARK = {
  bg: '#1f1f1f',
  panel: '#262626',
  field: '#181818',
  border: '#383838',
  hover: '#303030',
  selected: '#2f4a63',
  text: '#d6d6d6',
  muted: '#8c8c8c',
  header: '#ececec',
  accent: '#3b8fd9',
  accentHover: '#4a9be0',
  green: '#3fb950',
  yellow: '#d6a531',
  red: '#e5534b',
  update: '#5457c8',
  danger: '#8f2f2a',
  dangerHover: '#a63a34',
  button: '#333333',
  buttonBorder: '#454545',
  buttonHover: '#3c3c3c',
  buttonPressed: '#2a2a2a',
  disabledText: '#666666',
  scroll: '#444444',
};

const LIGHT: typeof DARK = {
  bg: '#f3f3f3',
  panel: '#fbfbfb',
  field: '#e8e8e8',
  border: '#d2d2d2',
  hover: '#e4e4e4',
  selected: '#cde1f5',
  text: '#202020',
  muted: '#6a6a6a',
  header: '#111111',
  accent: '#2a7bc4',
  accentHover: '#3a88cf',
  green: '#2a8a3c',
  yellow: '#a87b10',
  red: '#cc3d36',
  update: '#5b5fd6',
  danger: '#d9534c',
  dangerHover: '#e2645d',
  button: '#ffffff',
  buttonBorder: '#c6c6c6',
  buttonHover: '#f0f0f0',
  buttonPressed: '#e2e2e2',
  disabledText: '#a2a2a2',
  scroll: '#c2c2c2',
};

export type ThemeName = 'dark' | 'light';
export const C = { ...DARK };
export let themeName: ThemeName = 'dark';

/** Switches the palette C to a theme. Callers then re-apply the stylesheet (style()) and refresh. */
export function applyTheme(name: ThemeName): void {
  themeName = name;
  Object.assign(C, name === 'light' ? LIGHT : DARK);
}

/** A palette color with opacity, for stylesheets. */
const rgba = (hex: string, a: number) => {
  const n = parseInt(hex.slice(1, 7), 16);
  return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${a.toFixed(2)})`;
};

/**
 * Over the animated background: containers become clear and every panel gets one see-through
 * backing at `opacity`, so text always has something calmer behind it. Appended after the normal
 * rules, which it overrides.
 */
const seeThrough = (a: number) => {
  // Near-black backing (near-white in the light theme), not the gray panel color, so it stays dark.
  const back = themeName === 'light' ? '#f6f6f6' : '#09090b';
  const field = themeName === 'light' ? '#ffffff' : '#050506';
  return `
QMainWindow, #main, QScrollArea, QScrollArea > QWidget, QScrollArea > QWidget > QWidget { background: transparent; }
QScrollBar:vertical { background: transparent; }
QMenuBar, QStatusBar { background: ${rgba(back, a)}; }
#rail { background: ${rgba(field, a)}; }
#rail QListWidget { background: transparent; }
#side { background: ${rgba(back, a)}; }
#side QTreeWidget { background: transparent; }
#sideHeader, #userPanel, #voicePanel, #mediaPanel { background: ${rgba(back, Math.min(0.5, a / 2))}; }
/* Square: rounded ones take Qt several times as long to fill, and they are painted for every frame. */
#card, #topCard { background: ${rgba(back, a)}; border-radius: 0; }
#focus { background: ${rgba(back, a)}; }
#card #caption { color: ${themeName === 'light' ? '#000000' : '#ffffff'}; }
`;
};

/** The app stylesheet for the active palette; with backgroundOpacity, panels are see-through. */
export const style = (backgroundOpacity?: number) =>
  scalePoints(baseStyle()) + (backgroundOpacity !== undefined ? seeThrough(backgroundOpacity) : '');

const baseStyle = () => `
QWidget { color: ${C.text}; font-family: "${FONT_FAMILY}"; font-size: 9pt; }
QMainWindow, #main { background: ${C.bg}; }
QMenuBar { background: ${C.panel}; border-bottom: 1px solid ${C.border}; padding: 0; }
QMenuBar::item { padding: 3px 8px; }
QMenuBar::item:selected { background: ${C.hover}; }
QMenu { background: ${C.panel}; border: 1px solid ${C.border}; padding: 2px; }
QMenu::item { padding: 3px 18px 3px 20px; }
QMenu::item:selected { background: ${C.selected}; }
QMenu::item:disabled { color: ${C.muted}; }
QMenu::separator { height: 1px; background: ${C.border}; margin: 2px 4px; }
QStatusBar { background: ${C.panel}; border-top: 1px solid ${C.border}; color: ${C.muted}; }
QStatusBar QLabel { color: ${C.muted}; padding: 0 6px; }
QToolTip { background: ${C.panel}; color: ${C.text}; border: 1px solid ${C.border}; }

#rail, #rail QListWidget { background: ${C.field}; border: none; }
#rail { border-right: 1px solid ${C.border}; }
#rail QListWidget::item { color: ${C.header}; margin: 0px 3px; font-size: 7pt; } /* background per row: see renderRail */
#rail QListWidget::item:selected { background: ${C.accent}; }
#side { background: ${C.bg}; border-right: 1px solid ${C.border}; }
#side QTreeWidget { background: ${C.bg}; border: none; qproperty-indentation: 12; qproperty-iconSize: 18px 18px; outline: 0; show-decoration-selected: 0; }
#side QTreeWidget::item { padding: 1px 2px; color: ${C.text}; }
#side QTreeWidget::item:hover { background: ${C.hover}; }
#side QTreeWidget::item:selected { background: ${C.selected}; color: ${C.header}; }
QSplitter { qproperty-handleWidth: 4; }
QSplitter::handle { background: transparent; }
QSplitter::handle:hover { background: ${C.accent}; }
#sideHeader { color: ${C.header}; font-weight: 600; padding: 5px 6px; background: ${C.panel}; border-bottom: 1px solid ${C.border}; }
#userPanel { background: ${C.panel}; border-top: 1px solid ${C.border}; }
#userPanel:hover { background: ${C.hover}; }
#voicePanel { background: ${C.panel}; border-top: 1px solid ${C.border}; }
#mediaPanel { background: ${C.panel}; border-top: 1px solid ${C.border}; }
QLabel#cover { background: ${C.border}; border-radius: 3px; }
QLabel#small { color: ${C.muted}; font-size: 7pt; }
QPushButton#voiceButton, QPushButton#disconnect { background: transparent; border: none; border-radius: 2px; padding: 3px 4px; min-height: 16px; }
QPushButton#voiceButton:hover { background: ${C.hover}; }
QPushButton#voiceButton:checked { background: ${C.danger}; }
QPushButton#disconnect:hover { background: ${C.danger}; }

#title { color: ${C.header}; font-size: 10pt; font-weight: 600; }
#strong { color: ${C.header}; font-weight: 600; }
#caption { color: ${C.muted}; font-size: 7pt; font-weight: 600; }
#muted { color: ${C.muted}; }
#error { color: ${C.red}; }
#good { color: ${C.green}; }
#command { background: ${C.field}; border: 1px solid ${C.border}; border-radius: 2px; padding: 3px 6px; font-family: Consolas, Menlo, monospace; }
#mutedBanner { background: ${C.danger}; }
#mutedBanner QLabel { color: white; font-weight: 600; }
#info { background: ${C.panel}; border-bottom: 1px solid ${C.border}; }
#card { background: ${C.panel}; border: 1px solid ${C.border}; border-radius: 2px; }
#topCard { background: transparent; }
#focus { background: ${C.bg}; }
#footer { background: ${C.panel}; border-top: 1px solid ${C.border}; }
QListWidget#people { background: ${C.field}; border: 1px solid ${C.border}; border-radius: 2px; outline: 0; }
QListWidget#people::item { padding: 2px 4px; }
QListWidget#people::item:hover { background: ${C.hover}; }
QListWidget#people::item:selected { background: ${C.selected}; color: ${C.header}; }

QLineEdit, QComboBox, QSpinBox { background: ${C.field}; border: 1px solid ${C.border}; border-radius: 2px; padding: 2px 4px; min-height: 16px; }
QLineEdit:focus, QComboBox:focus, QSpinBox:focus { border-color: ${C.accent}; }
QLabel:disabled, QCheckBox:disabled, QComboBox:disabled, QSpinBox:disabled { color: ${C.disabledText}; }
QCheckBox { spacing: 6px; }
QCheckBox::indicator { width: 11px; height: 11px; background: ${C.field}; border: 1px solid ${C.scroll}; border-radius: 2px; }
QCheckBox::indicator:hover { border-color: ${C.accent}; }
QCheckBox::indicator:checked { background: ${C.accent}; border-color: ${C.accent}; image: url("${TICK}"); }
QCheckBox::indicator:checked:disabled { background: ${C.disabledText}; border-color: ${C.disabledText}; }
QComboBox QAbstractItemView { background: ${C.field}; border: 1px solid ${C.border}; selection-background-color: ${C.selected}; }
QPushButton { background: ${C.button}; border: 1px solid ${C.buttonBorder}; border-radius: 2px; padding: 3px 10px; min-height: 16px; }
QPushButton:hover { background: ${C.buttonHover}; }
QPushButton:pressed { background: ${C.buttonPressed}; }
QPushButton:disabled { color: ${C.disabledText}; background: ${C.buttonPressed}; border-color: ${C.button}; }
QPushButton#primary { background: ${C.accent}; border-color: ${C.accentHover}; color: white; }
QPushButton#primary:hover { background: ${C.accentHover}; }
QPushButton#primary:disabled { color: ${C.disabledText}; background: ${C.buttonPressed}; border-color: ${C.button}; }
QPushButton#live { background: #2d7d3e; border-color: #36924a; color: white; }
QPushButton#live:hover { background: #36924a; }
QPushButton#live:disabled { color: ${C.disabledText}; background: ${C.buttonPressed}; border-color: ${C.button}; }
QPushButton#leave { background: ${C.danger}; border-color: ${C.dangerHover}; color: white; }
QPushButton#leave:hover { background: ${C.dangerHover}; }
QPushButton#mute:checked { background: ${C.danger}; border-color: ${C.dangerHover}; color: white; }
QSlider::groove:horizontal { height: 4px; background: ${C.field}; border: 1px solid ${C.border}; border-radius: 2px; }
QSlider::sub-page:horizontal { background: ${C.accent}; border-radius: 2px; }
QSlider::sub-page:horizontal:disabled { background: ${C.disabledText}; }
QSlider::handle:horizontal:disabled { background: ${C.disabledText}; }
QSlider::handle:horizontal { width: 10px; margin: -5px 0; background: ${C.text}; border-radius: 2px; }
QSlider::handle:horizontal:hover { background: ${C.header}; }
QSlider::groove:vertical { width: 4px; background: ${C.field}; border: 1px solid ${C.border}; border-radius: 2px; }
QSlider::add-page:vertical { background: ${C.accent}; border-radius: 2px; }
QSlider::handle:vertical { height: 12px; margin: 0 -8px; background: ${C.text}; border-radius: 2px; }
QSlider::handle:vertical:hover { background: ${C.header}; }
QPushButton#stripMute, QPushButton#stripSolo, QPushButton#stripMono, QPushButton#stripListen { padding: 3px 7px; font-weight: 600; }
QPushButton#stripMute:checked { background: ${C.danger}; border-color: ${C.dangerHover}; color: white; }
QPushButton#stripSolo:checked { background: ${C.yellow}; border-color: ${C.yellow}; color: #1a1a1a; }
QPushButton#stripListen:checked, QPushButton#stripMono:checked { background: ${C.accent}; border-color: ${C.accentHover}; color: white; }
QPushButton#link { background: transparent; border: none; color: ${C.accent}; padding: 0; text-align: left; }
QPushButton#link:hover { text-decoration: underline; }
#update { background: ${C.update}; }
#update QLabel { color: white; }
#update QPushButton { background: rgba(255, 255, 255, 0.16); color: white; border: 1px solid rgba(255, 255, 255, 0.35); border-radius: 2px; padding: 1px 8px; }
#update QPushButton:hover { background: rgba(255, 255, 255, 0.28); }
#streamer { background: #593695; }
#streamer QLabel { color: white; }
#streamer QPushButton { background: rgba(255, 255, 255, 0.16); color: white; border: 1px solid rgba(255, 255, 255, 0.35); border-radius: 2px; padding: 1px 8px; }
#streamer QPushButton:hover { background: rgba(255, 255, 255, 0.28); }
#notice { background: ${C.yellow}; }
#notice QLabel { color: #1a1a1a; }
#notice QPushButton { background: rgba(0, 0, 0, 0.14); color: #1a1a1a; border: 1px solid rgba(0, 0, 0, 0.3); border-radius: 2px; padding: 1px 8px; }
#notice QPushButton:hover { background: rgba(0, 0, 0, 0.24); }
QPushButton#cardLink { background: transparent; border: none; color: ${C.accent}; padding: 0; font-size: 7pt; }
QPushButton#cardLink:hover { text-decoration: underline; }
#dropMark { background: rgba(74, 155, 224, 0.35); border: 2px solid ${C.accent}; }

QScrollArea { border: none; background: ${C.bg}; }
QScrollBar:vertical { background: ${C.bg}; width: 8px; margin: 0; }
QScrollBar::handle:vertical { background: ${C.scroll}; border-radius: 3px; min-height: 20px; }
QScrollBar:horizontal { background: ${C.bg}; height: 8px; margin: 0; }
QScrollBar::handle:horizontal { background: ${C.scroll}; border-radius: 3px; min-width: 20px; }
QScrollBar::add-line, QScrollBar::sub-line { height: 0; }
/* Without this, Windows fills the track with a dotted pattern. */
QScrollBar::add-page, QScrollBar::sub-page { background: none; }
`;
