import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Subject } from 'rxjs';

import { CoreModule } from '../../../core/core.module';
import { SshViewerComponent } from './ssh-viewer.component';

const terminalOptions = vi.hoisted(() => [] as unknown[]);
const terminal = vi.hoisted(() => ({ data: (_: string) => { } }));

// happy-dom has no canvas, so xterm cannot open a real terminal.
vi.mock('xterm', () => ({
  Terminal: class {
    cols = 93;
    rows = 24;
    constructor(options?: unknown) { terminalOptions.push(options); }
    loadAddon() { }
    open() { }
    attachCustomKeyEventHandler() { }
    onData(listener: (data: string) => void) { terminal.data = listener; }
    focus() { }
    reset() { }
    write() { }
    dispose() { }
  }
}));
vi.mock('xterm-addon-fit', () => ({
  FitAddon: class {
    fit() { }
  }
}));

// The backend sends a window title as an OSC 2 sequence: ESC ] 2 ; <title> BEL,
// with each character as a hex code separated by spaces and a trailing newline.
function windowTitle(title: string): string {
  const codes = [27, 93, 50, 59, ...Array.from(title).map(c => c.charCodeAt(0)), 7];
  return codes.map(c => c.toString(16)).join(' ') + '\n';
}

describe('SshViewerComponent', () => {
  let component: SshViewerComponent;
  let fixture: ComponentFixture<SshViewerComponent>;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
      imports: [
        SshViewerComponent,
        CoreModule,
      ]
    });
    TestBed.compileComponents();
  });

  afterEach(() => {
    // Properly clean up the component
    if (fixture) {
      fixture.destroy();
    }
  });

  describe('without a connection', () => {
    beforeEach(async () => {
      fixture = TestBed.createComponent(SshViewerComponent);
      component = fixture.componentInstance;
      await fixture.whenStable();
    });

    it('should create', () => {
      expect(component).toBeTruthy();
    });
  });

  describe('with a connection', () => {
    let stream: Subject<string>;
    let status: Subject<number>;
    let input: Subject<string>;
    let sent: string[];

    const text = (): string => fixture.nativeElement.textContent.replace(/\s+/g, ' ').trim();
    const progressBar = (): Element | null => fixture.nativeElement.querySelector('app-progress-bar');

    beforeEach(async () => {
      stream = new Subject<string>();
      status = new Subject<number>();
      fixture = TestBed.createComponent(SshViewerComponent);
      component = fixture.componentInstance;
      fixture.componentRef.setInput('sshStream', stream);
      sent = [];
      input = new Subject<string>();
      input.subscribe(message => sent.push(JSON.parse(message).key));
      fixture.componentRef.setInput('sshInput', input);
      fixture.componentRef.setInput('connectionStatus', status);
      await fixture.whenStable();
    });

    it('shows the progress bar while connecting', () => {
      expect(progressBar()).not.toBeNull();
    });

    it('shows a window title message that arrives on the stream', async () => {
      stream.next(windowTitle('Launching Kubernetes Terminal'));
      await fixture.whenStable();
      expect(text()).toContain('Launching Kubernetes Terminal');
    });

    it('shows an error window title that arrives on the stream', async () => {
      stream.next(windowTitle('!Pod failed to start'));
      await fixture.whenStable();
      expect(text()).toContain('Pod failed to start');
    });

    it('keeps the error after the stream closes', async () => {
      stream.next(windowTitle('!Pod failed to start'));
      stream.complete();
      await fixture.whenStable();
      expect(text()).toContain('Pod failed to start');
      expect(text()).not.toContain('Disconnected');
      expect(progressBar()).toBeNull();
    });

    it('shows Disconnected when the stream closes without an error', async () => {
      status.next(1);
      await fixture.whenStable();
      status.next(0);
      stream.complete();
      await fixture.whenStable();
      expect(text()).toContain('Disconnected');
    });

    it('clears the error when it reconnects', async () => {
      stream.next(windowTitle('!Pod failed to start'));
      stream.complete();
      await fixture.whenStable();

      stream = new Subject<string>();
      fixture.componentRef.setInput('sshStream', stream);
      component.reconnect();
      await fixture.whenStable();
      expect(text()).not.toContain('Pod failed to start');
      expect(progressBar()).not.toBeNull();
    });

    it('shows an error passed in by the parent', async () => {
      fixture.componentRef.setInput('errorMessage', 'Error connecting to web socket');
      await fixture.whenStable();
      expect(text()).toContain('Error connecting to web socket');
    });

    // true: xterm takes the key for the shell; false: the browser moves focus.
    it('gives Tab to the shell until Ctrl+Shift+M, and always lets it leave after the session', async () => {
      const key = (type: string, init: KeyboardEventInit) => new KeyboardEvent(type, init);
      const hint = (): string => fixture.nativeElement.querySelector('#ssh-tab-hint').textContent;
      status.next(1);
      await fixture.whenStable();
      expect(component.handleKey(key('keydown', { key: 'Tab' }))).toBe(true);
      expect(hint()).toContain('Tab goes to the shell. Press Ctrl+Shift+M so Tab moves focus.');

      const toggle = key('keydown', { key: 'M', code: 'KeyM', ctrlKey: true, shiftKey: true, cancelable: true });
      expect(component.handleKey(toggle)).toBe(false);
      expect(toggle.defaultPrevented).toBe(true);
      await fixture.whenStable();
      expect(component.handleKey(key('keydown', { key: 'Tab', shiftKey: true }))).toBe(false);
      expect(hint()).toContain('Tab moves focus. Press Ctrl+Shift+M so Tab goes to the shell.');

      component.handleKey(key('keydown', { key: 'M', code: 'KeyM', ctrlKey: true, shiftKey: true }));
      expect(component.handleKey(key('keydown', { key: 'Tab' }))).toBe(true);

      status.next(0);
      stream.complete();
      await fixture.whenStable();
      expect(component.handleKey(key('keydown', { key: 'Tab' }))).toBe(false);
      expect(fixture.nativeElement.querySelector('[role="status"]').textContent).toContain('Disconnected');
    });

    it('gives the terminal output to screen readers', () => {
      expect(terminalOptions.at(-1)).toMatchObject({ screenReaderMode: true });
    });

    // true: the shell gets the key; prevented: the browser does not use it too.
    it('keeps the browser from using a key that goes to the shell', async () => {
      const press = (init: KeyboardEventInit) => {
        const event = new KeyboardEvent('keydown', { ...init, cancelable: true });
        return { toShell: component.handleKey(event), prevented: event.defaultPrevented };
      };
      status.next(1);
      await fixture.whenStable();
      for (const init of [{ key: 'Tab' }, { key: 'Tab', shiftKey: true }, { key: 'F1' }, { key: 'F5' }, { key: 'F12' },
        { key: 'PageUp' }, { key: 'PageDown' }]) {
        expect(press(init), JSON.stringify(init)).toEqual({ toShell: true, prevented: true });
      }
      // Typed text and the arrow keys change the text box a screen reader reads from.
      for (const key of ['a', 'F', 'ArrowLeft', 'Backspace']) {
        expect(press({ key }), key).toEqual({ toShell: true, prevented: false });
      }

      component.tabMovesFocus.set(true);
      expect(press({ key: 'Tab' })).toEqual({ toShell: false, prevented: false });
    });

    it('sends typed and pasted text to the shell', () => {
      terminal.data('l');
      terminal.data('ls -l\rpwd\r');
      expect(sent).toEqual(['l', 'ls -l\rpwd\r']);
    });

    // Dictation and the emoji picker put text in the text box without a key.
    it('sends text that arrives without a key, and does not send a key twice', () => {
      const insert = (data: string, inputType = 'insertText') => component.handleInput(new InputEvent('input', { data, inputType }));
      insert('list files');
      expect(sent).toEqual(['list files']);

      component.handleKey(new KeyboardEvent('keydown', { key: 'a' }));
      insert('a');
      expect(sent).toEqual(['list files']);

      component.handleKey(new KeyboardEvent('keyup', { key: 'a' }));
      insert('é', 'insertCompositionText');
      expect(sent).toEqual(['list files']);
      insert('again');
      expect(sent).toEqual(['list files', 'again']);
    });

    // The terminal has its size before the web socket is open, and the page
    // listens to the input only after it reports the connection.
    it('sends the terminal size on each connection, without a window resize', async () => {
      for (const connection of ['first', 'second']) {
        const messages: string[] = [];
        status.next(1);
        const socket = input.subscribe(message => messages.push(message));
        await vi.waitFor(() => expect(messages, connection).toContain(JSON.stringify({ cols: 93, rows: 24 })));
        socket.unsubscribe();
        component.reconnect();
      }
    });

    it('clears the progress bar once connected', async () => {
      status.next(1);
      await fixture.whenStable();
      expect(component.isConnected()).toBe(true);
      expect(progressBar()).toBeNull();
    });
  });
});
