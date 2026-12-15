import { describe, expect, it, vi } from 'vitest';
import { exportIsComplete } from './exports';

const CSV_HEAD = 'cf,app_guid,app_name\n';
const CSV_END = '#complete,2,visible\n';
const ROW = '{"app_guid":"p1","vuln_id":"CVE-2026-0001"}\n';
const JSON_END = '{"complete":true,"rows":2,"scope":"visible"}\n';

describe('exportIsComplete', () => {
  it.each([
    ['csv', 'with its last line', `${CSV_HEAD}a,p1,one\na,p2,two\n${CSV_END}`, true],
    ['csv', 'of zero rows', `${CSV_HEAD}#complete,0,visible\n`, true],
    ['csv', 'with its last line padded to the width of the header', `${CSV_HEAD}a,p1,one\n#complete,1,foundation,,,\r\n`, true],
    ['csv', 'cut between two rows', `${CSV_HEAD}a,p1,one\n`, false],
    ['csv', 'cut within its last line', `${CSV_HEAD}a,p1,one\n#complete,1`, false],
    ['csv', 'with the line before its end', `${CSV_HEAD}${CSV_END}a,p1,one\n`, false],
    ['csv', 'that is empty', '', false],
    ['ndjson', 'with its last line', `${ROW}${ROW}${JSON_END}`, true],
    ['ndjson', 'of zero rows', '{"complete":true,"rows":0,"scope":"visible"}\n', true],
    ['ndjson', 'cut between two rows', ROW, false],
    ['ndjson', 'cut within a row', `${ROW}{"app_guid":"p`, false],
    ['ndjson', 'that says it is not complete', `${ROW}{"complete":false}\n`, false],
    ['ndjson', 'that ends in no object', `${ROW}null\n`, false],
    ['ndjson', 'that is empty', '', false],
  ] as const)('a %s file %s', async (format, _what, text, complete) => {
    expect(await exportIsComplete(new Blob([text]), format)).toBe(complete);
  });

  it('reads only the end of the file', async () => {
    const file = new Blob([CSV_HEAD, 'a,p1,one\n'.repeat(100_000), CSV_END]);
    file.text = vi.fn(() => Promise.reject(new Error('the whole file was read')));
    const slice = vi.spyOn(file, 'slice');
    expect(await exportIsComplete(file, 'csv')).toBe(true);
    expect((await slice.mock.results[0].value as Blob).size).toBeLessThan(5_000);
  });
});
