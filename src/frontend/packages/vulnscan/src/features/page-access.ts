import { ElementRef, Signal, computed, effect, inject, resource } from '@angular/core';
import { loadAccess, pagesFor } from '@stratosui/vulnscan-core';

import { VULNSCAN_HOST } from '../vulnscan-host';
import { isAbort } from './vulnerabilities/coverage';

/** The CFs with a scanner, and which pages the viewer may see of them. Call it where a component's fields are set. */
export function pageAccess() {
  const host = inject(VULNSCAN_HOST);
  const listedRes = resource({ loader: ({ abortSignal }) => host.foundations(abortSignal) });
  const listed = computed(() => (listedRes.hasValue() ? listedRes.value() : undefined));
  const accessRes = resource({
    params: () => listed()?.served,
    loader: ({ params, abortSignal }) => loadAccess(host, params, abortSignal),
  });
  /** Each CF's answer; none until all are there. */
  const access = computed(() => (accessRes.hasValue() ? accessRes.value() : undefined));
  const reading = computed(() => listedRes.isLoading() || accessRes.isLoading());
  return {
    listed,
    access,
    reading,
    pages: computed(() => {
      const answers = access();
      return answers && pagesFor(answers);
    }),
    /** A CF answered, so a page that is not offered is one the viewer may not see. */
    answered: computed(() => !!access()?.some(o => o.ok)),
    failure: computed(() => {
      const listing = listedRes.error();
      if (listing && !isAbort(listing)) {
        return `The Cloud Foundry endpoints with a scanner could not be listed: ${listing.message}`;
      }
      const error = accessRes.error();
      return error && !isAbort(error) ? `The scanners could not be asked: ${error.message}` : '';
    }),
    again: () => {
      if (!reading()) {
        (listedRes.error() ? listedRes : accessRes).reload();
      }
    },
  };
}

/**
 * A Retry goes once it has worked: focus on it moves to the heading instead
 * of being lost (WCAG 2.4.3). An effect runs before the template, so the
 * button is still there.
 */
export function focusAfterRetry(shown: () => boolean, retry: Signal<ElementRef<HTMLElement> | undefined>, heading: Signal<ElementRef<HTMLElement> | undefined>): void {
  effect(() => {
    if (!shown() && retry() && document.activeElement === retry()?.nativeElement) {
      heading()?.nativeElement.focus();
    }
  });
}
