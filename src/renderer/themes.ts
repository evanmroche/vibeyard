import type { ITheme } from '@xterm/xterm';
import type { ThemeId } from '../shared/types.js';

export type { ThemeId };

export interface Theme {
  id: ThemeId;
  label: string;
  cssVars: Record<string, string>;
  xterm: ITheme;
}

export const DEFAULT_THEME_ID: ThemeId = 'midnight-red';

export const THEMES: Record<ThemeId, Theme> = {
  'midnight-red': {
    id: 'midnight-red',
    label: 'Midnight Red',
    cssVars: {
      '--bg-primary': '#000000',
      '--bg-secondary': '#0a0a0a',
      '--bg-tertiary': '#1a1a1a',
      '--bg-hover': '#222222',
      '--text-primary': '#e0e0e0',
      '--text-secondary': '#a0a0b0',
      '--text-muted': '#606070',
      '--accent': '#e94560',
      '--accent-dim': '#c73e55',
      '--border': '#333333',
      '--tab-active': '#000000',
      '--tab-inactive': '#0a0a0a',
      '--pane-focus': '#333333',
      '--pane-unfocus': '#333333',
      '--bookmark': '#e8a317',
    },
    xterm: {
      background: '#000000',
      foreground: '#e0e0e0',
      cursor: '#e94560',
      selectionBackground: '#ff6b85a6',
      black: '#000000',
      red: '#e94560',
      green: '#0f9b58',
      yellow: '#f4b400',
      blue: '#4285f4',
      magenta: '#ab47bc',
      cyan: '#00acc1',
      white: '#e0e0e0',
    },
  },

  'light': {
    id: 'light',
    label: 'Light',
    cssVars: {
      '--bg-primary': '#ffffff',
      '--bg-secondary': '#f4f4f6',
      '--bg-tertiary': '#e8e8ec',
      '--bg-hover': '#dddde2',
      '--text-primary': '#1a1a1a',
      '--text-secondary': '#4a4a55',
      '--text-muted': '#8a8a95',
      '--accent': '#d72641',
      '--accent-dim': '#b01f35',
      '--border': '#c8c8d0',
      '--tab-active': '#ffffff',
      '--tab-inactive': '#ececf0',
      '--pane-focus': '#c8c8d0',
      '--pane-unfocus': '#c8c8d0',
      '--bookmark': '#c08410',
    },
    xterm: {
      background: '#ffffff',
      foreground: '#1a1a1a',
      cursor: '#d72641',
      selectionBackground: '#d7264144',
      black: '#1a1a1a',
      red: '#d72641',
      green: '#0f9b58',
      yellow: '#b8860b',
      blue: '#2d6cdf',
      magenta: '#8e44ad',
      cyan: '#007b8a',
      white: '#5a5a65',
    },
  },

  'solarized-dark': {
    id: 'solarized-dark',
    label: 'Solarized Dark',
    cssVars: {
      '--bg-primary': '#002b36',
      '--bg-secondary': '#073642',
      '--bg-tertiary': '#0a3f4d',
      '--bg-hover': '#114b58',
      '--text-primary': '#eee8d5',
      '--text-secondary': '#93a1a1',
      '--text-muted': '#586e75',
      '--accent': '#cb4b16',
      '--accent-dim': '#a63e12',
      '--border': '#0a3f4d',
      '--tab-active': '#002b36',
      '--tab-inactive': '#073642',
      '--pane-focus': '#0a3f4d',
      '--pane-unfocus': '#0a3f4d',
      '--bookmark': '#b58900',
    },
    xterm: {
      background: '#002b36',
      foreground: '#eee8d5',
      cursor: '#cb4b16',
      selectionBackground: '#cb4b1655',
      black: '#073642',
      red: '#dc322f',
      green: '#859900',
      yellow: '#b58900',
      blue: '#268bd2',
      magenta: '#d33682',
      cyan: '#2aa198',
      white: '#eee8d5',
    },
  },

  'dracula': {
    id: 'dracula',
    label: 'Dracula',
    cssVars: {
      '--bg-primary': '#282a36',
      '--bg-secondary': '#21222c',
      '--bg-tertiary': '#343746',
      '--bg-hover': '#44475a',
      '--text-primary': '#f8f8f2',
      '--text-secondary': '#bd93f9',
      '--text-muted': '#6272a4',
      '--accent': '#ff79c6',
      '--accent-dim': '#cc609e',
      '--border': '#44475a',
      '--tab-active': '#282a36',
      '--tab-inactive': '#21222c',
      '--pane-focus': '#44475a',
      '--pane-unfocus': '#44475a',
      '--bookmark': '#f1fa8c',
    },
    xterm: {
      background: '#282a36',
      foreground: '#f8f8f2',
      cursor: '#ff79c6',
      selectionBackground: '#44475a',
      black: '#21222c',
      red: '#ff5555',
      green: '#50fa7b',
      yellow: '#f1fa8c',
      blue: '#bd93f9',
      magenta: '#ff79c6',
      cyan: '#8be9fd',
      white: '#f8f8f2',
    },
  },

  'nord': {
    id: 'nord',
    label: 'Nord',
    cssVars: {
      '--bg-primary': '#2e3440',
      '--bg-secondary': '#272b35',
      '--bg-tertiary': '#3b4252',
      '--bg-hover': '#434c5e',
      '--text-primary': '#eceff4',
      '--text-secondary': '#d8dee9',
      '--text-muted': '#7b869a',
      '--accent': '#88c0d0',
      '--accent-dim': '#6d9ba8',
      '--border': '#434c5e',
      '--tab-active': '#2e3440',
      '--tab-inactive': '#272b35',
      '--pane-focus': '#4c566a',
      '--pane-unfocus': '#434c5e',
      '--bookmark': '#ebcb8b',
    },
    xterm: {
      background: '#2e3440',
      foreground: '#eceff4',
      cursor: '#88c0d0',
      selectionBackground: '#4c566a',
      black: '#3b4252',
      red: '#bf616a',
      green: '#a3be8c',
      yellow: '#ebcb8b',
      blue: '#81a1c1',
      magenta: '#b48ead',
      cyan: '#88c0d0',
      white: '#e5e9f0',
    },
  },
};

let activeThemeId: ThemeId | null = null;

export interface ApplyThemeResult {
  theme: Theme;
  /** False when the requested theme was already active — caller can skip downstream work (e.g. re-theming terminals). */
  changed: boolean;
}

/**
 * Apply a theme by writing its CSS variables onto the document root.
 * Early-returns when the requested theme is already active.
 */
export function applyTheme(themeId: ThemeId): ApplyThemeResult {
  const theme = THEMES[themeId];
  if (activeThemeId === themeId) return { theme, changed: false };

  const style = document.documentElement.style;
  for (const [key, value] of Object.entries(theme.cssVars)) {
    style.setProperty(key, value);
  }
  activeThemeId = themeId;
  return { theme, changed: true };
}

/** Test-only: reset cached active theme so tests can re-apply freely. */
export function _resetForTesting(): void {
  activeThemeId = null;
}
