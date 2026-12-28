import { ChangeDetectionStrategy, Component, Signal, computed, inject, input, output, signal } from '@angular/core';
import {
  Choice, DROPLET_GROUPS, DropletGroup, EVERY, Filters, Foundation, FoundationId, NONE, SEVERITIES, Severity, allSeverities, uniqueFoundations,
} from '@stratosui/vulnscan-core';

import { UNKNOWN_CF } from './coverage';
import { VULNSCAN_ENDPOINTS } from './endpoints';
import { FIELDS, Field, NO_FILTERS, PlaceKind, PlaceRef, Within, chosen, isEvery, isNone, prune, sameFilters, toggle } from './filters';
import { PickerComponent, PickerList } from './picker.component';
import { VULNSCAN_PLACES } from './places';

interface Box {
  /** Names the box among those of its field. */
  key: string;
  value: FoundationId | PlaceRef;
  name: string;
  /** The names of the places it lies in, outermost first. */
  path: string[];
  /** Named by a link, and not listed. */
  unknown?: true;
}

interface Boxes {
  boxes: Box[];
  /** Whether more may come. */
  loading: boolean;
}

const UNKNOWN: Record<Field, string> = { foundations: UNKNOWN_CF, orgs: 'Unknown org', spaces: 'Unknown space', apps: 'Unknown app' };

/** Where the browser keeps that the filters are hidden. */
const FOLDED = 'stratos.vulnscan.filters-hidden';

export const GROUP_NAMES: Record<DropletGroup, string> = { running: 'Running', deployable: 'Deployable, not running', failed: 'Failed to start' };

/**
 * The fields for CF, org, space and app, and the boxes for severity and
 * droplets. Each field lists what the ones before it leave. The CFs listed
 * are the endpoints the core keeps for each CF (uniqueFoundations), so a
 * choice never names an endpoint the core would drop. Hidden, the filters
 * are one line that says what they leave.
 */
