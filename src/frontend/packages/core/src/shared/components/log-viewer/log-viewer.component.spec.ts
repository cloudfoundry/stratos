import { Component, CUSTOM_ELEMENTS_SCHEMA, provideZonelessChangeDetection, signal, ViewChild } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { RouterTestingModule } from '@angular/router/testing';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { firstValueFrom, from as observableFrom, Observable, Subject } from 'rxjs';
import { filter, take } from 'rxjs/operators';
import { CoreModule } from '../../../core/core.module';
import { MDAppModule } from '../../../core/md.module';
import { DashboardDataService } from '../../../core/dashboard-data.service';
import { LogViewerComponent } from './log-viewer.component';

describe('LogViewerComponent', () => {
  @Component({
    standalone: true,
    selector: `app-host-component`,
    template: `<app-log-viewer [logStream]="stream()"></app-log-viewer>`,
    imports: [LogViewerComponent]
  })
  class TestHostComponent {
    @ViewChild(LogViewerComponent, { static: true })
    public logViewer!: LogViewerComponent;
    readonly stream = signal<Observable<string> | undefined>(undefined);
  }

  let component: TestHostComponent;
  let fixture: ComponentFixture<TestHostComponent>;
  let stream: Subject<string>;
  let contentEl: HTMLDivElement;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
      imports: [
        LogViewerComponent,
        TestHostComponent,
        MDAppModule,
        RouterTestingModule,
        CoreModule,
      ],
      schemas: [CUSTOM_ELEMENTS_SCHEMA]
    });
      TestBed.compileComponents();
  });

  // Binds a stream and waits for the viewer to switch to it.
  const show = async (next: Observable<string>) => {
    component.stream.set(next);
    await fixture.whenStable();
  };

  beforeEach(async () => {
    fixture = TestBed.createComponent(TestHostComponent);
    component = fixture.componentInstance;
    contentEl = component.logViewer.content().nativeElement as HTMLDivElement;
    stream = new Subject();
    await show(stream);
  });

  it('should be created', async () => {
    await show(observableFrom('jhgjgh'));
    expect(component).toBeTruthy();
  });

  // WCAG 2.1.1: a keyboard user can scroll the log, so the scroll box
  // takes focus (it holds no control of its own) and has a name.
  it('lets the keyboard reach the scroll box', () => {
    const scroller = fixture.nativeElement.querySelector('.log-scroller') as HTMLElement;
    expect(scroller.getAttribute('tabindex')).toBe('0');
    expect(scroller.getAttribute('role')).toBe('region');
    expect(scroller.getAttribute('aria-label')).toBe('Log');
  });

  it('should add logline from observable', async () => {
    const logText = 'Log';
    expect(contentEl.children.length).toEqual(0);

    // Emit the log line
    stream.next('Log');

    // Wait for buffering and processing - the component uses buffer() with intervals
    // Need to wait for sampleTime(500) + buffer processing + DOM update
    await vi.waitFor(
      () => {
        expect(contentEl.children.length).toEqual(1);
      },
      { timeout: 2000, interval: 50 }
    );

    expect(contentEl.children[0].children[0].innerHTML).toEqual(logText);
  }, 3000);

  describe('when the log stream changes', () => {
    const shown = async (text: string) => vi.waitFor(() => expect(contentEl.textContent).toContain(text));

    it('clears the lines of the previous stream', async () => {
      stream.next('old');
      await shown('old');

      const next = new Subject<string>();
      await show(next);
      expect(contentEl.children.length).toEqual(0);
      next.next('new');
      await shown('new');

      expect(contentEl.textContent).not.toContain('old');
    });

    it('drops lines of the previous stream it had not shown yet', async () => {
      stream.next('stale');
      const next = new Subject<string>();
      await show(next);
      next.next('new');
      await shown('new');

      expect(contentEl.textContent).not.toContain('stale');
    });

    it('keeps the lines when given the same stream again', async () => {
      stream.next('kept');
      await shown('kept');

      await show(stream);

      expect(contentEl.textContent).toContain('kept');
    });
  });

  it('should only allow max rows', async () => {
    expect(contentEl.children.length).toEqual(0);

    // Verify initial state is not high throughput
    const initialHighThroughput = await firstValueFrom(
      component.logViewer.isHighThroughput$.pipe(take(1))
    );
    expect(initialHighThroughput).toEqual(false);

    // The real setting never goes below 100; a stub keeps the test short.
    const maxLogLines = 5;
    vi.spyOn(TestBed.inject(DashboardDataService), 'logViewerMaxLines').mockReturnValue(maxLogLines);

    const maxLines = maxLogLines + 1;

    // Send logs with spacing > 300ms to avoid high throughput mode
    for (let i = 0; i < maxLines; i++) {
      stream.next(`Log ${i}`);
      // Wait longer than highThroughputTimeMS (300ms) between emissions
      await new Promise(resolve => setTimeout(resolve, 350));
    }

    // Wait for all buffering and processing to complete
    await vi.waitFor(
      () => {
        expect(contentEl.children.length).toEqual(maxLogLines);
      },
      { timeout: 3000, interval: 100 }
    );
  }, 10000);

  it('trims to a lowered setting on the next line', async () => {
    const lines = vi.spyOn(TestBed.inject(DashboardDataService), 'logViewerMaxLines').mockReturnValue(6);
    for (let i = 0; i < 6; i++) {
      stream.next(`Log ${i}`);
      await new Promise(resolve => setTimeout(resolve, 350));
    }
    await vi.waitFor(() => expect(contentEl.children.length).toEqual(6), { timeout: 3000, interval: 100 });

    lines.mockReturnValue(2);
    stream.next('Log 6');

    await vi.waitFor(() => expect(contentEl.textContent).toBe('Log 5Log 6'), { timeout: 3000, interval: 100 });
  }, 10000);

  // A dropped batch's element is reused for the next batch. A reused element
  // given a one-line batch kept the line count of the batch it held before,
  // so dropping it later subtracted too much and the window grew past the cap.
  it('keeps the window when a reused element gets a one-line batch', async () => {
    vi.spyOn(TestBed.inject(DashboardDataService), 'logViewerMaxLines').mockReturnValue(3);
    const pause = () => new Promise(resolve => setTimeout(resolve, 350));
    const lines = () => contentEl.querySelectorAll(':scope > div > div').length;

    // One three-line batch (same tick), then single lines.
    stream.next('a1');
    stream.next('a2');
    stream.next('a3');
    await pause();
    for (let i = 0; i < 7; i++) {
      stream.next(`single ${i}`);
      await pause();
    }

    await vi.waitFor(() => expect(contentEl.textContent).toContain('single 6'), { timeout: 3000, interval: 100 });
    expect(lines()).toBeLessThanOrEqual(3);
  }, 10000);

  it('should be in high throughput mode', async () => {
    expect(contentEl.children.length).toEqual(0);

    // Verify initial state is not high throughput
    const initialHighThroughput = await firstValueFrom(
      component.logViewer.isHighThroughput$.pipe(take(1))
    );
    expect(initialHighThroughput).toEqual(false);

    // The component's high throughput detection:
    // - timeInterval() measures time between emissions
    // - sampleTime(500) samples every 500ms
    // - If sampled interval < 300ms, high throughput = true
    //
    // Strategy: Emit logs continuously at 100ms intervals (< 300ms threshold)
    // After 600ms, sampleTime should have sampled and detected high throughput

    const rapidInterval = 100; // 100ms < 300ms threshold

    // Create a promise that listens for high throughput mode
    const highThroughputPromise = firstValueFrom(
      component.logViewer.isHighThroughput$.pipe(
        filter(high => high === true),
        take(1)
      )
    );

    // Start emitting logs rapidly
    let count = 0;
    const emitInterval = setInterval(() => {
      stream.next(`Log ${count}`);
      count++;
    }, rapidInterval);

    try {
      // Wait for high throughput to be detected (with timeout)
      const isHigh = await Promise.race([
        highThroughputPromise,
        new Promise<boolean>((_, reject) =>
          setTimeout(() => reject(new Error('High throughput detection timeout')), 3000)
        )
      ]);

      expect(isHigh).toEqual(true);
    } finally {
      // Clean up interval
      clearInterval(emitInterval);
    }
  }, 5000);

});

