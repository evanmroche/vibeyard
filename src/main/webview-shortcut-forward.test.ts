import {
  setInterceptedAccelerators,
  getInterceptedAccelerators,
  inputToAccelerator,
  inputMatchesAccelerator,
} from './webview-shortcut-forward';

function input(overrides: Partial<{ key: string; control: boolean; meta: boolean; shift: boolean; alt: boolean }>): {
  key: string;
  control: boolean;
  meta: boolean;
  shift: boolean;
  alt: boolean;
} {
  return {
    key: '',
    control: false,
    meta: false,
    shift: false,
    alt: false,
    ...overrides,
  };
}

describe('webview-shortcut-forward', () => {
  describe('inputToAccelerator', () => {
    it('serializes a single-char key with meta', () => {
      expect(inputToAccelerator(input({ key: 'j', meta: true }))).toBe('meta+j');
    });

    it('lowercases uppercase single-char keys', () => {
      expect(inputToAccelerator(input({ key: 'J', meta: true }))).toBe('meta+j');
    });

    it('preserves the fixed modifier order ctrl+meta+shift+alt', () => {
      expect(
        inputToAccelerator(input({ key: 'p', control: true, meta: true, shift: true, alt: true })),
      ).toBe('ctrl+meta+shift+alt+p');
    });

    it('handles shifted keys like P with meta+shift', () => {
      expect(inputToAccelerator(input({ key: 'P', meta: true, shift: true }))).toBe('meta+shift+p');
    });

    it('handles bracket keys', () => {
      expect(inputToAccelerator(input({ key: ']', meta: true, shift: true }))).toBe('meta+shift+]');
    });

    it('handles backtick', () => {
      expect(inputToAccelerator(input({ key: '`', control: true }))).toBe('ctrl+`');
    });

    it('handles backslash', () => {
      expect(inputToAccelerator(input({ key: '\\', meta: true }))).toBe('meta+\\');
    });

    it('handles digit keys', () => {
      expect(inputToAccelerator(input({ key: '3', meta: true }))).toBe('meta+3');
    });

    it('lowercases multi-char keys like F1', () => {
      expect(inputToAccelerator(input({ key: 'F1' }))).toBe('f1');
    });

    it('returns null for bare modifier keys', () => {
      expect(inputToAccelerator(input({ key: 'Meta', meta: true }))).toBeNull();
      expect(inputToAccelerator(input({ key: 'Control', control: true }))).toBeNull();
      expect(inputToAccelerator(input({ key: 'Shift', shift: true }))).toBeNull();
      expect(inputToAccelerator(input({ key: 'Alt', alt: true }))).toBeNull();
    });

    it('returns null for an empty key', () => {
      expect(inputToAccelerator(input({ key: '' }))).toBeNull();
    });
  });

  describe('inputMatchesAccelerator', () => {
    it('returns true when the normalized input is in the set', () => {
      const set = new Set(['meta+j']);
      expect(inputMatchesAccelerator(input({ key: 'j', meta: true }), set)).toBe(true);
    });

    it('returns false for an unrelated key', () => {
      const set = new Set(['meta+j']);
      expect(inputMatchesAccelerator(input({ key: 'k', meta: true }), set)).toBe(false);
    });

    it('returns false when modifiers differ (meta+j vs ctrl+j)', () => {
      const set = new Set(['meta+j']);
      expect(inputMatchesAccelerator(input({ key: 'j', control: true }), set)).toBe(false);
    });

    it('returns false for bare modifier press', () => {
      const set = new Set(['meta+j']);
      expect(inputMatchesAccelerator(input({ key: 'Meta', meta: true }), set)).toBe(false);
    });

    it('returns false against an empty set', () => {
      expect(inputMatchesAccelerator(input({ key: 'j', meta: true }), new Set())).toBe(false);
    });
  });

  describe('setInterceptedAccelerators / getInterceptedAccelerators', () => {
    it('replaces the current set on each call', () => {
      setInterceptedAccelerators(['meta+j', 'meta+t']);
      expect(getInterceptedAccelerators().has('meta+j')).toBe(true);
      expect(getInterceptedAccelerators().has('meta+t')).toBe(true);

      setInterceptedAccelerators(['meta+b']);
      expect(getInterceptedAccelerators().has('meta+j')).toBe(false);
      expect(getInterceptedAccelerators().has('meta+b')).toBe(true);
    });

    it('accepts an empty array', () => {
      setInterceptedAccelerators([]);
      expect(getInterceptedAccelerators().size).toBe(0);
    });
  });
});
