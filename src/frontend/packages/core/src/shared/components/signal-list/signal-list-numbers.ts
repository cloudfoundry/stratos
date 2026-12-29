/** The thousands separator of a language, that of the browser without one; '' where there is none. */
export function groupSeparator(locale?: string): string {
  return new Intl.NumberFormat(locale).formatToParts(1234567).find(part => part.type === 'group')?.value ?? '';
}

/**
 * Where the part of a text ends that lines up with the other rows: after
 * the ones digit of its first number, after a dash in the place of that
 * number ("— / 3"), or at the end of a text without a number.
 */
export function onesDigitEnd(text: string, group: string): number {
  const dash = /^\s*[—–-](?!\p{Nd})/u.exec(text);
  if (dash) return dash[0].length;
  // Two digits between separators: 12,34,567 in India.
  const g = !group ? '(?!)' : /\s/.test(group) ? '\\s' : group.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const number = new RegExp(`\\p{Nd}+(?:(?:${g}\\p{Nd}{2,3})*${g}\\p{Nd}{3}(?!\\p{Nd}))?`, 'u').exec(text);
  return number ? number.index + number[0].length : text.trimEnd().length;
}

/**
 * The space each text needs on its right, so that what lines up does: up
 * to the longest rest, the part of a text after that, but no more than
 * there is room for beside the text.
 */
export function numberSpaces(
  texts: readonly { readonly rest: number; readonly room: number }[],
  longest = Math.max(0, ...texts.map(t => t.rest)),
): number[] {
  return texts.map(({ rest, room }) => Math.max(0, Math.min(longest - rest, room)));
}
