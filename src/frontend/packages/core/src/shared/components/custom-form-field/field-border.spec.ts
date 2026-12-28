import { readdirSync, readFileSync } from 'fs';
import { join, relative } from 'path';
import { describe, expect, it } from 'vitest';

// A field's edge shows where to type and must reach 3 : 1 against what is
// around it (WCAG 1.4.11). The card border is 1.2 : 1, so a field takes the
// field border, border-input-border.
const packages = join(import.meta.dirname, '../../../../..');

const templates = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
  const path = join(dir, entry.name);
  if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : templates(path);
  return /\.html$|\.component\.ts$/.test(entry.name) ? [path] : [];
});

describe('field borders', () => {
  const files = readdirSync(packages, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name !== 'node_modules')
    .flatMap(entry => templates(join(packages, entry.name)));
  // A box with a focus-within ring is the field that a person sees; the input
  // in it has no border.
  const fields = files.flatMap(file => [...readFileSync(file, 'utf8').matchAll(/<([a-z-]+)\b(?:"[^"]*"|'[^']*'|[^>"'])*>/g)]
    .filter(([tag, name]) => /^(?:input|select|textarea)$/.test(name) || tag.includes('focus-within:ring'))
    .map(match => ({ file: relative(packages, file), tag: match[0] })))
    .filter(field => !/type="(?:checkbox|radio|hidden|file)"/.test(field.tag));

  it('finds the fields', () => {
    expect(fields.length).toBeGreaterThan(50);
  });

  it('draws no field with the card border', () => {
    expect(fields.filter(field => field.tag.includes('border-content-border')).map(field => field.file)).toEqual([]);
  });
});
