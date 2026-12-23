import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DashboardDataService } from '@stratosui/core';
import { RecentLogsComponent } from './recent-logs.component';

const line = (n: number) => ({
  message: btoa(`line ${n}`), message_type: 1, app_id: 'app', source_type: 'APP/PROC/WEB', source_instance: '0', timestamp: n * 1e6,
});

describe('RecentLogsComponent', () => {
  let http: HttpTestingController;

  async function create(appGuid?: string) {
    TestBed.configureTestingModule({
      imports: [RecentLogsComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    vi.spyOn(TestBed.inject(DashboardDataService), 'logViewerMaxLines').mockReturnValue(500);
    http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(RecentLogsComponent);
    fixture.componentRef.setInput('cfGuid', 'cf');
    if (appGuid) {
      fixture.componentRef.setInput('appGuid', appGuid);
    }
    await fixture.whenStable();
    return fixture;
  }

  const button = (el: HTMLElement) => el.querySelector('button') as HTMLButtonElement;
  const statusText = (el: HTMLElement) => el.querySelector('[role="status"]')!.textContent!.trim();

  afterEach(() => http.verify());

  it('waits for the app before it can read', async () => {
    const fixture = await create();
    expect(button(fixture.nativeElement).disabled).toBe(true);
  });

  it('asks for as many lines as the log viewer keeps and shows them in a labelled viewer', async () => {
    const fixture = await create('app');
    button(fixture.nativeElement).click();
    const req = http.expectOne(r => r.url === '/pp/v1/cf/apps/app/recent_logs');
    expect(req.request.params.get('lines')).toBe('500');
    req.flush(Array.from({ length: 500 }, (_, i) => line(i + 1)));
    await fixture.whenStable();
    expect(statusText(fixture.nativeElement)).toBe('The newest 500 lines.');
    const region = fixture.nativeElement.querySelector('[role="region"]') as HTMLElement;
    expect(region.getAttribute('aria-label')).toBe('Recent logs');
    await vi.waitFor(() => expect(region.textContent).toContain('line 500'));
    expect(region.textContent).toContain('line 1\n');
  });

  it('says when log-cache held fewer lines than asked', async () => {
    const fixture = await create('app');
    button(fixture.nativeElement).click();
    http.expectOne(r => r.url === '/pp/v1/cf/apps/app/recent_logs').flush([line(1), line(2)]);
    await fixture.whenStable();
    expect(statusText(fixture.nativeElement)).toBe('2 lines: all that log-cache holds for this app.');
  });

  it('reports a failed read', async () => {
    const fixture = await create('app');
    button(fixture.nativeElement).click();
    http.expectOne(r => r.url === '/pp/v1/cf/apps/app/recent_logs')
      .flush({ message: 'failed to retrieve logs from Log Cache: unexpected status code 404' }, { status: 502, statusText: 'Bad Gateway' });
    await fixture.whenStable();
    expect(statusText(fixture.nativeElement)).toBe('Could not read recent logs: failed to retrieve logs from Log Cache: unexpected status code 404');
    expect(fixture.nativeElement.querySelector('app-log-viewer')).toBeNull();
  });

  it('closes the panel', async () => {
    const fixture = await create('app');
    button(fixture.nativeElement).click();
    http.expectOne(r => r.url === '/pp/v1/cf/apps/app/recent_logs').flush([line(1)]);
    await fixture.whenStable();
    (fixture.nativeElement.querySelectorAll('button')[1] as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('app-log-viewer')).toBeNull();
    expect(statusText(fixture.nativeElement)).toBe('');
  });

  describe('keyboard focus', () => {
    const request = () => http.expectOne(r => r.url === '/pp/v1/cf/apps/app/recent_logs');

    async function opened() {
      const fixture = await create('app');
      document.body.appendChild(fixture.nativeElement);
      button(fixture.nativeElement).focus();
      button(fixture.nativeElement).click();
      await fixture.whenStable();
      return fixture;
    }

    // A disabled button drops focus to the page body.
    it('stays on the button while the logs load, and one read runs at a time', async () => {
      const fixture = await opened();
      const load = button(fixture.nativeElement);
      expect(load.disabled).toBe(false);
      expect(load.getAttribute('aria-disabled')).toBe('true');
      expect(document.activeElement).toBe(load);

      load.click();
      request().flush([line(1)]);
      await fixture.whenStable();
      expect(load.hasAttribute('aria-disabled')).toBe(false);
      expect(document.activeElement).toBe(load);
    });

    it('goes back to the button that opened the panel when it closes', async () => {
      const fixture = await opened();
      request().flush([line(1)]);
      await fixture.whenStable();
      const close = fixture.nativeElement.querySelectorAll('button')[1] as HTMLButtonElement;
      close.focus();
      close.click();
      await fixture.whenStable();
      expect(document.activeElement).toBe(button(fixture.nativeElement));
    });
  });
});
