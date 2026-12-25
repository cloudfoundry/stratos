import { ChangeDetectionStrategy, Component, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';

import { CustomButtonToggleComponent, CustomButtonToggleGroupComponent } from './custom-button-toggle.component';

// The group sets each toggle's checked state from code, so every toggle,
// not only the one clicked, has to repaint under OnPush and zoneless
// change detection.
@Component({
  standalone: true,
  imports: [CustomButtonToggleGroupComponent, CustomButtonToggleComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-button-toggle-group [value]="mode()" (change)="changes.push($event.value); mode.set($event.value)" name="theme" aria-label="Theme">
      <app-button-toggle value="light">Light</app-button-toggle>
      <app-button-toggle value="dark">Dark</app-button-toggle>
      <app-button-toggle value="system">System</app-button-toggle>
    </app-button-toggle-group>`,
})
class HostComponent {
  mode = signal('light');
  changes: unknown[] = [];
}

describe('CustomButtonToggleGroupComponent', () => {
  async function setup() {
    TestBed.configureTestingModule({
      imports: [HostComponent],
      providers: [provideZonelessChangeDetection()],
    });
    const fixture = TestBed.createComponent(HostComponent);
    await fixture.whenStable();
    const buttons = () => Array.from(fixture.nativeElement.querySelectorAll('.custom-button-toggle')) as HTMLElement[];
    const selected = () => buttons().filter(b => b.classList.contains('selected')).map(b => b.textContent?.trim());
    return { fixture, buttons, selected };
  }

  it('moves the selection to the toggle clicked', async () => {
    const { fixture, buttons, selected } = await setup();
    expect(selected()).toEqual(['Light']);

    buttons()[1].click();
    await fixture.whenStable();
    expect(selected()).toEqual(['Dark']);
  });

  it('shows a value set from outside', async () => {
    const { fixture, selected } = await setup();
    fixture.componentInstance.mode.set('system');
    await fixture.whenStable();
    expect(selected()).toEqual(['System']);
  });

  // WCAG 4.1.2: the choice was a colour only, so a screen reader could not
  // tell which button was chosen.
  it('is a named group of radios that says which one is chosen', async () => {
    const { fixture, buttons } = await setup();
    const host = fixture.nativeElement as HTMLElement;
    const group = host.querySelector('[role="radiogroup"]');
    expect(group?.getAttribute('aria-label')).toBe('Theme');
    const radios = Array.from(group!.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
    expect(radios.map(r => r.labels?.[0].textContent?.trim())).toEqual(['Light', 'Dark', 'System']);
    expect(radios.map(r => r.checked)).toEqual([true, false, false]);
    // One name makes them one Tab stop, with the arrow keys between them.
    expect(new Set(radios.map(r => r.name)).size).toBe(1);
    expect(radios[0].name).not.toBe('');

    buttons()[1].click();
    await fixture.whenStable();
    expect(radios.map(r => r.checked)).toEqual([false, true, false]);

    fixture.componentInstance.mode.set('system');
    await fixture.whenStable();
    expect(radios.map(r => r.checked)).toEqual([false, false, true]);
  });

  // The radio's own change event also bubbles to the group's host element.
  it('reports each choice once', async () => {
    const { fixture, buttons } = await setup();
    buttons()[2].click();
    await fixture.whenStable();
    expect(fixture.componentInstance.changes).toEqual(['system']);
  });
});