@Component({
  selector: 'app-vulnscan-filter-bar',
  standalone: true,
  imports: [PickerComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './filter-bar.component.html',
})
export class FilterBarComponent {
  /** Every endpoint with a scanner, a CF's second endpoints included. */
  readonly foundations = input.required<Foundation[]>();
  readonly filters = input.required<Filters>();
  /** The affected droplets of each group, once they are known. */
  readonly counts = input<Record<DropletGroup, number> | undefined>();
  /** The fields to offer; every one when left out. */
  readonly only = input<readonly Field[]>();
  readonly filtersChange = output<Filters>();

  readonly severities = SEVERITIES;
  readonly everySeverity = computed(() => allSeverities(this.filters()));
  readonly groups = DROPLET_GROUPS;
  readonly groupNames = GROUP_NAMES;
  readonly unchanged = computed(() => sameFilters(this.filters(), NO_FILTERS));

  private readonly places = inject(VULNSCAN_PLACES);
  private readonly endpoints = inject(VULNSCAN_ENDPOINTS);

  private readonly boxes: Record<Field, Signal<Boxes>> = {
    foundations: computed(() => this.withNamed('foundations', {
      boxes: uniqueFoundations(this.foundations()).map(f => ({ key: f.id, value: f.id, name: f.name, path: [] })),
      loading: false,
    })),
    orgs: computed(() => this.under('orgs', 'foundations', cf => this.places.orgs(cf).map(o => ({ ...o, in: cf })))),
    spaces: computed(() => this.under('spaces', 'orgs', cf => this.places.spaces(cf).map(s => ({ ...s, in: s.org })))),
    apps: computed(() => this.under('apps', 'spaces', cf => this.places.apps(cf).map(a => ({ ...a, in: a.space })))),
  };

  /** The boxes checked: read only for a field that is neither at all nor at none, or whose list is open. */
  private readonly checked: Record<Field, Signal<Box[]>> = {
    foundations: computed(() => this.checkedOf('foundations')),
    orgs: computed(() => this.checkedOf('orgs')),
    spaces: computed(() => this.checkedOf('spaces')),
    apps: computed(() => this.checkedOf('apps')),
  };

  private readonly lists = Object.fromEntries(FIELDS.map(({ field, many }) => [field, computed((): PickerList => {
    const first = this.missingBefore(field);
    if (first) {
      return { groups: [], note: first };
    }
    const { boxes, loading } = this.boxes[field]();
    const checked = new Set(this.checked[field]());
    const groups = new Map<string, PickerList['groups'][number]>();
    for (const box of boxes) {
      const label = box.path.join(' / ');
      const group = groups.get(label) ?? { label, options: [] };
      group.options.push({ value: box.key, name: box.name, checked: checked.has(box) });
      groups.set(label, group);
    }
    return { groups: [...groups.values()], note: loading ? 'Loading…' : boxes.length === 0 ? `No ${many} to choose from` : '' };
  })])) as Record<Field, Signal<PickerList>>;

  readonly fields = computed(() => FIELDS.filter(({ field }) => this.only()?.includes(field) ?? true).map(({ field, name, label, many }) => {
    const choice = this.choice(field);
    const every = this.isAll(field);
    return {
      field, name, label, many,
      text: this.missingBefore(field) || (every ? `All ${many}` : isNone(choice) ? `Choose ${many}` : this.names(field, many)),
      all: every || (isNone(choice) ? false : undefined),
      list: this.lists[field],
      named: choice.values.map(keyOf),
    };
  }));

  readonly folded = signal(readFolded());
  /** What the filters leave: the droplets, and each other filter that is not at all. */
  readonly inWords = computed(() => {
    const { severities, droplets } = this.filters();
    // A field after one with nothing chosen has nothing to say yet.
    const fields = this.fields().filter(({ field, all }) => all !== true && !this.missingBefore(field));
    return [
      { name: 'Droplets', text: droplets.length === DROPLET_GROUPS.length ? 'all' : droplets.map(g => GROUP_NAMES[g]).join('; ') || 'none' },
      ...fields.map(f => ({ name: f.label, text: isNone(this.choice(f.field)) ? 'none' : f.text })),
      ...(this.everySeverity() ? [] : [{ name: 'Severity', text: severities.join(', ') || 'none' }]),
    ];
  });

  fold(): void {
    this.folded.update(folded => !folded);
    try {
      localStorage.setItem(FOLDED, String(this.folded()));
    } catch {
      // Without storage they are open again on the next visit.
    }
  }

  toggleBox(field: Field, key: string): void {
    const { boxes, loading } = this.boxes[field]();
    const box = boxes.find(b => b.key === key);
    if (box) {
      this.choose(field, toggle(this.choice(field), box.value, loading ? undefined : boxes.map(b => b.value)));
    }
  }

  /** The "All" box: none or some checked gives all, all gives none. */
  toggleEvery(field: Field): void {
    this.choose(field, this.isAll(field) ? NONE : EVERY);
  }

  toggleEverySeverity(): void {
    this.set({ severities: this.everySeverity() ? [] : [...SEVERITIES] });
  }

  toggleSeverity(s: Severity): void {
    this.set({ severities: SEVERITIES.filter(x => this.filters().severities.includes(x) !== (x === s)) });
  }

  toggleEveryGroup(): void {
    this.set({ droplets: this.filters().droplets.length === DROPLET_GROUPS.length ? [] : [...DROPLET_GROUPS] });
  }

  toggleGroup(g: DropletGroup): void {
    this.set({ droplets: DROPLET_GROUPS.filter(x => this.filters().droplets.includes(x) !== (x === g)) });
  }

  clearSeverities(): void {
    this.set({ severities: [] });
  }

  clearGroups(): void {
    this.set({ droplets: [] });
  }

  reset(): void {
    this.set(NO_FILTERS);
  }

  private set(change: Partial<Filters>): void {
    const next = { ...this.filters(), ...change };
    if (!sameFilters(next, this.filters())) {
      this.filtersChange.emit(next);
    }
  }

  private choose(field: Field, choice: Choice<Box['value']>): void {
    this.set(prune({ ...this.filters(), [field]: choice }, this.within));
  }

  private readonly within: Within = (kind, { foundation, value }) => (kind === 'spaces'
    ? this.places.spaces(foundation).find(s => s.guid === value)?.org
    : this.places.apps(foundation).find(a => a.guid === value)?.space);

  private choice(field: Field): Choice<Box['value']> {
    return this.filters()[field];
  }

  // A link can name every box there is.
  private isAll(field: Field): boolean {
    const choice = this.choice(field);
    if (isEvery(choice) || isNone(choice)) {
      return isEvery(choice);
    }
    const { boxes, loading } = this.boxes[field]();
    return !loading && boxes.length > 0 && !boxes.some(b => b.unknown) && this.checked[field]().length === boxes.length;
  }

  /** What to choose first when a field before this one has nothing chosen. */
  private missingBefore(field: Field): string {
    const before = FIELDS.slice(0, FIELDS.findIndex(f => f.field === field)).find(f => isNone(this.choice(f.field)));
    return before ? `Choose ${before.one} first` : '';
  }

  private names(field: Field, many: string): string {
    if (this.boxes[field]().loading) {
      return 'Loading…';
    }
    const checked = this.checked[field]();
    if (checked.length === 0 || checked.length > 2) {
      return checked.length === 0 ? `Choose ${many}` : `${checked.length} ${many}`;
    }
    const alike = checked.length === 2 && checked[0].name === checked[1].name;
    return checked.map(b => (alike ? [...b.path.slice(-1), b.name].join(' / ') : b.name)).join(', ');
  }

  private checkedOf(field: Field): Box[] {
    const { boxes } = this.boxes[field]();
    const values = new Set(chosen(this.choice(field), boxes.map(b => b.value)));
    return boxes.filter(b => values.has(b.value));
  }

  /** The boxes of the places that lie in the checked boxes of the field before. */
  private under(field: PlaceKind, before: Field, places: (cf: FoundationId) => { guid: string; name: string; in: string }[]): Boxes {
    const served = new Set(this.foundations().map(f => f.id));
    const cfs = this.checked.foundations().map(b => b.key).filter(cf => served.has(cf));
    const parents = this.checked[before]();
    const inside = new Map<string, Box[]>(parents.map(p => [p.key, []]));
    const byKey = new Map(parents.map(p => [p.key, p]));
    for (const cf of cfs) {
      for (const place of places(cf)) {
        const key = before === 'foundations' ? cf : keyOf({ foundation: cf, value: place.in });
        const parent = byKey.get(key);
        if (parent) {
          const value = { foundation: cf, value: place.guid };
          inside.get(key)?.push({ key: keyOf(value), value, name: place.name, path: [...parent.path, parent.name] });
        }
      }
    }
    return this.withNamed(field, {
      boxes: [...inside.values()].flat(),
      loading: this.boxes[before]().loading || cfs.some(cf => this.places.loading(field, cf)),
    });
  }

  /**
   * Those a link names that are not listed get a box too, to uncheck them.
   * Their names are not known, and the text of the link is never shown.
   */
  private withNamed(field: Field, { boxes, loading }: Boxes): Boxes {
    const { but, values } = this.choice(field);
    if (but || loading) {
      return { boxes, loading };
    }
    const listed = new Set(boxes.map(b => b.key));
    const others = values.filter(v => !listed.has(keyOf(v))).map(value => ({
      key: keyOf(value),
      value,
      name: (typeof value === 'string' && this.endpoints.find(value)?.name) || UNKNOWN[field],
      path: [],
      unknown: true as const,
    }));
    return { boxes: [...others, ...boxes], loading };
  }
}

function readFolded(): boolean {
  try {
    return localStorage.getItem(FOLDED) === 'true';
  } catch {
    return false;
  }
}

function keyOf(value: Box['value']): string {
  return typeof value === 'string' ? value : `${value.foundation}:${value.value}`;
}
