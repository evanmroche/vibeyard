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

  'tokyo-night': {
    id: 'tokyo-night',
    label: 'Tokyo Night',
    cssVars: {
      '--bg-primary': '#1a1b26',
      '--bg-secondary': '#16161e',
      '--bg-tertiary': '#24283b',
      '--bg-hover': '#2f334d',
      '--text-primary': '#c0caf5',
      '--text-secondary': '#a9b1d6',
      '--text-muted': '#565f89',
      '--accent': '#7aa2f7',
      '--accent-dim': '#5a82d7',
      '--border': '#24283b',
      '--tab-active': '#1a1b26',
      '--tab-inactive': '#16161e',
      '--pane-focus': '#3b4261',
      '--pane-unfocus': '#24283b',
      '--bookmark': '#e0af68',
    },
    xterm: {
      background: '#1a1b26',
      foreground: '#c0caf5',
      cursor: '#7aa2f7',
      selectionBackground: '#33467c',
      black: '#15161e',
      red: '#f7768e',
      green: '#9ece6a',
      yellow: '#e0af68',
      blue: '#7aa2f7',
      magenta: '#bb9af7',
      cyan: '#7dcfff',
      white: '#a9b1d6',
    },
  },

  'catppuccin-mocha': {
    id: 'catppuccin-mocha',
    label: 'Catppuccin Mocha',
    cssVars: {
      '--bg-primary': '#1e1e2e',
      '--bg-secondary': '#181825',
      '--bg-tertiary': '#313244',
      '--bg-hover': '#45475a',
      '--text-primary': '#cdd6f4',
      '--text-secondary': '#bac2de',
      '--text-muted': '#6c7086',
      '--accent': '#cba6f7',
      '--accent-dim': '#a688c7',
      '--border': '#313244',
      '--tab-active': '#1e1e2e',
      '--tab-inactive': '#181825',
      '--pane-focus': '#585b70',
      '--pane-unfocus': '#45475a',
      '--bookmark': '#f9e2af',
    },
    xterm: {
      background: '#1e1e2e',
      foreground: '#cdd6f4',
      cursor: '#f5e0dc',
      selectionBackground: '#585b70',
      black: '#45475a',
      red: '#f38ba8',
      green: '#a6e3a1',
      yellow: '#f9e2af',
      blue: '#89b4fa',
      magenta: '#cba6f7',
      cyan: '#94e2d5',
      white: '#bac2de',
    },
  },

  'gruvbox-dark': {
    id: 'gruvbox-dark',
    label: 'Gruvbox Dark',
    cssVars: {
      '--bg-primary': '#282828',
      '--bg-secondary': '#1d2021',
      '--bg-tertiary': '#3c3836',
      '--bg-hover': '#504945',
      '--text-primary': '#ebdbb2',
      '--text-secondary': '#d5c4a1',
      '--text-muted': '#928374',
      '--accent': '#fe8019',
      '--accent-dim': '#d65d0e',
      '--border': '#3c3836',
      '--tab-active': '#282828',
      '--tab-inactive': '#1d2021',
      '--pane-focus': '#665c54',
      '--pane-unfocus': '#504945',
      '--bookmark': '#fabd2f',
    },
    xterm: {
      background: '#282828',
      foreground: '#ebdbb2',
      cursor: '#fe8019',
      selectionBackground: '#504945',
      black: '#282828',
      red: '#fb4934',
      green: '#b8bb26',
      yellow: '#fabd2f',
      blue: '#83a598',
      magenta: '#d3869b',
      cyan: '#8ec07c',
      white: '#ebdbb2',
    },
  },

  'one-dark': {
    id: 'one-dark',
    label: 'One Dark',
    cssVars: {
      '--bg-primary': '#282c34',
      '--bg-secondary': '#21252b',
      '--bg-tertiary': '#2c313a',
      '--bg-hover': '#3a3f4b',
      '--text-primary': '#abb2bf',
      '--text-secondary': '#9da5b4',
      '--text-muted': '#5c6370',
      '--accent': '#61afef',
      '--accent-dim': '#4d8bc4',
      '--border': '#3e4452',
      '--tab-active': '#282c34',
      '--tab-inactive': '#21252b',
      '--pane-focus': '#4b5263',
      '--pane-unfocus': '#3e4452',
      '--bookmark': '#e5c07b',
    },
    xterm: {
      background: '#282c34',
      foreground: '#abb2bf',
      cursor: '#61afef',
      selectionBackground: '#3e4452',
      black: '#282c34',
      red: '#e06c75',
      green: '#98c379',
      yellow: '#e5c07b',
      blue: '#61afef',
      magenta: '#c678dd',
      cyan: '#56b6c2',
      white: '#abb2bf',
    },
  },

  'monokai': {
    id: 'monokai',
    label: 'Monokai',
    cssVars: {
      '--bg-primary': '#272822',
      '--bg-secondary': '#1e1f1c',
      '--bg-tertiary': '#3e3d32',
      '--bg-hover': '#49483e',
      '--text-primary': '#f8f8f2',
      '--text-secondary': '#cfcfc2',
      '--text-muted': '#75715e',
      '--accent': '#f92672',
      '--accent-dim': '#c71e5d',
      '--border': '#3e3d32',
      '--tab-active': '#272822',
      '--tab-inactive': '#1e1f1c',
      '--pane-focus': '#75715e',
      '--pane-unfocus': '#49483e',
      '--bookmark': '#e6db74',
    },
    xterm: {
      background: '#272822',
      foreground: '#f8f8f2',
      cursor: '#f8f8f0',
      selectionBackground: '#49483e',
      black: '#272822',
      red: '#f92672',
      green: '#a6e22e',
      yellow: '#f4bf75',
      blue: '#66d9ef',
      magenta: '#ae81ff',
      cyan: '#a1efe4',
      white: '#f8f8f2',
    },
  },

  'rose-pine': {
    id: 'rose-pine',
    label: 'Rosé Pine',
    cssVars: {
      '--bg-primary': '#191724',
      '--bg-secondary': '#16141f',
      '--bg-tertiary': '#1f1d2e',
      '--bg-hover': '#26233a',
      '--text-primary': '#e0def4',
      '--text-secondary': '#908caa',
      '--text-muted': '#6e6a86',
      '--accent': '#c4a7e7',
      '--accent-dim': '#a587c5',
      '--border': '#26233a',
      '--tab-active': '#191724',
      '--tab-inactive': '#16141f',
      '--pane-focus': '#403d52',
      '--pane-unfocus': '#26233a',
      '--bookmark': '#f6c177',
    },
    xterm: {
      background: '#191724',
      foreground: '#e0def4',
      cursor: '#ebbcba',
      selectionBackground: '#403d52',
      black: '#26233a',
      red: '#eb6f92',
      green: '#31748f',
      yellow: '#f6c177',
      blue: '#9ccfd8',
      magenta: '#c4a7e7',
      cyan: '#ebbcba',
      white: '#e0def4',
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
