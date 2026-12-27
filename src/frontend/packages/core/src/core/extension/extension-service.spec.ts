import { Component, provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Title } from '@angular/platform-browser';
import { Router, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { describe, expect, it } from 'vitest';

import {
  StratosAppSummaryCard, StratosTab, StratosTabType, getAppSummaryCardsFromExtensions, getRoutesFromExtensions,
} from './extension-service';

describe('app summary cards', () => {
  it('returns no cards when none is declared', () => {
    // A spec file runs in its own context, so nothing is declared yet.
    expect(getAppSummaryCardsFromExtensions()).toEqual([]);
  });

  it('declared summary cards are returned in order', () => {
    @Component({ selector: 'app-first-card', template: '' })
    class FirstCard { }
    @Component({ selector: 'app-second-card', template: '' })
    class SecondCard { }

    const hidden = () => of(false);
    StratosAppSummaryCard({ hidden })(FirstCard);
    StratosAppSummaryCard()(SecondCard);

    expect(getAppSummaryCardsFromExtensions()[0].hidden).toBe(hidden);
    expect(getAppSummaryCardsFromExtensions().map(c => c.component)).toEqual([FirstCard, SecondCard]);
  });
});

// SC 2.4.2: an extension's tab is a page of its own, titled like the built-in tabs.
describe('extension tabs', () => {
  it('put their label before the name of the app in the page title', async () => {
    @Component({ selector: 'app-extension-tab', template: '' })
    class ExtensionTab { }
    StratosTab({ type: StratosTabType.Application, label: 'Vulnerabilities', link: 'vulnerabilities' })(ExtensionTab);

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([{ path: 'apps/:id', title: () => of('my-app'), children: getRoutesFromExtensions(StratosTabType.Application) }]),
      ],
    });
    await TestBed.inject(Router).navigateByUrl('/apps/1/vulnerabilities');
    expect(TestBed.inject(Title).getTitle()).toBe('Vulnerabilities - my-app');
  });
});
