import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { describe, it, expect, beforeEach } from 'vitest';

import { AnalysisInfoCardComponent } from './analysis-info-card.component';

describe('AnalysisInfoCardComponent', () => {
  let component: AnalysisInfoCardComponent;
  let fixture: ComponentFixture<AnalysisInfoCardComponent>;
  let httpMock: HttpTestingController;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
      imports: [
        AnalysisInfoCardComponent,
      ]
    }).compileComponents();
  });

  beforeEach(async () => {
    fixture = TestBed.createComponent(AnalysisInfoCardComponent);
    component = fixture.componentInstance;
    httpMock = TestBed.inject(HttpTestingController);
    await fixture.whenStable();
  });

  const body = () => fixture.nativeElement.querySelector('.markdown-body').innerHTML;

  // The resource sends its request on the next tick.
  function showAnalyzer(analyzer: object) {
    fixture.componentRef.setInput('analyzer', analyzer);
    TestBed.tick();
  }

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('shows the description of the analyzer, and keeps it for one without a description', async () => {
    httpMock.expectNone(() => true);

    showAnalyzer({ name: 'popeye', descriptionUrl: '/popeye.md' });
    httpMock.expectOne('/popeye.md').flush('Description from **/popeye.md**');
    await fixture.whenStable();
    expect(body()).toContain('<strong>/popeye.md</strong>');

    showAnalyzer({ name: 'other' });
    await fixture.whenStable();
    expect(body()).toContain('<strong>/popeye.md</strong>');
    httpMock.verify();
  });

  it('says the description is missing on a 404', async () => {
    showAnalyzer({ name: 'popeye', descriptionUrl: '/popeye.md' });
    httpMock.expectOne('/popeye.md').flush('', { status: 404, statusText: 'Not Found' });
    await fixture.whenStable();

    expect(body()).toContain('Unable to load description for this Analyzer');
  });

  it('says an error occurred on any other failure', async () => {
    showAnalyzer({ name: 'popeye', descriptionUrl: '/popeye.md' });
    httpMock.expectOne('/popeye.md').flush('', { status: 500, statusText: 'Server Error' });
    await fixture.whenStable();

    expect(body()).toContain('An error occurred retrieving description for this Analyzer');
  });
});
