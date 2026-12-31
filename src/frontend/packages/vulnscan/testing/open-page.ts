import { provideLocationMocks } from '@angular/common/testing';
import { CUSTOM_ELEMENTS_SCHEMA, Type, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { expect } from 'vitest';

import { AuthSignalService, PageHeaderComponent } from '@stratosui/core';
import { Access, Foundation } from '@stratosui/vulnscan-core';

import { FakeCall, FakeHost, foundation } from '../../vulnscan-core/testing/fake-host';
import { VULNSCAN_HOST } from '../src/vulnscan-host';
import { VULNSCAN_ROUTES } from '../src/vulnscan-routing.module';

export type Answer = (call: FakeCall) => unknown;

/** The access of an admin, unless said otherwise. */
export const access = (over: Partial<Access> = {}): Access => ({ cf: '', level: 'all', foundation_scope: true, manage: false, org_summary_orgs: [], ...over });

/**
 * Answers each path, without its query, from `given`: first the entry for
 * the CF ("b summary"), then the one for all. The coverage of a CF is
 * "coverage", and every other path goes without its /v1/.
 */
export const answering = (given: Record<string, Answer>): Answer => call => {
  const path = call.path.split('?')[0].replace(/^\/v1\/cfs\/.*\/coverage$/, 'coverage').replace(/^\/v1\//, '');
  const own = given[`${call.id} ${path}`] ?? given[path];
  expect(own, `an answer for ${call.path}`).toBeDefined();
  return own(call);
};

/** Opens a vulnscan page by its address, over a host that answers with `answer`. */
export async function openPage(page: Type<unknown>, url: string, answer: Answer, served: Foundation[] = [foundation('a')], unserved = 0,
  host = new FakeHost(answer, { served, unserved })) {
  TestBed.configureTestingModule({
    providers: [
      provideRouter(VULNSCAN_ROUTES), provideLocationMocks(),
      { provide: AuthSignalService, useValue: { sessionData: signal({ config: {} }) } },
      { provide: VULNSCAN_HOST, useValue: host },
    ],
  });
  TestBed.overrideComponent(page, { remove: { imports: [PageHeaderComponent] }, add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] } });
  const harness = await RouterTestingHarness.create();
  document.body.append(harness.fixture.nativeElement);
  await harness.navigateByUrl(url);
  await harness.fixture.whenStable();
  const all = (selector: string) => Array.from((harness.fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(selector));
  return {
    host, all,
    texts: (selector: string) => all(selector).map(e => e.textContent!.replace(/\s+/g, ' ').trim()),
    click: async (selector: string) => {
      expect(all(selector), selector).toHaveLength(1);
      all(selector)[0].focus();
      all(selector)[0].click();
      await harness.fixture.whenStable();
    },
    settled: () => harness.fixture.whenStable(),
    asked: (path: string) => host.calls.filter(c => c.path.startsWith(path)),
    url: () => decodeURIComponent(TestBed.inject(Router).url),
  };
}