describe('LogViewerComponent connection status', () => {
  @Component({
    standalone: true,
    selector: 'app-status-host',
    template: `<app-log-viewer [logStream]="stream" [status]="status"></app-log-viewer>`,
    imports: [LogViewerComponent]
  })
  class StatusHostComponent {
    stream = new Subject<string>();
    status = new Subject<number>();
  }

  let fixture: ComponentFixture<StatusHostComponent>;
  const statusText = () =>
    (fixture.nativeElement as HTMLElement).querySelector('[role="status"]')?.textContent?.trim() ?? '';

  beforeEach(async () => {
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    fixture = TestBed.createComponent(StatusHostComponent);
    await fixture.whenStable();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  it('shows what the connection is doing and clears the note once connected', async () => {
    fixture.componentInstance.status.next(0);
    await fixture.whenStable();
    expect(statusText()).toBe('Connecting to log stream...');

    fixture.componentInstance.status.next(1);
    await fixture.whenStable();
    expect(statusText()).toBe('');
  });

  it('shows a failure in the error style', async () => {
    fixture.componentInstance.status.next(-1);
    await fixture.whenStable();
    const text = (fixture.nativeElement as HTMLElement).querySelector('.log-viewer__messageText');
    expect(text?.textContent).toContain('Unable to connect to log stream.');
    expect(text?.classList).toContain('text-danger');
  });
});
