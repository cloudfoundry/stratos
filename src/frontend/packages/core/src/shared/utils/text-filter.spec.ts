import { describe, expect, it } from 'vitest';
import { textFilterMatches } from './text-filter';

describe('textFilterMatches', () => {
  it('matches everything for an empty query', () => {
    expect(textFilterMatches('anything', '  ')).toBe(true);
  });

  it('needs every word, in any order, ignoring case', () => {
    expect(textFilterMatches('pro-open-api', 'open pro')).toBe(true);
    expect(textFilterMatches('pro-open-api', 'OPEN  Pro')).toBe(true);
    expect(textFilterMatches('pro-open-api', 'open closed')).toBe(false);
  });

  it('searches several fields at once', () => {
    expect(textFilterMatches(['scale out', null, 'cpu high'], 'out cpu')).toBe(true);
    expect(textFilterMatches(['scale out', undefined], 'memory')).toBe(false);
  });

  it('matches " / " parts from the left, an empty part matching anything', () => {
    const text = 'prod-cf / open-platform / production';
    expect(textFilterMatches(text, '/open/pro')).toBe(true);
    expect(textFilterMatches(text, 'prod/open')).toBe(true);
    expect(textFilterMatches(text, '//pro')).toBe(true);
    // "pro" is in the CF name, but the query puts it in the space part.
    expect(textFilterMatches('prod-cf / open / dev', '/open/pro')).toBe(false);
    expect(textFilterMatches(text, 'a/b/c/d')).toBe(false);
  });

  it('keeps a slash literal when the text has no " / " parts', () => {
    expect(textFilterMatches('app.example.com/api/v1', '/api')).toBe(true);
    expect(textFilterMatches('app.example.com/api/v1', '/web')).toBe(false);
  });
});
