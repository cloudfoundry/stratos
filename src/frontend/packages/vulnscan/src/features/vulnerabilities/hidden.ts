import { Signal, signal } from '@angular/core';

/** A part of the pages that the person can hide. */
export interface Hidden {
  hidden: Signal<boolean>;
  toggle(): void;
}

/** Whether a part of the pages is hidden, kept in the browser as `stratos.vulnscan.<part>-hidden`. */
export function rememberHidden(part: 'filters' | 'totals'): Hidden {
  const key = `stratos.vulnscan.${part}-hidden`;
  const hidden = signal(read(key));
  return {
    hidden: hidden.asReadonly(),
    toggle: () => {
      hidden.update(now => !now);
      try {
        localStorage.setItem(key, String(hidden()));
      } catch {
        // Without storage it shows again on the next visit.
      }
    },
  };
}

function read(key: string): boolean {
  try {
    return localStorage.getItem(key) === 'true';
  } catch {
    return false;
  }
}
