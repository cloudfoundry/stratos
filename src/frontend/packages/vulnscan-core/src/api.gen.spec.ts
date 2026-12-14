// @vitest-environment node
// (reads the spec and the generated file from disk)
import { readFileSync } from 'node:fs';
import openapiTS, { astToString, COMMENT_HEADER } from 'openapi-typescript';
import { describe, expect, it } from 'vitest';

// The same steps as `bun run vulnscan:gen`: the generator's own header, then
// the printed types for the spec with default options.
describe('api.gen.ts', () => {
  it('regenerates to the committed file', async () => {
    const spec = new URL('../openapi/vulnscan-v1.yaml', import.meta.url);
    const generated = COMMENT_HEADER + astToString(await openapiTS(spec));
    const committed = readFileSync(new URL('./api.gen.ts', import.meta.url), 'utf8');
    expect(generated).toBe(committed);
  });
});
