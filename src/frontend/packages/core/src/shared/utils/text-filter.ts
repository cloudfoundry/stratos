/**
 * The list text filter. Every word of `query` must appear in `text`, in
 * any order, ignoring case: "open pro" finds "pro-open-api".
 *
 * Text shown as parts joined by " / " (the CF / Org / Space column) is
 * matched part by part when the query has a "/": parts line up from the
 * left and an empty part matches anything, so against "cf / org / space"
 * the query "/open/pro" means any CF, an org holding "open" and a space
 * holding "pro".
 *
 * Several fields can be searched at once by passing them as an array.
 */
export function textFilterMatches(text: string | readonly (string | undefined | null)[], query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) {
    return true;
  }
  const hay = (typeof text === 'string' ? text : text.filter(t => t != null).join('\n')).toLowerCase();
  if (q.includes('/') && hay.includes(' / ')) {
    const parts = q.split('/');
    const segments = hay.split(' / ');
    return parts.length <= segments.length && parts.every((part, i) => allWordsIn(segments[i], part));
  }
  return allWordsIn(hay, q);
}

function allWordsIn(hay: string, query: string): boolean {
  return query.split(/\s+/).filter(Boolean).every(word => hay.includes(word));
}
