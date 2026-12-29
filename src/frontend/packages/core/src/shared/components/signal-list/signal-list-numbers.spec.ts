import { describe, expect, it } from 'vitest';

import { groupSeparator, numberSpaces, onesDigitEnd } from './signal-list-numbers';

describe('onesDigitEnd', () => {
  const upTo = (text: string, locale: string) => text.slice(0, onesDigitEnd(text, groupSeparator(locale)));

  it.each([
    ['12', 'en', '12'],
    ['at least 12', 'en', 'at least 12'],
    ['-5', 'en', '-5'],
    ['12 of 13', 'en', '12'],
    ['12 of 130', 'fr', '12'],
    ['2 / 3', 'en', '2'],
    ['0/1', 'en', '0'],
    ['1.5 GB', 'en', '1'],
    ['16.0 GB', 'en', '16'],
    ['768 MB', 'en', '768'],
    ['10Gi', 'en', '10'],
  ])('of "%s" (%s) is after "%s"', (text, locale, expected) => {
    expect(upTo(text, locale)).toBe(expected);
  });

  it('goes over the thousands of the language, not over a decimal sign', () => {
    expect([upTo('1,024 MB', 'en'), upTo('1.024 MB', 'de'), upTo('1.5 GB', 'de'), upTo('1.024 MB', 'en')]).toEqual(['1,024', '1.024', '1', '1']);
    for (const locale of ['fr', 'de-CH', 'en-IN']) {
      const number = (1234567).toLocaleString(locale);
      expect(upTo(`${number} MB`, locale)).toBe(number);
    }
  });

  it('takes a dash for a first number that is not there yet', () => {
    expect(upTo('— / 3', 'en')).toBe('—');
  });

  it('is the end of a text without a number, whatever space follows', () => {
    expect(['Unlimited', '∞', '—', ''].map(text => upTo(`${text} `, 'en'))).toEqual(['Unlimited', '∞', '—', '']);
  });
});

describe('numberSpaces', () => {
  it('makes up for the longest rest, within the room of each', () => {
    expect(numberSpaces([{ rest: 40, room: 0 }, { rest: 0, room: 100 }, { rest: 10, room: 12 }, { rest: 0, room: -5 }])).toEqual([0, 40, 12, 0]);
    expect(numberSpaces([])).toEqual([]);
  });

  it('goes by a longest rest that is given', () => {
    expect(numberSpaces([{ rest: 40, room: 100 }, { rest: 10, room: 100 }], 30)).toEqual([0, 20]);
  });
});
