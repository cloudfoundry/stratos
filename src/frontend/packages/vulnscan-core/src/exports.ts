// The end of an export's file, which says whether the file is whole.

export type ExportFormat = 'csv' | 'ndjson';

/** More than the last line of any complete export, in bytes. */
const TAIL = 1024;

/**
 * Whether the file ends with the line a scanner puts after the last row:
 * "#complete,<rows>,<scope>" in CSV, an object with `complete: true` in
 * JSON lines. An export that breaks off after the first byte still comes
 * as a good answer, only without that line. Reads the end of the file
 * alone, since an export can be large.
 */
export async function exportIsComplete(file: Blob, format: ExportFormat): Promise<boolean> {
  const end = await file.slice(-TAIL).text();
  const last = end.trimEnd().split('\n').at(-1) ?? '';
  if (format === 'csv') {
    return /^#complete,\d+,/.test(last);
  }
  try {
    const line: unknown = JSON.parse(last);
    return typeof line === 'object' && line !== null && 'complete' in line && line.complete === true;
  } catch {
    return false;
  }
}
