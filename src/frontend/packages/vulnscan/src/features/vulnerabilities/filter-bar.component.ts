import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, input, model, output } from '@angular/core';
import { Filters, Foundation, FoundationId, SEVERITIES, Severity, Tagged, allSeverities, uniqueFoundations } from '@stratosui/vulnscan-core';

import { UNKNOWN_CF } from './coverage';
import { VULNSCAN_ENDPOINTS } from './endpoints';
import { NO_FILTERS, PlaceKind, dropFoundation, pickPlace } from './filters';
import { PickerComponent, PickerGroup } from './picker.component';
import { Place, VULNSCAN_PLACES } from './places';

interface Chip {
  /** The same for the same filter, whatever else changes: its button stays the one in focus. */
  key: string;
  label: string;
  /** The filters with this one back at its default. */
  without: Filters;
  /** The CF an org, space or app is in: the chip of that CF takes this one along. */
  cf?: FoundationId;
}

const UNKNOWN_PLACE: Record<PlaceKind, string> = { orgs: 'Unknown org', spaces: 'Unknown space', apps: 'Unknown app' };

type DropletKind = Exclude<Filters['droplets'], 'all'>;

/**
 * Picks for CF, org, space, app, severity and droplets, and a chip for
 * each place picked and each group that differs from its default; removing
 * a chip clears the place or puts the group back at its default, and that
 * of a CF clears the places picked in it too. The CFs offered are the
 * endpoints the core keeps for each CF (uniqueFoundations), so a pick
 * never names an endpoint the core would drop.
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
  readonly filtersChange = output<Filters>();
  /** Neither kind of droplet is checked, whatever `filters` says: no filter value asks for nothing. */
  readonly noDroplets = model(false);

  readonly severities = SEVERITIES;
  readonly everySeverity = computed(() => allSeverities(this.filters()));
  readonly someSeverities = computed(() => !this.everySeverity() && this.filters().severities.length > 0);
  readonly running = computed(() => !this.noDroplets() && this.filters().droplets !== 'deployable');
  readonly deployable = computed(() => !this.noDroplets() && this.filters().droplets !== 'running');

  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly places = inject(VULNSCAN_PLACES);
  private readonly endpoints = inject(VULNSCAN_ENDPOINTS);
  private readonly unique = computed(() => uniqueFoundations(this.foundations()));

  /** The CFs the org picker lists: the chosen ones, or all of them. */
  private readonly inScope = computed(() => {
    const chosen = this.filters().foundations;
    return chosen.length > 0 ? this.unique().filter(u => chosen.includes(u.id)) : this.unique();
  });

  readonly cfGroups = computed<PickerGroup[]>(() => [{
    label: '',
    options: this.unique().filter(u => !this.filters().foundations.includes(u.id)).map(u => ({ value: u.id, name: u.name })),
  }]);

  readonly orgGroups = computed<PickerGroup[]>(() => this.inScope().map(cf => ({
    label: cf.name,
    options: this.options('orgs', cf.id, this.places.orgs(cf.id)),
  })));

  // The space picker lists the spaces of the picked orgs, and of the orgs
  // of picked spaces (a space pick takes its org's place); the app picker
  // likewise.
  readonly spaceGroups = computed<PickerGroup[]>(() => {
    const f = this.filters();
    const orgs = distinct([
      ...f.orgs,
      ...f.spaces.flatMap(t => this.parent(this.places.spaces(t.foundation), t, s => s.org)),
    ]);
    return orgs.map(org => ({
      label: `${this.cfName(org.foundation)} / ${this.orgName(org)}`,
      options: this.options('spaces', org.foundation, this.places.spaces(org.foundation).filter(s => s.org === org.value)),
    }));
  });

  readonly appGroups = computed<PickerGroup[]>(() => {
    const f = this.filters();
    const spaces = distinct([
      ...f.spaces,
      ...f.apps.flatMap(t => this.parent(this.places.apps(t.foundation), t, a => a.space)),
    ]);
    return spaces.map(space => ({
      label: `${this.cfName(space.foundation)} / ${this.spaceName(space)}`,
      options: this.options('apps', space.foundation, this.places.apps(space.foundation).filter(a => a.space === space.value)),
    }));
  });

  readonly chips = computed<Chip[]>(() => {
    const f = this.filters();
    const without = <K extends keyof Filters>(key: K, value: Filters[K]): Filters => ({ ...f, [key]: value }) as Filters;
    return [
      ...f.foundations.map(id => ({ key: `cf:${id}`, label: `Cloud Foundry: ${this.cfName(id)}`, without: dropFoundation(f, id) })),
      ...f.orgs.map(t => ({ key: `org:${t.foundation}:${t.value}`, label: `Org: ${this.orgName(t)}`, without: without('orgs', f.orgs.filter(x => x !== t)), cf: t.foundation })),
      ...f.spaces.map(t => ({ key: `space:${t.foundation}:${t.value}`, label: `Space: ${this.spaceName(t)}`, without: without('spaces', f.spaces.filter(x => x !== t)), cf: t.foundation })),
      ...f.apps.map(t => ({ key: `app:${t.foundation}:${t.value}`, label: `App: ${this.appName(t)}`, without: without('apps', f.apps.filter(x => x !== t)), cf: t.foundation })),
      ...(this.someSeverities() ? [{ key: 'severity', label: `Severity: ${f.severities.join(', ')}`, without: without('severities', NO_FILTERS.severities) }] : []),
      ...(this.deployable() ? [{ key: 'droplets', label: `Droplets: ${f.droplets}`, without: without('droplets', NO_FILTERS.droplets) }] : []),
    ];
  });

  pickCf(id: FoundationId): void {
    const f = this.filters();
    this.filtersChange.emit({ ...f, foundations: [...f.foundations, id] });
  }

  /** Adds a place an option names, as <endpoint id>:<guid>. */
  pick(kind: PlaceKind, value: string): void {
    const i = value.indexOf(':');
    const place = { foundation: value.slice(0, i), value: value.slice(i + 1) };
    let within: { kind: PlaceKind; value: string } | undefined;
    if (kind === 'spaces') {
      const org = this.places.spaces(place.foundation).find(s => s.guid === place.value)?.org;
      within = org ? { kind: 'orgs', value: org } : undefined;
    } else if (kind === 'apps') {
      const space = this.places.apps(place.foundation).find(a => a.guid === place.value)?.space;
      within = space ? { kind: 'spaces', value: space } : undefined;
    }
    this.filtersChange.emit(pickPlace(this.filters(), kind, place, within));
  }

  /** The "All" box: none or some checked gives all, all gives none. */
  toggleEverySeverity(): void {
    this.filtersChange.emit({ ...this.filters(), severities: this.everySeverity() ? [] : [...SEVERITIES] });
  }

  toggleSeverity(s: Severity): void {
    const f = this.filters();
    const severities = f.severities.includes(s) ? f.severities.filter(x => x !== s) : SEVERITIES.filter(x => x === s || f.severities.includes(x));
    this.filtersChange.emit({ ...f, severities });
  }

  toggleDroplets(kind: DropletKind): void {
    const other: DropletKind = kind === 'running' ? 'deployable' : 'running';
    if (this[kind]()) {
      this.setDroplets(this[other]() ? other : undefined);
    } else {
      this.setDroplets(this[other]() ? 'all' : kind);
    }
  }

  /**
   * The button goes with its chip, so focus first moves to the next
   * chip's that stays, else to the one before, else to the first filter
   * (WCAG 2.4.3).
   */
  remove(chip: Chip, item: HTMLElement): void {
    const chips = this.chips();
    // The chips are made anew when names come, so this one may not be among them.
    const at = chips.findIndex(c => c.key === chip.key);
    const beside = [...chips.slice(at + 1), ...chips.slice(0, at).reverse()].find(c => chip.key !== `cf:${c.cf}`);
    if (beside) {
      item.parentElement?.children[chips.indexOf(beside)].querySelector('button')?.focus();
    } else {
      this.focusFirst();
    }
    this.filtersChange.emit(chip.without);
  }

  clear(): void {
    this.focusFirst();
    this.noDroplets.set(false);
    this.filtersChange.emit(NO_FILTERS);
  }

  private focusFirst(): void {
    this.element.nativeElement.querySelector('select')?.focus();
  }

  private setDroplets(droplets: Filters['droplets'] | undefined): void {
    this.noDroplets.set(!droplets);
    if (droplets) {
      this.filtersChange.emit({ ...this.filters(), droplets });
    }
  }

  /** The parent (org or space) of a picked place, tagged with its CF; none while the lists load. */
  private parent<P extends Place>(list: P[], t: Tagged<string>, of: (p: P) => string): Tagged<string>[] {
    const found = list.find(p => p.guid === t.value);
    return found ? [{ foundation: t.foundation, value: of(found) }] : [];
  }

  /** The options for a CF's places, without the ones already picked. */
  private options(kind: PlaceKind, cf: FoundationId, places: Place[]): PickerGroup['options'] {
    return places
      .filter(p => !this.filters()[kind].some(t => t.foundation === cf && t.value === p.guid))
      .map(p => ({ value: `${cf}:${p.guid}`, name: p.name }));
  }

  // A CF with no scanner here (from a link) is named from Stratos's
  // endpoints, never by its raw id.
  private cfName(id: FoundationId): string {
    return this.foundations().find(f => f.id === id)?.name ?? this.endpoints.find(id)?.name ?? UNKNOWN_CF;
  }

  private orgName(t: Tagged<string>): string {
    return this.placeName('orgs', this.places.orgs(t.foundation), t);
  }

  private spaceName(t: Tagged<string>): string {
    return this.placeName('spaces', this.places.spaces(t.foundation), t);
  }

  private appName(t: Tagged<string>): string {
    return this.placeName('apps', this.places.apps(t.foundation), t);
  }

  // The value comes from the link, so it is never shown as a name.
  private placeName(kind: PlaceKind, list: Place[], t: Tagged<string>): string {
    return list.find(p => p.guid === t.value)?.name ?? (this.places.loading(kind, t.foundation) ? 'Loading…' : UNKNOWN_PLACE[kind]);
  }
}

function distinct(t: Tagged<string>[]): Tagged<string>[] {
  const seen = new Set<string>();
  return t.filter(x => {
    const key = `${x.foundation}:${x.value}`;
    return seen.has(key) ? false : (seen.add(key), true);
  });
}
