import { HttpHeaders } from '@angular/common/http';
import { HttpTestingController } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';

import { BASE_TEST_PROVIDERS } from '@test-framework/core-test.helper';
import { configureZonelessTestBed } from '@test-framework/zoneless-testbed.helper';
import { UaaSetupDataService } from '../../../core/uaa-setup-data.service';
import { SetupTokenFieldComponent } from './setup-token-field.component';

describe('SetupTokenFieldComponent', () => {
  let fixture: ComponentFixture<SetupTokenFieldComponent>;
  let service: UaaSetupDataService;
  let http: HttpTestingController;

  const field = () => fixture.nativeElement.querySelector('#setupToken') as HTMLInputElement | null;

  beforeEach(async () => {
    await configureZonelessTestBed({
      imports: [SetupTokenFieldComponent],
      providers: [...BASE_TEST_PROVIDERS],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
    service = TestBed.inject(UaaSetupDataService);
    fixture = TestBed.createComponent(SetupTokenFieldComponent);
    await fixture.whenStable();
  });

  it('is hidden until Jetstream says a token is required', async () => {
    expect(field()).toBeNull();

    const loaded = service.loadTokenRequirement();
    http.expectOne('/pp/v1/version').flush({ proxy_version: 'dev', setup_token_required: true });
    await loaded;
    await fixture.whenStable();

    expect(field()).not.toBeNull();
  });

  it('stays hidden when Jetstream does not report a requirement', async () => {
    const loaded = service.loadTokenRequirement();
    http.expectOne('/pp/v1/version').flush({ proxy_version: 'dev' });
    await loaded;
    await fixture.whenStable();

    expect(field()).toBeNull();
  });

  it('keeps what is typed for the setup requests to send', async () => {
    const loaded = service.loadTokenRequirement();
    http.expectOne('/pp/v1/version').flush({ setup_token_required: true });
    await loaded;
    await fixture.whenStable();

    const input = field()!;
    input.value = 'abc123';
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();

    expect(service.setupToken()).toBe('abc123');
  });

  it('shows the field after Jetstream refuses a request for its token', async () => {
    const done = service.checkScopes({ local_admin_password: 'x' });
    http.expectOne('/pp/v1/setup/check').flush(
      { error: 'A valid setup token is required - find it in the console\'s server log or in SETUP_TOKEN' },
      { status: 401, statusText: 'Unauthorized', headers: new HttpHeaders() },
    );
    await done;
    await fixture.whenStable();

    expect(field()).not.toBeNull();
    expect(service.state().message).toContain('A valid setup token is required');
  });
});
