/** `keys` with `key` taken out and put before or after `target`. */
export function dropIn(keys: readonly string[], key: string, target: string, after: boolean): string[] {
  const rest = keys.filter(k => k !== key);
  rest.splice(rest.indexOf(target) + (after ? 1 : 0), 0, key);
  return rest;
}
