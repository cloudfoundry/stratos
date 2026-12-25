import { HttpHeaders } from '@angular/common/http';
import { HttpTestingController } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BASE_TEST_PROVIDERS, STORE_TEST_PROVIDERS } from '@test-framework/core-test.helper';
import { configureZonelessTestBed } from '@test-framework/zoneless-testbed.helper';
import { APP_TITLE } from '../../../core/core.types';
import { LocalAccountWizardComponent } from './local-account-wizard.component';

const SAVE_URL = '/pp/v1/setup/save';
const VERIFY_URL = '/api/v1/auth/verify';

describe('LocalAccountWizardComponent', () => {
  let component: LocalAccountWizardComponent;
  let fixture: ComponentFixture<LocalAccountWizardComponent>;
  let httpMock: HttpTestingController;

  const el = (): HTMLElement => fixture.nativeElement;
  const finishButton = () => el().querySelector<HTMLButtonElement>('#stepper_next')!;
  const overlayShown = () => !!el().querySelector('.loading-page__overlay');
  const stepError = () => el().querySelector('app-steppers [role="alert"]')?.textContent?.trim() ?? '';

  // A flushed response resolves the step through a chain of promises that
  // no pending task tracks, so drain the microtasks before waiting for CD.
  const settle = async () => {
    await new Promise(resolve => setTimeout(resolve));
    await fixture.whenStable();
  };

  const submitPassword = async () => {
    component.passwordForm.setValue({ adminPassword: 'secret', adminPasswordConfirm: 'secret' });
    await fixture.whenStable();
    finishButton().click();
    await settle();
  };

  beforeEach(async () => {
    await configureZonelessTestBed({
      imports: [LocalAccountWizardComponent, NoopAnimationsModule],
      providers: [
        ...BASE_TEST_PROVIDERS,
        ...STORE_TEST_PROVIDERS,
        { provide: APP_TITLE, useValue: 'Stratos' },
      ],
    }).compileComponents();

    httpMock = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(LocalAccountWizardComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  // The step only refused to finish; nothing said why.
  it('says the two passwords do not match', async () => {
    const type = async (id: string, value: string) => {
      const input = el().querySelector<HTMLInputElement>(`#${id}`)!;
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await fixture.whenStable();
      return input;
    };
    const describedBy = (input: Element) =>
      el().querySelector(`[id="${input.getAttribute('aria-describedby')}"]`)?.textContent?.trim();

    await type('adminPassword', 'first');
    const confirm = el().querySelector('#adminPasswordConfirm')!;
    expect(describedBy(confirm), 'not before the user has typed it').toBeUndefined();

    await type('adminPasswordConfirm', 'second');
    expect(describedBy(confirm)).toBe('This does not match the password');
    expect(confirm.getAttribute('aria-invalid')).toBe('true');

    await type('adminPassword', 'second');
    expect(describedBy(confirm)).toBeUndefined();
  });

  it('shows the saving overlay while the save is in flight', async () => {
    await submitPassword();

    expect(overlayShown()).toBe(true);
    httpMock.expectOne(SAVE_URL);
  });

  // Regression (#6020): a failed save left the full-screen overlay up
  // forever, with the error hidden behind it.
  it('clears the overlay and shows the error when the save fails', async () => {
    await submitPassword();

    httpMock.expectOne(SAVE_URL).flush({ error: 'database unavailable' }, { status: 500, statusText: 'Error' });
    await settle();

    expect(component.applyingSetup()).toBe(false);
    expect(overlayShown()).toBe(false);
    expect(stepError()).toContain('database unavailable');
  });

  it('clears the overlay and shows an error when the backend never confirms the setup', async () => {
    await submitPassword();

    vi.useFakeTimers();
    httpMock.expectOne(SAVE_URL).flush(null);

    // The backend keeps answering "setup required".
    for (let i = 0; i < 40; i++) {
      await vi.advanceTimersByTimeAsync(1000);
      httpMock.match(VERIFY_URL).forEach(req => req.flush(null, {
        status: 503,
        statusText: 'Service Unavailable',
        headers: new HttpHeaders({ 'Stratos-Setup-Required': 'true' }),
      }));
    }
    vi.useRealTimers();
    await settle();

    expect(component.applyingSetup()).toBe(false);
    expect(overlayShown()).toBe(false);
    expect(stepError()).toContain('did not confirm');
  });

  it('clears the overlay and shows an error when the save never answers', async () => {
    component.passwordForm.setValue({ adminPassword: 'secret', adminPasswordConfirm: 'secret' });
    await fixture.whenStable();

    vi.useFakeTimers();
    finishButton().click();
    httpMock.expectOne(SAVE_URL);
    await vi.advanceTimersByTimeAsync(61000);
    vi.useRealTimers();
    await settle();

    expect(component.applyingSetup()).toBe(false);
    expect(overlayShown()).toBe(false);
    expect(stepError()).toContain('did not answer');
    httpMock.expectNone(VERIFY_URL);
  });

  it('reloads the app once the backend leaves setup mode', async () => {
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => undefined);
    await submitPassword();

    httpMock.expectOne(SAVE_URL).flush(null);
    await settle();
    httpMock.expectOne(VERIFY_URL).flush(null, { status: 401, statusText: 'Unauthorized' });
    await settle();

    expect(assign).toHaveBeenCalledWith(`${window.location.protocol}//${window.location.host}`);
    expect(stepError()).toBe('');
  });

  describe('setup token', () => {
    const tokenField = () => el().querySelector<HTMLInputElement>('#setupToken');

    const requireToken = async () => {
      httpMock.expectOne('/pp/v1/version').flush({ setup_token_required: true });
      await settle();
    };

    it('shows no token field when Jetstream does not ask for one', async () => {
      httpMock.expectOne('/pp/v1/version').flush({ proxy_version: 'dev' });
      await settle();

      expect(tokenField()).toBeNull();
    });

    it('shows the field, holds back Finish until a token is typed, and sends it', async () => {
      await requireToken();
      expect(tokenField()).not.toBeNull();

      component.passwordForm.setValue({ adminPassword: 'secret', adminPasswordConfirm: 'secret' });
      await settle();
      expect(finishButton().getAttribute('aria-disabled')).toBe('true');

      tokenField()!.value = 'from-the-log';
      tokenField()!.dispatchEvent(new Event('input'));
      await settle();
      expect(finishButton().getAttribute('aria-disabled')).toBeNull();

      finishButton().click();
      await settle();
      const save = httpMock.expectOne(SAVE_URL);
      expect(save.request.headers.get('X-Stratos-Setup-Token')).toBe('from-the-log');
    });

    it('shows Jetstream\'s refusal when the token is wrong', async () => {
      await requireToken();
      component.passwordForm.setValue({ adminPassword: 'secret', adminPasswordConfirm: 'secret' });
      tokenField()!.value = 'wrong';
      tokenField()!.dispatchEvent(new Event('input'));
      await settle();
      finishButton().click();
      await settle();

      httpMock.expectOne(SAVE_URL).flush(
        { error: 'A valid setup token is required - find it in the console\'s server log or in SETUP_TOKEN' },
        { status: 401, statusText: 'Unauthorized' },
      );
      await settle();

      expect(stepError()).toContain('A valid setup token is required');
    });
  });
});
