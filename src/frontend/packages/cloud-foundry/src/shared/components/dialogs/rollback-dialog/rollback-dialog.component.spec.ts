import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { MAT_DIALOG_DATA, TailwindDialogRef } from '@stratosui/core';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';

import { RollbackDialogComponent } from './rollback-dialog.component';
import { RevisionsService, RevisionRow } from '../../../services/revisions.service';
import type { AsyncJobResult } from '../../../../services/async-jobs/async-job.types';
import { StratosJobError } from '../../../../services/async-jobs/async-job.types';
import type { RollbackResult } from '../../../services/revisions.service';

const mockRevision: RevisionRow = {
  guid: 'rev-guid-5',
  version: 5,
  description: 'Fixed memory leak in worker',
  deployable: true,
  created_at: '2026-01-15T10:00:00Z',
  droplet: { guid: 'droplet-abc' },
  deployed: false,
};

describe('RollbackDialogComponent', () => {
  let component: RollbackDialogComponent;
  let fixture: ComponentFixture<RollbackDialogComponent>;
  let revisionsServiceMock: { rollback: ReturnType<typeof vi.fn> };
  let dialogRefMock: { close: ReturnType<typeof vi.fn> };

  beforeEach(async () => {
    revisionsServiceMock = { rollback: vi.fn() };
    dialogRefMock = { close: vi.fn() };

    await TestBed.configureTestingModule({
      imports: [NoopAnimationsModule, RollbackDialogComponent],
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: RevisionsService, useValue: revisionsServiceMock },
        { provide: TailwindDialogRef, useValue: dialogRefMock },
        {
          provide: MAT_DIALOG_DATA,
          useValue: {
            revision: mockRevision,
            cnsi: 'cf-cnsi-guid',
            appGuid: 'app-guid-123',
          },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(RollbackDialogComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('renders revision version and description in the template', () => {
    const el: HTMLElement = fixture.nativeElement;
    expect(el.textContent).toContain('#5');
    expect(el.textContent).toContain('Fixed memory leak in worker');
  });

  it('shows strategy as read-only label "rolling" — no select or input', () => {
    const el: HTMLElement = fixture.nativeElement;
    expect(el.querySelector('select')).toBeNull();
    expect(el.querySelector('input[name="strategy"]')).toBeNull();
    expect(el.textContent).toContain('rolling');
  });

  it('calls service.rollback with revision guid and strategy "rolling" on confirm', async () => {
    const completeResult: AsyncJobResult<RollbackResult> = {
      status: 'COMPLETE',
      state: {
        appGuid: 'app-guid-123',
        revisionGuid: 'rev-guid-5',
        strategy: 'rolling',
        deploymentGuid: 'dep-guid',
        stages: [],
      },
    };
    revisionsServiceMock.rollback.mockResolvedValue(completeResult);

    await component.confirm();

    expect(revisionsServiceMock.rollback).toHaveBeenCalledWith(
      'cf-cnsi-guid',
      'app-guid-123',
      'rev-guid-5',
      { strategy: 'rolling' },
    );
  });

  it('closes dialog with ok:true, stateChanged:true on COMPLETE', async () => {
    const completeResult: AsyncJobResult<RollbackResult> = {
      status: 'COMPLETE',
      state: {
        appGuid: 'app-guid-123',
        revisionGuid: 'rev-guid-5',
        strategy: 'rolling',
        deploymentGuid: 'dep-guid',
        stages: [],
      },
    };
    revisionsServiceMock.rollback.mockResolvedValue(completeResult);

    await component.confirm();

    expect(dialogRefMock.close).toHaveBeenCalledWith({ ok: true, stateChanged: true });
  });

  it('keeps the dialog open and says the result is unknown on UNKNOWN', async () => {
    // UNKNOWN: the rollback ended but its result could not be determined.
    // It must not close as if it had worked.
    revisionsServiceMock.rollback.mockResolvedValue({ status: 'UNKNOWN', state: undefined } as AsyncJobResult<RollbackResult>);

    await component.confirm();

    expect(dialogRefMock.close).not.toHaveBeenCalled();
    expect(component.errorMessage()).toBe(
      'Roll back to revision #5: the operation ended, but its result could not be determined. '
      + 'The Revisions tab shows the current state.',
    );
  });

  it('closing after an unknown result asks the Revisions tab to re-read', async () => {
    revisionsServiceMock.rollback.mockResolvedValue({ status: 'UNKNOWN', state: undefined } as AsyncJobResult<RollbackResult>);
    await component.confirm();

    component.cancel();

    expect(dialogRefMock.close).toHaveBeenCalledWith({ ok: false, stateChanged: true });
  });

  it('sets errorMessage and does NOT close dialog when StratosJobError is thrown', async () => {
    const failedJob = {
      id: 'job-123',
      kind: 'rollback',
      state: 'FAILED' as const,
      startedAt: '',
      updatedAt: '',
      errors: [{ code: 'stratos.rollback.deployment_poll', message: 'Deployment canceled' }],
    };
    revisionsServiceMock.rollback.mockRejectedValue(new StratosJobError(failedJob));

    await component.confirm();

    expect(component.errorMessage()).toBe('Deployment canceled');
    expect(dialogRefMock.close).not.toHaveBeenCalled();
  });

  it('shows the CF detail of a failed job rather than its title', async () => {
    revisionsServiceMock.rollback.mockRejectedValue(new StratosJobError({
      id: 'job-124', kind: 'rollback', state: 'FAILED', startedAt: '', updatedAt: '',
      errors: [{ code: 'cf.v3.10008', message: 'CF-UnprocessableEntity', detail: 'Revision is not deployable' }],
    }));

    await component.confirm();

    expect(component.errorMessage()).toBe('Revision is not deployable');
  });

  it('shows the CF detail when the rollback fails on the fast path', async () => {
    revisionsServiceMock.rollback.mockRejectedValue(new HttpErrorResponse({
      error: { errors: [{ code: 10008, title: 'CF-UnprocessableEntity', detail: 'Revision is not deployable' }] },
      status: 422, statusText: 'Unprocessable Entity',
    }));

    await component.confirm();

    expect(component.errorMessage()).toBe('Revision is not deployable');
    expect(dialogRefMock.close).not.toHaveBeenCalled();
  });

  it('Cancel button is disabled while inFlight', async () => {
    // Make rollback hang by not resolving
    let resolveRollback!: (v: any) => void;
    revisionsServiceMock.rollback.mockReturnValue(
      new Promise(res => { resolveRollback = res; }),
    );

    const confirmPromise = component.confirm();
    await fixture.whenStable();

    // While in flight, the cancel button should be disabled
    const cancelBtn: HTMLButtonElement | null = fixture.nativeElement.querySelector('[data-testid="cancel-btn"]');
    expect(cancelBtn?.disabled).toBe(true);
    // The pressed button keeps focus: the dialog stays open when this fails.
    const confirmBtn: HTMLButtonElement = fixture.nativeElement.querySelector('[data-testid="confirm-btn"]');
    expect(confirmBtn.disabled).toBe(false);
    expect(confirmBtn.getAttribute('aria-disabled')).toBe('true');

    // Clean up
    resolveRollback({ status: 'COMPLETE', state: { appGuid: '', revisionGuid: '', strategy: 'rolling', deploymentGuid: '', stages: [] } });
    await confirmPromise;
  });
});
