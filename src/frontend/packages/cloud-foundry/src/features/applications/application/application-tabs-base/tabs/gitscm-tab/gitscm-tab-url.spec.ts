import { describe, it, expect } from 'vitest';

import { openableUrl } from './gitscm-tab.component';

describe('openableUrl', () => {
  it('allows http and https only', () => {
    expect(openableUrl('https://github.com/o/r/compare/a...b')).toBe('https://github.com/o/r/compare/a...b');
    expect(openableUrl('http://git.internal/o/r')).toBe('http://git.internal/o/r');
    expect(openableUrl('javascript:alert(1)//compare/a...b')).toBeUndefined();
    expect(openableUrl('/compare/a...b')).toBeUndefined();
  });
});
