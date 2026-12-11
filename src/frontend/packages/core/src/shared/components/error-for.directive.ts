import { Directive, ElementRef, OnDestroy, OnInit, inject, input } from '@angular/core';

const ID_PREFIX = 'app-error-for-';
let nextId = 0;

/**
 * Ties an error message to the field it is about, for a form that does not use
 * `<app-form-field>`. While the message is on the screen the field is invalid
 * and described by it, so a screen reader says both. Put it on the message,
 * inside its `@if`, with the id of the field (or ids, separated by spaces).
 */
@Directive({
  selector: '[appErrorFor]',
  host: { '[id]': 'id' },
  standalone: true,
})
export class ErrorForDirective implements OnInit, OnDestroy {
  readonly appErrorFor = input.required<string>();

  protected readonly id = `${ID_PREFIX}${nextId++}`;
  private readonly message = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private fields: HTMLElement[] = [];

  ngOnInit() {
    this.fields = this.appErrorFor().split(/\s+/).map(id => this.find(id)).filter(field => !!field);
    for (const field of this.fields) {
      this.describe(field, [...this.descriptions(field), this.id]);
      // Not when the form opens: no one has made an error yet.
      if (field === document.activeElement || field.classList.contains('ng-dirty')) {
        this.message.setAttribute('role', 'alert');
      }
    }
  }

  ngOnDestroy() {
    for (const field of this.fields) {
      this.describe(field, this.descriptions(field).filter(id => id !== this.id));
    }
  }

  /** The nearest one: a form in a dialog can have the same ids as the page under it. */
  private find(id: string): HTMLElement | null {
    let found: HTMLElement | null = null;
    for (let parent = this.message.parentElement; parent && !found; parent = parent.parentElement) {
      found = parent.querySelector<HTMLElement>(`[id="${id}"]`);
    }
    return found;
  }

  private descriptions(field: HTMLElement): string[] {
    return (field.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
  }

  private describe(field: HTMLElement, ids: string[]) {
    this.set(field, 'aria-describedby', ids.join(' '));
    this.set(field, 'aria-invalid', ids.some(id => id.startsWith(ID_PREFIX)) ? 'true' : '');
  }

  private set(field: HTMLElement, name: string, value: string) {
    if (value) {
      field.setAttribute(name, value);
    } else {
      field.removeAttribute(name);
    }
  }
}
