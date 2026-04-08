import { beforeEach, describe, expect, it, vi } from 'vitest';

// Minimal document stub capturing CSS variable writes on the root element.
class FakeStyle {
  props = new Map<string, string>();
  setProperty(name: string, value: string): void {
    this.props.set(name, value);
  }
  getPropertyValue(name: string): string {
    return this.props.get(name) ?? '';
  }
}

class FakeElement {
  style = new FakeStyle();
}

class FakeDocument {
  documentElement = new FakeElement();
}

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('document', new FakeDocument());
});

describe('THEMES registry', () => {
  it('exposes all 11 expected preset themes', async () => {
    const { THEMES } = await import('./themes.js');
    const ids = Object.keys(THEMES).sort();
    expect(ids).toEqual([
      'catppuccin-mocha',
      'dracula',
      'gruvbox-dark',
      'light',
      'midnight-red',
      'monokai',
      'nord',
      'one-dark',
      'rose-pine',
      'solarized-dark',
      'tokyo-night',
    ]);
  });

  it('every theme defines a label, cssVars, and xterm palette', async () => {
    const { THEMES } = await import('./themes.js');
    for (const theme of Object.values(THEMES)) {
      expect(theme.label).toMatch(/\S/);
      expect(typeof theme.cssVars).toBe('object');
      expect(theme.xterm).toBeDefined();
      expect(theme.xterm.background).toMatch(/^#/);
      expect(theme.xterm.foreground).toMatch(/^#/);
    }
  });

  it('every theme provides values for every core CSS variable', async () => {
    const { THEMES } = await import('./themes.js');
    const required = [
      '--bg-primary', '--bg-secondary', '--bg-tertiary', '--bg-hover',
      '--text-primary', '--text-secondary', '--text-muted',
      '--accent', '--accent-dim',
      '--border', '--tab-active', '--tab-inactive',
      '--pane-focus', '--pane-unfocus', '--bookmark',
    ];
    for (const theme of Object.values(THEMES)) {
      for (const key of required) {
        expect(theme.cssVars[key], `${theme.id} missing ${key}`).toMatch(/^#|^rgb/);
      }
    }
  });
});

describe('DEFAULT_THEME_ID', () => {
  it('is midnight-red so first-run users see the original look', async () => {
    const { DEFAULT_THEME_ID } = await import('./themes.js');
    expect(DEFAULT_THEME_ID).toBe('midnight-red');
  });
});

describe('applyTheme', () => {
  it('writes every CSS variable of the target theme onto documentElement.style', async () => {
    const { applyTheme, THEMES } = await import('./themes.js');
    applyTheme('dracula');

    const style = (document as unknown as FakeDocument).documentElement.style;
    for (const [key, value] of Object.entries(THEMES.dracula.cssVars)) {
      expect(style.getPropertyValue(key)).toBe(value);
    }
  });

  it('overwrites previous theme values when switched', async () => {
    const { applyTheme, THEMES } = await import('./themes.js');
    applyTheme('dracula');
    applyTheme('light');

    const style = (document as unknown as FakeDocument).documentElement.style;
    expect(style.getPropertyValue('--bg-primary')).toBe(THEMES.light.cssVars['--bg-primary']);
    expect(style.getPropertyValue('--bg-primary')).not.toBe(THEMES.dracula.cssVars['--bg-primary']);
  });

  it('is a no-op when called with the already-active theme id', async () => {
    const { applyTheme } = await import('./themes.js');
    applyTheme('nord');
    const style = (document as unknown as FakeDocument).documentElement.style;
    const spy = vi.spyOn(style, 'setProperty');
    applyTheme('nord');
    expect(spy).not.toHaveBeenCalled();
  });

  it('returns { theme, changed: true } on first application', async () => {
    const { applyTheme, THEMES } = await import('./themes.js');
    const result = applyTheme('solarized-dark');
    expect(result.theme).toBe(THEMES['solarized-dark']);
    expect(result.changed).toBe(true);
  });

  it('returns changed: false when reapplying the already-active theme', async () => {
    const { applyTheme } = await import('./themes.js');
    applyTheme('nord');
    const result = applyTheme('nord');
    expect(result.changed).toBe(false);
  });
});
