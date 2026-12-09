import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { describe, it, expect, beforeEach } from 'vitest';

import { getGitHubAPIURL, GITHUB_API_URL, GitSCMService } from '@stratosui/git';
import { STORE_TEST_PROVIDERS } from '@stratosui/store/testing';

import { ApplicationDeploySourceTypes } from '../deploy-application/deploy-application-steps.types';
import { NewApplicationBaseStepComponent } from './new-application-base-step.component';

describe('NewApplicationBaseStepComponent', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [
        NewApplicationBaseStepComponent
      ],
      providers: [
        provideZonelessChangeDetection(),
        provideNoopAnimations(),
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        ...STORE_TEST_PROVIDERS,
        GitSCMService,
        { provide: GITHUB_API_URL, useFactory: getGitHubAPIURL }
      ]
    })
      // The real source types need the Cloud Foundry entity catalog
      .overrideProvider(ApplicationDeploySourceTypes, { useValue: { types: signal([]) } })
      .compileComponents();
  });

  it('puts its heading one level below the page title', async () => {
    const fixture = TestBed.createComponent(NewApplicationBaseStepComponent);
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('h2')?.textContent).toBe('Select application source');
  });
});
