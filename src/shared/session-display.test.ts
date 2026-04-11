import { describe, expect, it } from 'vitest';
import { getDisplayName } from './session-display';

describe('getDisplayName', () => {
  it('returns `name` when no derivedName set', () => {
    expect(getDisplayName({ name: 'Session 1' })).toBe('Session 1');
  });

  it('returns derivedName when set', () => {
    expect(getDisplayName({ name: 'Session 1', derivedName: 'Fix header overflow' }))
      .toBe('Fix header overflow');
  });

  it('falls back to name when derivedName is empty string', () => {
    expect(getDisplayName({ name: 'Session 1', derivedName: '' })).toBe('Session 1');
  });

  it('falls back to name when derivedName is undefined', () => {
    expect(getDisplayName({ name: 'Session 1', derivedName: undefined }))
      .toBe('Session 1');
  });
});
