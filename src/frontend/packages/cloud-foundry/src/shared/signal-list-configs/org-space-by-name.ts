import type { SignalListDropdownOption } from '@stratosui/core';
import { naturalCompare } from '@stratosui/core';

/**
 * Org/space dropdown options for "match by name" mode: "All", then each
 * distinct name once, naturally sorted. The option value is the name, so
 * one pick covers every org (or space) of that name across the CFs.
 * Names compare exactly: CF names are case sensitive.
 */
export function nameOptions(names: Iterable<string | undefined>): SignalListDropdownOption[] {
  const unique = Array.from(new Set(Array.from(names).filter((n): n is string => !!n))).sort(naturalCompare);
  return [{ label: 'All', value: null }, ...unique.map(n => ({ label: n, value: n }))];
}
