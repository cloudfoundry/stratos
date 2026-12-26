import { InjectionToken } from '@angular/core';

export type SaveFile = (blob: Blob, name: string) => void;

/** How long a file keeps its address: a browser can still read it after the click, or first ask where to save it. */
const KEEP_MS = 60_000;

/** Hands a file to the browser to save, through a link it clicks. */
export function saveFile(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), KEEP_MS);
}

export const VULNSCAN_SAVE_FILE = new InjectionToken<SaveFile>('VULNSCAN_SAVE_FILE', {
  providedIn: 'root',
  factory: () => saveFile,
});
