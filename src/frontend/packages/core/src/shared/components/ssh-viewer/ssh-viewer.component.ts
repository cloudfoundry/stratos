import { CommonModule } from '@angular/common';
import { Component, DestroyRef, ElementRef, OnDestroy, OnInit, computed, inject, signal, ChangeDetectionStrategy, input, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Observable, Subject, Subscription } from 'rxjs';
import { Terminal } from 'xterm';
import { FitAddon } from 'xterm-addon-fit';

import { EventWatcherService } from '../../../core/event-watcher/event-watcher.service';
import { AppProgressBarComponent } from '../progress-bar/app-progress-bar.component';

// Import Xterm and Xterm Fit Addon
@Component({
  selector: 'app-ssh-viewer',
  templateUrl: './ssh-viewer.component.html',
  styleUrls: ['./ssh-viewer.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
  imports: [
    CommonModule,
    AppProgressBarComponent
  ]
})
export class SshViewerComponent implements OnInit, OnDestroy {
  private resizer = inject(EventWatcherService);

  // The parent's error, e.g. a failed web socket. The parent clears it at the
  // start of each attempt.
  readonly errorMessage = input<string>();

  // An error the backend sends as a '!' window title. It stays after the
  // stream closes, so the user sees why; reconnect() clears it.
  private readonly streamError = signal<string | undefined>(undefined);

  public readonly error = computed(() => this.streamError() ?? this.errorMessage());

  // Both hosts (app SSH, kube console) bind the stream pair; the
  // terminal cannot connect without them.
  readonly sshStream = input.required<Observable<any>>();

  readonly sshInput = input.required<Subject<string>>();

  public readonly connectionStatus = input<Observable<number>>();

  public readonly isConnected = signal(false);
  public readonly attemptingConnection = signal(false);

  // A progress window title from the backend, e.g. while a pod starts.
  public readonly message = signal('');

  // Tab goes to the shell. Ctrl+Shift+M, the code editors' key too, makes
  // Tab move focus instead; once the session has ended Tab always leaves
  // (WCAG 2.1.2). Ctrl+M cannot be used: it is Enter in a terminal.
  public readonly tabMovesFocus = signal(false);
  public readonly tabHint = computed(() => !this.isConnected() ? '' : this.tabMovesFocus()
    ? 'Tab moves focus. Press Ctrl+Shift+M so Tab goes to the shell.'
    : 'Tab goes to the shell. Press Ctrl+Shift+M so Tab moves focus.');
  public readonly statusText = computed(() => this.error()
    ?? (!this.isConnected() && !this.attemptingConnection() ? 'Disconnected' : ''));

  readonly container = viewChild.required<ElementRef>('terminal');
  private xterm!: Terminal;

  private xtermFitAddon = new FitAddon();
  // xterm has already sent the text of a key that is down.
  private keyIsDown = false;

  private msgSubscription!: Subscription;
  private connectSubscription!: Subscription;
  private resizeSubscription!: Subscription;
  private resizeTimers: ReturnType<typeof setTimeout>[] = [];
  private destroyRef = inject(DestroyRef);

  ngOnInit() {
    const connectionStatus = this.connectionStatus();
    if (!connectionStatus) {
      return;
    }

    this.resizeSubscription = this.resizer.resizeEvent$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(_r => {
        if (this.xtermFitAddon) {
          this.resize();
        }
      });

    this.connectSubscription = connectionStatus
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((count: number) => {
        this.isConnected.set(count !== 0);
        if (this.isConnected()) {
          this.xterm.focus();
          this.attemptingConnection.set(false);
          this.resize();
        }
      });

    // Without this option xterm hides its output from screen readers, and
    // nothing tells a page that one is running, so it is always on.
    this.xterm = new Terminal({ screenReaderMode: true });
    this.xterm.loadAddon(this.xtermFitAddon);
    this.xterm.open(this.container().nativeElement);
    this.xterm.textarea?.setAttribute('aria-describedby', 'ssh-tab-hint');
    // false: xterm leaves the key to the browser, so Tab moves focus.
    this.xterm.attachCustomKeyEventHandler(e => this.handleKey(e));
    this.resize();

    this.xterm.textarea?.addEventListener('input', e => this.handleInput(e as InputEvent));
    this.xterm.textarea?.addEventListener('blur', () => this.keyIsDown = false);

    // Not onKey: pasted and composed text comes only as data.
    this.xterm.onData(data => this.send({ key: data }));

    this.reconnect();
  }

  private send(message: { key: string } | { cols: number, rows: number }) {
    if (this.msgSubscription && !this.msgSubscription.closed) {
      this.sshInput().next(JSON.stringify(message));
    }
  }

  // Text that arrives without a key, for example from dictation or an emoji
  // picker. In screen reader mode xterm leaves it out.
  handleInput(e: InputEvent) {
    if (e.inputType === 'insertText' && e.data && !this.keyIsDown) {
      this.send({ key: e.data });
    }
  }

  handleKey(e: KeyboardEvent): boolean {
    this.keyIsDown = e.type !== 'keyup';
    if (e.ctrlKey && e.shiftKey && e.code === 'KeyM') {
      // Chrome opens its profile menu on Ctrl+Shift+M otherwise.
      e.preventDefault();
      if (e.type === 'keydown') {
        this.tabMovesFocus.update(v => !v);
      }
      return false;
    }
    if (e.key === 'Tab' && (this.tabMovesFocus() || !this.isConnected())) {
      return false;
    }
    // In screen reader mode xterm sends a key to the shell and lets the browser
    // use it too: Shift+Tab would leave the terminal, F5 would reload the page.
    if (e.type === 'keydown' && /^(Tab|F\d+|Page(Up|Down))$/.test(e.key)) {
      e.preventDefault();
    }
    return true;
  }

  public resize() {
    const timerId = setTimeout(() => {
      this.xtermFitAddon.fit();
      // Also when the size is the same: a new connection does not know it yet.
      this.send({ cols: this.xterm.cols, rows: this.xterm.rows });
    }, 150);
    this.resizeTimers.push(timerId);
  }

  ngOnDestroy() {
    // Clear all pending timers
    this.resizeTimers.forEach(timerId => clearTimeout(timerId));
    this.resizeTimers = [];

    // Unsubscribe from all subscriptions
    this.disconnect();

    if (this.connectSubscription && !this.connectSubscription.closed) {
      this.connectSubscription.unsubscribe();
    }

    if (this.resizeSubscription && !this.resizeSubscription.closed) {
      this.resizeSubscription.unsubscribe();
    }

    // Dispose of xterm terminal
    if (this.xterm) {
      this.xterm.dispose();
    }
  }

  disconnect() {
    this.attemptingConnection.set(false);
    this.isConnected.set(false);
    if (this.msgSubscription && !this.msgSubscription.closed) {
      this.msgSubscription.unsubscribe();
    }
  }

  reconnect() {
    this.disconnect();
    this.attemptingConnection.set(true);
    this.streamError.set(undefined);
    this.message.set('');
    this.xterm.reset();
    this.msgSubscription = this.sshStream()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (data: string) => {
          // Check for a window title message
          if (!this.isWindowTitle(data)) {
            for (const c of data.split(' ')) {
              this.xterm.write(String.fromCharCode(parseInt(c, 16)));
            }
          }
        },
        error: () => {
          this.disconnect();
        },
        complete: () => {
          this.disconnect();
        }
      });
  }
  private isWindowTitle(data: string): boolean {
    const chars = data.split(' ');
    if (chars.length > 4 &&
      parseInt(chars[0], 16) === 27 &&
      parseInt(chars[1], 16) === 93 &&
      parseInt(chars[2], 16) === 50 &&
      parseInt(chars[3], 16) === 59) {
      let title = '';
      for (let i = 4; i < chars.length - 1; i++) {
        title += String.fromCharCode(parseInt(chars[i], 16));
      }
      if (title.length > 0 && title.charAt(0) === '!') {
        this.streamError.set(title.substring(1));
        console.error(this.streamError());
        return true;
      }
      this.message.set(title);
    }
    return false;
  }
}
