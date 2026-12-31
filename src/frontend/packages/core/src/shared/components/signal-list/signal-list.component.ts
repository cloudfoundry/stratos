import { Component, HostListener, Signal, computed, WritableSignal, ChangeDetectionStrategy, ElementRef, TemplateRef, afterRenderEffect, effect, signal, DestroyRef, inject, AfterViewInit, Injector, input, contentChild, contentChildren, viewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';
import { EndpointsDataService } from '@stratosui/store';

import { UsageGaugeComponent } from '../usage-gauge/usage-gauge.component';
import { AppBusyComponent } from '../busy-indicator/busy-indicator.component';
import { AppAreaLoaderComponent } from '../area-loader/area-loader.component';
import { CopyToClipboardComponent } from '../copy-to-clipboard/copy-to-clipboard.component';
import { SignalListCellTemplateDirective } from './signal-list-cell-template.directive';
import { rangeIsComplete, resolveRelativeDay, SignalListRangeBoundMode, SignalListRangeValue, SignalListRangeValueType } from './range-filter';
import { AbbrTextComponent } from '../abbr-text/abbr-text.component';
import { focusGroup } from '../../utils/keyboard-regions';
import { GroupChoiceComponent } from '../group-choice/group-choice.component';
import { RESIZE_CURSOR, followPointer, startDrag } from './pointer-drag';
import {
  ArrangedColumn, PinnedColumns, SignalListColumnAlign, SignalListColumnLayout, SignalListColumnState, SignalListContentAlign, SignalListHeaderAlign, SignalListVerticalAlign,
  arrangeColumns, columnAlign, columnKey, dropIn, isControlColumn, pinColumns, startLayout,
} from './signal-list-columns';
import { groupSeparator, numberSpaces, onesDigitEnd } from './signal-list-numbers';
import { SignalListColumnsPanelComponent } from './signal-list-columns-panel.component';
import type { SignalListPanelColumn } from './signal-list-columns-panel.component';
import { SignalListSortChoice, SignalListSortKind, SignalListSortMode, SignalListSortUi, flipLevel, sortKindOf } from './signal-list-sort';
import { SignalListSortOptionsComponent } from './signal-list-sort-options.component';
import type { SignalListSortColumn } from './signal-list-sort-options.component';

export type SignalListPillColor = 'success' | 'warning' | 'danger' | 'neutral';

/** The look of a `kind: 'pill'` cell, for a page that shows the same value outside a list. */
export function pillClasses(color: SignalListPillColor): string {
  switch (color) {
    case 'success': return 'inline-block px-2 py-0.5 rounded text-xs font-medium bg-success-50 text-success-900 dark:bg-success-900/40 dark:text-success-100';
    case 'warning': return 'inline-block px-2 py-0.5 rounded text-xs font-medium bg-warning-50 text-warning dark:bg-warning-900/40';
    case 'danger':  return 'inline-block px-2 py-0.5 rounded text-xs font-medium bg-danger-50 text-danger-900 dark:bg-danger-900/40 dark:text-danger-100';
    default:        return 'inline-block px-2 py-0.5 rounded text-xs font-medium bg-content-secondary text-content-text';
  }
}

// One line of a `kind: 'compound'` cell. `link` is optional — segments
// without a link render as plain text, so callers can safely emit
// placeholder strings ('—') while lookups resolve without making them
// click as dead anchors.
export interface SignalListCompoundSegment {
  readonly text: string;
  readonly link?: readonly (string | number)[];
  // What the segment is ('Organization', 'Space'), read before the text by
  // screen readers only. It tells apart two links in one cell that have the
  // same text, such as an org and a space both named "e2e".
  readonly label?: string;
}

// ── Per-row state (RowState) ────────────────────────────────────────────
// Restores the legacy `<app-list>` table's per-row state affordance: row
// coloring + an icon/message sub-row driven by a validation/operation state.
// Used by the kube-config import wizard (validation messages, per-row import
// result) and the per-row feedback layer for bulk/multi-row operations.

// A row-state message: either a plain string (single line) or rich,
// structured segments. Mirrors `SignalListCompoundSegment` but adds emphasis
// (bold), per-segment color (tone), and line breaks. Rendered declaratively
// — never via innerHTML, so server/user-sourced text can't inject markup.
export type SignalListRowMessage = string | readonly SignalListMessageSegment[];

export interface SignalListMessageSegment {
  readonly text: string;
  readonly bold?: boolean;                        // emphasis accent
  readonly tone?: SignalListPillColor;            // per-segment color override
  readonly link?: readonly (string | number)[];  // routerLink target
  readonly break?: boolean;                       // start a new line BEFORE this segment
}

export interface SignalListRowState {
  readonly error?: boolean;
  readonly warning?: boolean;
  readonly info?: boolean;
  readonly blocked?: boolean;     // reserved — destructive in-flight (bulk ops); rendering deferred
  readonly deleting?: boolean;    // reserved — see blocked
  readonly highlighted?: boolean;
  readonly disabled?: boolean;
  readonly busy?: boolean;        // reserved — consumers showing progress via a status column today
  readonly message?: SignalListRowMessage;
}

// Binding for a `kind: 'favorite'` column. The consumer owns persistence
// (typically via UserFavoriteManager); SignalListComponent just reads
// membership in the signal and calls toggle on click. Keys are row keys
// per config.getRowKey so the component doesn't need a bespoke favorite
// id scheme.
export interface SignalListFavoriteBinding<T> {
  readonly keys: Signal<ReadonlySet<string>>;
  readonly toggle: (row: T) => void;
}

// Binding for a `kind: 'gauge'` column. Renders an `<app-usage-gauge>` per
// row showing a 0..1 fraction as a horizontal bar that turns yellow at
// `warningAt` and red at `errorAt`. Restores the legacy Memory/Disk/CPU
// gauges that the V2 instances list rendered via `<app-table-cell-usage>`
// — kept as text-only when slice-2 first migrated to the signal list, now
// reinstated as a first-class kind so other usage-style columns (autoscaler
// metrics, quota cells) can adopt the gauge without bespoke renderers.
// `value` returns 0..1; `valueText` is an optional override for the label
// (e.g. "14 / 128 MB" instead of the default percentage).
export interface SignalListGaugeBinding<T> {
  readonly value: (row: T) => number;
  readonly valueText?: (row: T) => string;
  readonly warningAt?: number;
  readonly errorAt?: number;
}

// Binding for a `kind: 'checkbox'` column. Multi-row selection: the
// consumer owns the writable signal holding the set of selected row
// keys (per config.getRowKey). The list renders one checkbox per row
// that reads/writes the set, and offers an optional `isDisabled`
// predicate so non-selectable rows render as a dimmed disabled
// checkbox. Mirrors `radio` but for multi-select — wired the same way
// in the SignalListColumn descriptor.
export interface SignalListCheckboxBinding<T> {
  readonly selectedKeys: WritableSignal<ReadonlySet<string>>;
  readonly isDisabled?: (row: T) => boolean;
  // Optional per-row toggle callback, fired AFTER selectedKeys updates, with
  // the row and its new selected state. Lets the consumer run per-row side
  // effects (e.g. kube-config re-validates a row on select). CF bulk-select
  // omits it — selection is just set membership.
  readonly onToggle?: (row: T, selected: boolean) => void;
  // Optional tri-state select-all header. When provided, the column header
  // renders a checkbox that is checked when all selectable rows are
  // selected, indeterminate when only some are, and empty when none are —
  // restoring the legacy `TableHeaderSelectComponent` affordance (v4.9.2).
  // Framework-level: serves both k8s (kube-config import) and CF bulk/
  // multi-row operations (manage users, route unmap/delete).
  readonly selectAll?: SignalListSelectAllBinding;
}

// Tri-state select-all header binding (see SignalListCheckboxBinding.selectAll).
// Consumer-driven, mirroring the legacy `dataSource.selectAllFilteredRows()`:
// the component renders the header checkbox state from `selectableCount`
// vs the current selection size, and delegates the actual flip to `onToggle`
// so the consumer can run per-row side effects (e.g. kube-config validity).
export interface SignalListSelectAllBinding {
  // Number of rows eligible for selection across the filtered set (NOT just
  // the current page). Drives: checked = count > 0 && selected >= count;
  // indeterminate = 0 < selected < count.
  readonly selectableCount: () => number;
  // Number currently selected (across the filtered set). Defaults to the
  // checkbox column's `selectedKeys().size` when omitted — supply it when
  // selection lives outside selectedKeys (e.g. a per-row `_selected` flag).
  readonly selectedCount?: () => number;
  // Invoked on header-checkbox click. Consumer selects-all when not already
  // all-selected, else clears — and runs any per-row side effects.
  readonly onToggle: () => void;
  readonly isDisabled?: () => boolean;
}

// Binding for a `kind: 'radio'` column. Single-row selection: the
// consumer owns the writable signal holding the selected row's key
// (per config.getRowKey) or null when nothing is selected. The list
// renders a radio input per row that reads/writes the signal directly,
// and offers an optional `isDisabled` predicate so rows that can't be
// picked (already-attached routes, archived items) render as a dimmed
// disabled radio. Mirrors the `favorite` slot's shape: column carries
// the binding, component handles the click + visual state.
export interface SignalListRadioBinding<T> {
  readonly selectedKey: WritableSignal<string | null>;
  readonly isDisabled?: (row: T) => boolean;
}

// One entry in a `kind: 'actions'` kebab menu. Callers return the set
// relevant to each row — items that don't apply (e.g. Stop on a stopped
// app) can either be elided from the array or emitted with `disabled:
// true`. Prefer eliding when the action simply has no meaning; keep
// disabled for temporarily-unavailable actions so the menu shape stays
// stable. `danger` applies destructive styling (red), useful for delete-
// style entries that should stand apart visually.
export interface SignalListRowAction<T> {
  readonly label: string;
  readonly icon?: string;
  readonly disabled?: boolean;
  readonly danger?: boolean;
  /** Optional `data-test` attribute for E2E selectors. */
  readonly dataTest?: string;
  readonly invoke: (row: T) => void | Promise<void>;
}

export interface SignalListColumn<T> {
  header: string;
  render: (row: T) => string;
  // When set, this column is sortable. String = property name on T;
  // function = comparator key (e.g. computed values, lower-cased name).
  sortField?: keyof T | ((row: T) => unknown);
  // Stable identifier for this column; used as the sort.field value
  // when the column is sortable. Defaults to the header text.
  key?: string;
  // Presentation hint. Default is 'text'.
  kind?: 'text' | 'link' | 'pill' | 'dot' | 'compound' | 'favorite' | 'actions' | 'radio' | 'checkbox' | 'gauge' | 'template';
  // Required when kind === 'link'. Returns the router-link target array,
  // or null to render as plain text.
  link?: (row: T) => readonly (string | number)[] | null;
  // Optional for kind === 'link'. When set, the value is forwarded as
  // [queryParams] on the rendered <a [routerLink]>. Use when the
  // destination route needs a hint about the source — e.g. the
  // CF-scoped applications wall passes {breadcrumbs:'cf'} so the
  // app-detail page emits a CF-scoped 'Applications' breadcrumb
  // (instead of the global one) when navigated to from that wall.
  // Returning null/undefined omits the query params entirely.
  linkQueryParams?: (row: T) => Record<string, string | number> | null;
  // Optional, kind-agnostic. Returns an EXTERNAL http(s) URL to render the
  // cell value as an `<a [href] target="_blank" rel="noopener">` (a launch
  // icon + the render() text), or null to render the render() text as plain
  // text. Distinct from `link` (internal routerLink). Used for the
  // service-instance Dashboard column, restoring the v4.9.3 external-link
  // cell the signal-list migration dropped. Does not make the row clickable
  // (rowLink only follows `kind: 'link'` + `link`).
  externalLink?: (row: T) => string | null;
  // Optional, kind-agnostic. Renders the render() text as a button that
  // calls this with the row, for a cell that opens something in place
  // rather than navigating (the Kubernetes lists open a resource preview
  // in the side panel). Ignored when externalLink returns a URL.
  open?: (row: T) => void;
  // Optional, kind-agnostic. Returns the text a copy button beside the cell
  // (or card title) puts on the clipboard, or null for no button. Used by the
  // route lists, whose full URL is truncated in the cell.
  copyValue?: (row: T) => string | null;
  // Optional, kind-agnostic. Overrides the hover `title` (tooltip) for this
  // column's cell/card-title; defaults to the rendered text. Used by the
  // routes card to show a route's full guid on hover while the visible title
  // shows a short-guid fallback for unnamed routes. Of the other cells, only
  // a pill or a dot reads it: the service-instance lists put a failed
  // operation's reason on the Last Operation pill, the endpoints list a
  // failed connect's reason on the Status dot.
  tooltip?: (row: T) => string;
  // Optional for kind === 'pill' or 'dot'. Returns a color family. Default: neutral.
  pillColor?: (row: T) => SignalListPillColor;
  // Required when kind === 'compound'. Returns an ordered list of segments;
  // each segment renders on its own line within the cell. Segments with
  // `link` render as cyan router links, those without render as plain
  // text (useful when a referenced entity is still loading or lookup
  // failed). `render(row)` is still used for the filter/sort string — the
  // service's filter/sort extractors can delegate to it for parity with
  // the visual.
  compound?: (row: T) => readonly SignalListCompoundSegment[];
  // Optional for kind === 'compound'. When set and the segment count for
  // a row exceeds this value, only the first `maxVisible` segments render
  // and a clickable "…and N more" affordance appears below them. Click
  // expands the cell to show all segments (with a "…show fewer" indicator
  // at the bottom to collapse). Each (row, column) pair tracks its own
  // expanded state so unrelated compound columns on the same row can be
  // expanded independently. Unset = unlimited (current behavior;
  // high-cardinality cells like an admin user with thousands of role
  // grants will overflow and break visual row alignment — see
  // project_signallist_row_overflow.md).
  maxVisible?: number;
  // Optional for kind === 'compound'. Caller-supplied label for the
  // collapsed-state link, given the count of hidden segments. Defaults to
  // `…and N more`. Useful for domain-specific phrasing such as
  // `(n) => '…and ' + n + ' more spaces'`.
  collapsedLabel?: (hidden: number) => string;
  // Required when kind === 'favorite'. See SignalListFavoriteBinding.
  // In table view the column renders as its own narrow cell; in card
  // view the star attaches to the Name line so the card doesn't grow
  // an extra row just for the favorite icon.
  favorite?: SignalListFavoriteBinding<T>;
  // Required when kind === 'actions'. Returns the kebab-menu entries
  // for this row. The cell renders a `more_vert` button; clicking
  // opens a popover menu with the returned entries. At most one row's
  // menu is open at any time; clicking outside (or on another kebab)
  // dismisses. Card mode treats the kebab identically to the favorite
  // star and lifts it onto the Name row.
  actions?: (row: T) => readonly SignalListRowAction<T>[];
  // Required when kind === 'gauge'. See SignalListGaugeBinding. The cell
  // renders an `<app-usage-gauge>` showing the value as a horizontal bar
  // with optional warning/error color thresholds, plus a label (default:
  // value formatted as percentage). Restores the legacy V2-instances
  // Mem/Disk/CPU gauges that slice-2 lost when migrating to plain text.
  gauge?: SignalListGaugeBinding<T>;
  // Required when kind === 'radio'. See SignalListRadioBinding.
  // The cell renders a single radio input bound to the consumer's
  // selectedKey signal; clicking sets it to the row's key (or unsets
  // if already selected — radio behavior is single-select, so re-click
  // is a no-op). Disabled rows show a dimmed radio that doesn't react.
  radio?: SignalListRadioBinding<T>;
  // Required when kind === 'checkbox'. See SignalListCheckboxBinding.
  // The cell renders a checkbox bound to the consumer's selectedKeys
  // signal — toggling adds/removes the row's key from the set. Disabled
  // rows render a dimmed checkbox that doesn't react.
  checkbox?: SignalListCheckboxBinding<T>;
  // Required when kind === 'template'. Names the <ng-template
  // appSignalListCell="..."> in the consumer's content projection that
  // should render this cell. The template receives the row as both
  // $implicit and `row` context, so consumers can use either
  // `let-row` or `let-row="row"`.
  templateName?: string;
  // Optional CSS width value (e.g. '12rem', '20%'). When set, applied via a
  // <col> in the table's <colgroup>. Unset columns share remaining width
  // equally under the fixed table layout.
  widthHint?: string;
  // Optional — how the column starts in the table. A list with columnState
  // lets a person change it, and Reset goes back to it.
  // The content: left without it. `numeric` is for a count, an amount or
  // "x of y", and lines up the ones digits of the first number, in a column
  // that sorts by version (see `sorts`) that of the major version.
  align?: SignalListContentAlign;
  // The heading: without it on the right for a numeric column, else as `align`.
  headerAlign?: SignalListHeaderAlign;
  // In a row that is taller than the content, which is at the top without it;
  verticalAlign?: SignalListVerticalAlign;
  // and in the heading row: without it at the bottom, right above the content.
  headerVerticalAlign?: SignalListVerticalAlign;
  // Whether a text that does not fit goes on below, the heading too. Without it, it is cut off.
  wrap?: boolean;
  // Only in a list with columnState, as nobody could undo them elsewhere:
  // stays in view while the table scrolls sideways, as the title always does,
  frozen?: boolean;
  // and starts hidden in that view.
  hidden?: SignalListViewMode | 'both';
  // Optional — the ways the texts of this column can sort, its default
  // first; without it, in natural order. In a multiSort list whose columns
  // name any, the sort options offer the choice and Match Case per column,
  // in place of the one Match Case of the list, and the list's rows must be
  // sorted with the choices of its `sortUi` (see sortSignalListRows).
  sorts?: readonly SignalListSortKind[];
}

export interface SignalListSort {
  readonly field: string;
  readonly direction: 'asc' | 'desc';
  // Per-list case-sensitivity toggle. Default is undefined === false, i.e.
  // case-insensitive natural sort. Flipping to true switches the underlying
  // Intl.Collator from { sensitivity: 'base' } to { sensitivity: 'variant' },
  // so "Aa" sorts ahead of "aa". Persisted in the list-state store.
  readonly caseSensitive?: boolean;
  // Further levels ("then by"), each breaking the ties of the one before.
  // Absent or empty: one level. sortSignalListRows applies them; a list
  // that sorts its rows another way must apply them itself.
  readonly then?: readonly SignalListSortLevel[];
}

export interface SignalListSortLevel {
  readonly field: string;
  readonly direction: 'asc' | 'desc';
}

export interface SignalListDropdownOption {
  label: string;
  value: string | null;
}

export interface SignalListDropdown {
  label: string;
  options: Signal<SignalListDropdownOption[]>;
  selected: WritableSignal<string | null>;
  disabled?: Signal<boolean>;
  // Fires on the first user interaction with the dropdown (focus / mousedown).
  // Lets the host service defer expensive option-population work until the user
  // actually opens the menu — paint-fast pages, populate-on-demand dropdowns.
  onOpen?: () => void;
  // When true, render a small spinner next to the dropdown label so the user
  // sees that option population is in-flight rather than mistaking an empty
  // list for "no items available."
  loading?: Signal<boolean>;
}

// A checkbox in the toolbar, after the dropdowns, for an on/off filter
// mode. `visible` false hides it (the mode does not apply right now).
export interface SignalListToggle {
  readonly label: string;
  readonly checked: Signal<boolean>;
  readonly set: (checked: boolean) => void;
  readonly visible?: Signal<boolean>;
}

// Binding for a filter field whose input is a checklist popup instead of
// the free-text box (see SignalListConfig.filterMultis). Used for fields
// whose domain is a small closed set of discrete values — e.g. stack
// name — where a fuzzy text match is the wrong affordance and the user
// wants to pick from what's actually installed, possibly several at
// once. `field` names the filterColumns entry this control activates
// for: the active entry is whichever filterMultis element's `field`
// equals filterField(), so the component only needs one popup-open
// state (filterField() can only name one column at a time).
// `selected === null` means "all" (no constraint) — same as no filter.
// An explicitly EMPTY selection is ALSO treated as all, with a visible
// note in the popup, rather than silently matching zero rows: a filter
// that shows nothing reads as a bug, not a deliberate choice.
export interface SignalListMultiFilter {
  readonly field: string;
  readonly options: Signal<string[]>;
  readonly selected: WritableSignal<string[] | null>;
}

// Binding for a filter field whose input is a range-comparison popup
// (date or number bounds) instead of the free-text box or the checklist —
// see SignalListMultiFilter above for the sibling mechanism this parallels.
// `field` names the filterColumns entry this control activates for, same
// contract as SignalListMultiFilter.field: the active entry is whichever
// filterRanges element's `field` equals filterField(), so the two popup
// kinds share the component's single `multiPopupOpen` state — filterField()
// can only name one column at a time, so at most one of activeMulti() /
// activeRange() is ever defined.
// `selected === null` means "no constraint" — the range comparator in
// range-filter.ts treats it the same way.
export interface SignalListRangeFilter {
  readonly field: string;
  readonly valueType: SignalListRangeValueType;
  readonly selected: WritableSignal<SignalListRangeValue | null>;
  // Display suffix appended to numeric bounds in the summary/popup, e.g. 'MB'.
  readonly unit?: string;
}

export type SignalListViewMode = 'table' | 'card';

/**
 * Page-level action button rendered in the SignalList toolbar — the slot
 * that hosts affordances like "Invite User" / "Manage Users" / "Add Org".
 *
 * Wave-4 of the signal-list framework had this field excised after the
 * first migration round shipped placeholder snackbar handlers; re-added
 * with explicit semantics: this is for actions that operate on the LIST
 * as a whole (open a dialog, navigate to a stepper), not on individual
 * rows. Row-level actions still use the per-row `kind: 'actions'` column.
 */
export interface SignalListHeaderAction {
  /** Display label inside the button. */
  readonly label: string;
  /** Optional Material icon name rendered to the left of the label. */
  readonly icon?: string;
  /** Click handler. */
  readonly run: () => void;
  /** Optional reactive disabled state — e.g. permission-gated actions. */
  readonly disabled?: Signal<boolean>;
  /** Optional tooltip / aria title. */
  readonly title?: string;
  /** Optional `data-test` attribute for E2E selectors. */
  readonly dataTest?: string;
  /** When true, render with a primary/accent style (typically the page's
   *  default action). At most one primary per toolbar by convention. */
  readonly primary?: boolean;
}

/**
 * Bulk action button rendered in the selection bar that appears above the
 * table when a `kind: 'checkbox'` column has 1+ rows selected. Operates on
 * the set of selected row keys; the consumer resolves keys → rows from its
 * own data source (the framework doesn't keep an index by key, and pageable
 * lists may not have every selected row in memory at action time).
 *
 * Restores the legacy `IMultiListAction` slot that V2 list-configs used for
 * bulk Delete / Unmap / Manage Users. The signal-list framework had a
 * `kind: 'checkbox'` selection column from the start but never grew a slot
 * to act on the selection — leaving bulk operations unmigratable. This is
 * the slot, no consumers wired by this commit.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- intentional public-API generic: T keeps bulk-action row type aligned with SignalListConfig<T> at the consumer call site
export interface SignalListBulkAction<T> {
  /** Display label inside the button. */
  readonly label: string;
  /** Optional Material icon name rendered to the left of the label. */
  readonly icon?: string;
  /** Invoked with a snapshot of the currently-selected row keys. */
  readonly run: (selectedKeys: ReadonlySet<string>) => void | Promise<void>;
  /** Optional reactive disabled state — e.g. permission-gated actions. */
  readonly disabled?: Signal<boolean>;
  /** Optional destructive styling (red) — for Delete-style entries. */
  readonly danger?: boolean;
  /** Optional tooltip / aria title. */
  readonly title?: string;
  /** Optional `data-test` attribute for E2E selectors. */
  readonly dataTest?: string;
}

/** A row under the rows of the table, for what is true of all of them. */
export interface SignalListTotals {
  /** Heads the row, and says which rows it covers ("Total, all rows"). */
  readonly label: string;
  /** The text under each column that has a total, by the column's key (its header when it has none). */
  readonly values: Readonly<Record<string, string | undefined>>;
}

/** What a list shows in place of its rows, and who keeps whether it does. */
export interface SignalListStatistics {
  readonly on: Signal<boolean>;
  readonly choose: (on: boolean) => void;
}

/** A column on show, as the statistics template gets it. */
export interface SignalListShownColumn {
  readonly key: string;
  readonly header: string;
}

export interface SignalListConfig<T> {
  readonly pagedItems: Signal<T[]>;
  readonly totalFilteredResults: Signal<number>;
  readonly totalPages: Signal<number>;
  readonly pageIndex: WritableSignal<number>;
  readonly pageSize: WritableSignal<number>;
  // Page-size options presented to the user. Accepts either a single array
  // (applies to both view modes) or a per-mode record so tables can default
  // to tighter rows (10/25/50/100) while card grids favor larger pages
  // (6/12/24/48/96). When the user toggles viewMode, the page size snaps
  // to the first option for the new mode to avoid showing a value that
  // isn't in the dropdown.
  readonly pageSizeOptions?: readonly number[] | { table: readonly number[]; card: readonly number[] };
  readonly isAnyLoading: Signal<boolean>;
  readonly errorsByCnsi: Signal<Map<string, unknown>>;
  readonly columns: SignalListColumn<T>[];
  readonly getRowKey: (row: T) => string;
  readonly emptyMessage?: string;
  // Shown instead of emptyMessage when totalFilteredResults === 0 AND a
  // filter is active (any dropdown selected or nameFilter non-empty). Lets
  // the UI distinguish "no apps here" from "your filters match nothing".
  readonly emptyFilterMessage?: string;
  readonly loadingMessage?: string;
  // Shown in the failed-load empty state (0 rows AND errorsByCnsi
  // non-empty). That state also renders a Retry button wired to onRefresh,
  // so a transient failure that exhausted the automatic retries has an
  // in-page recovery affordance instead of an empty list until
  // re-navigation (#5577).
  readonly errorMessage?: string;
  // The failure's reason (e.g. the endpoint's own error text), shown
  // under errorMessage in the failed-load state. A signal, so the text
  // follows the latest failure; nothing is shown while it is undefined.
  readonly errorDetail?: Signal<string | undefined>;
  readonly nameFilter?: WritableSignal<string>;
  // Column keys (see SignalListColumn.key / header fallback) eligible for
  // the text-filter. When 2+ entries are provided AND filterField is
  // supplied, the toolbar renders a dropdown left of the text input that
  // picks WHICH column the filter compares against. 0-1 entries = no
  // selector (text filter keeps its current target — typically name).
  readonly filterColumns?: readonly string[];
  // When filterColumns has 2+ entries, this signal tracks the active
  // filter field key. Writes trigger re-filtering via whatever predicate
  // the caller has registered on the data source.
  readonly filterField?: WritableSignal<string>;
  readonly filterDropdowns?: SignalListDropdown[];
  readonly filterToggles?: readonly SignalListToggle[];
  readonly onRefresh?: () => void | Promise<void>;
  // Optional — when provided, the toolbar renders a "Clear" button that
  // invokes this callback. The button is disabled when no filter is active
  // (all dropdowns at their "All" value and nameFilter empty), so it surfaces
  // only when clicking it would actually change the view.
  readonly onClear?: () => void;
  // Optional — when provided, each card in card view renders a colored
  // strip at the top reflecting the row's state. Common use: map app.state
  // to a success/danger/neutral color so a quick glance over a wall of
  // cards surfaces problems.
  readonly cardAccentColor?: (row: T) => SignalListPillColor;
  // Optional — minimum card width in card view (CSS length). Default 16rem;
  // lists of wide cards (charts) set more so one card is not squeezed.
  readonly cardMinWidth?: string;
  // Optional — when provided, each row is decorated with its state: row
  // coloring (error/warning/info) + an icon/message sub-row. MUST return a
  // STABLE Signal per row (store it on the row / in the consumer — do NOT
  // create a fresh signal per call). Returning a signal (vs a plain value)
  // lets a row re-render when its state changes without the pagedItems array
  // changing identity; reading it in the template registers a per-row
  // dependency (zoneless-friendly). Returns null → no decoration for that row.
  readonly rowState?: (row: T) => Signal<SignalListRowState> | null;
  // Optional — when provided, the toolbar shows a table/card view toggle
  // and the body renders either a table or a card grid. When absent,
  // the list is table-only.
  readonly viewMode?: WritableSignal<SignalListViewMode>;
  // Optional — when provided, sortable column headers and the
  // card-mode sort dropdown are wired to this signal. Columns are
  // sortable iff they declare a sortField.
  readonly sort?: WritableSignal<SignalListSort>;
  // Optional — when true, the person can sort by one column or by several:
  // the toolbar has a Single / Multi switch, and sort options to choose,
  // flip, move and remove levels, in table and card view. In Multi a click
  // on a header adds its column; Shift+click does in either. Set it only
  // on a list whose rows are sorted by every level of `sort` (see
  // sortSignalListRows); any other list would show an order it does not
  // apply.
  readonly multiSort?: boolean;
  // Optional — the sort "Reset sort" goes back to. Without it there is no
  // such button. One value for both view modes, unlike the list-state
  // store's defaults: give a list whose card and table defaults differ the
  // one Reset should use in both.
  readonly defaultSort?: SignalListSort;
  // Optional — where a multiSort list keeps its mode, the sort of the other
  // mode, how its columns sort and whether its sort options show (see
  // ListStateStore). Without it
  // they last as long as the list is on the page.
  readonly sortUi?: WritableSignal<SignalListSortUi>;
  // Optional — when provided, the person can move, hide and resize the
  // columns, for the table and the cards apart: by dragging a header or its
  // edge, or in the panel of the toolbar's Columns button. The panel also
  // fixes columns, which then stay in view when the table scrolls sideways;
  // the first column that is not a control is fixed until it is released.
  // Every column needs a key or a header of its own.
  readonly columnState?: WritableSignal<SignalListColumnState>;
  // Optional — when true, hide the pagination bar (page-size selector,
  // range counter, page nav buttons) when the list fits on a single page
  // (totalPages <= 1), and would with the smallest page size offered too.
  // Lets compact embedded lists (e.g. an attached-routes panel inside a
  // stepper) skip the paginator chrome until it actually has a job to do.
  // Default false preserves existing behavior.
  readonly hidePagerWhenSingle?: boolean;
  // Optional — page-level action buttons rendered in the toolbar between
  // the view toggle and the refresh button. Use for affordances that
  // operate on the list as a whole (Invite User / Manage Users / Create
  // Org) — not per-row actions, which still go via `kind: 'actions'`.
  readonly headerActions?: readonly SignalListHeaderAction[];
  // Optional — bulk-action buttons rendered in a selection bar above the
  // table when a `kind: 'checkbox'` column has 1+ rows selected. Restores
  // the legacy `IMultiListAction` slot for bulk Delete / Unmap / Manage.
  // Bar is hidden when no checkbox column exists, selection is empty, or
  // this field is undefined/empty — no visual impact on lists that don't
  // opt in.
  readonly bulkActions?: readonly SignalListBulkAction<T>[];
  // Optional. When it reads true, the bulk-action bar shows an indeterminate
  // "Working…" spinner and disables its action buttons. The consumer owns it
  // (set true while a bulk op runs, false when it settles) because the work
  // happens behind a confirm dialog after `run()` has already returned, so the
  // bar can't infer the in-flight state itself. Omit to keep the bar static.
  readonly bulkRunning?: Signal<boolean>;
  // Filter fields whose input is a checklist popup rather than the plain
  // text box — see SignalListMultiFilter. An array (not a single slot)
  // because more than one filterColumns entry can want this treatment:
  // stack is the first checklist consumer, status is the second, and
  // range/comparison inputs are modeled by the separate `filterRanges`
  // array below. Only the entry whose `field` matches the current
  // filterField() renders.
  readonly filterMultis?: readonly SignalListMultiFilter[];
  // Filter fields whose input is a range-comparison popup (date or number
  // bounds) rather than the plain text box or checklist — see
  // SignalListRangeFilter. lastRefreshedAt is the first consumer. Only the
  // entry whose `field` matches the current filterField() renders.
  readonly filterRanges?: readonly SignalListRangeFilter[];
  // The thing one row describes, for the keyboard choice at the end of each
  // row or card: "Next app", "Back to top of this app". Default "item".
  readonly itemName?: string;
  // A row's name in that choice ("Next finding: web-app, CVE-2026-1") and on
  // its favorite and actions buttons, where the title column says the same on
  // many rows. Default the title.
  readonly rowName?: (row: T) => string;
  // False when the rows all describe one thing (the metric charts of one
  // app): then a row is not a group of its own and gets no choice.
  readonly rowGroups?: boolean;
  // Optional — a totals row under the rows of the table, which is not
  // sorted or paged with them; one line under the cards in card view. The
  // list has only the rows of one page, so the consumer works the totals
  // out and its label says what they cover. None while it reads undefined.
  // The label takes the place of the first column that is not a control, so
  // a total for that column is not shown.
  readonly totals?: Signal<SignalListTotals | undefined>;
  // Optional — when provided, the toolbar starts with a Table / Statistics
  // switch. Statistics shows the consumer's `<ng-template #statistics
  // let-columns>` in place of the rows, with the columns on show, which the
  // Columns button still changes; sorting, the view toggle, the totals and
  // the pager are of the rows and go with them.
  readonly statistics?: SignalListStatistics;
}

// As narrow as a column gets.
const MIN_WIDTH = 70;
// Of the cell with the star and the menu.
const CONTROLS_WIDTH = '4.5rem';
// Of a column without a width of its own, once the others have one in pixels.
const COLUMN_WIDTH = '10rem';
// Digits of one width line up under each other.
const ALIGN_CLASS: Record<SignalListContentAlign, string> = {
  left: 'text-left', center: 'text-center', right: 'text-right', numeric: 'text-right tabular-nums',
};
const VERTICAL_CLASS: Record<SignalListVerticalAlign, string> = { top: 'align-top', middle: 'align-middle', bottom: 'align-bottom' };
// Of what opens the rest of a compound cell, which does not follow the text.
const SELF_CLASS: Record<SignalListContentAlign, string> = {
  left: 'self-start', center: 'self-center', right: 'self-end', numeric: 'self-end',
};
// What a cell holds besides its value: signs, a copy button, the choice at the end of a row.
const NOT_THE_VALUE = '[aria-hidden="true"], .sr-only, [data-row-choice], [data-totals-label], app-copy-to-clipboard';
const GROUP_SEPARATOR = groupSeparator();
// Of the width of a text, in pixels.
const ROUNDING = 1.1;
// Below it (Tailwind's sm) every column scrolls.
const NARROW = 640;
const NOTHING_PINNED: PinnedColumns = { left: {}, width: 0, last: null, full: [] };

// The value of a cell and where its ones digit ends; null for none or several.
function numberIn(cell: HTMLElement): { text: Text; end: number; hasRest: boolean } | null {
  const texts: Text[] = [];
  const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const text = walker.currentNode as Text;
    if (text.data.trim() && !text.parentElement!.closest(NOT_THE_VALUE)) texts.push(text);
  }
  if (texts.length !== 1) return null;
  const [text] = texts;
  // In 1.260 as a version the dot groups no thousands.
  const end = onesDigitEnd(text.data, cell.dataset['numeric'] === 'version' ? '' : GROUP_SEPARATOR);
  return { text, end, hasRest: end < text.data.trimEnd().length };
}

// The width of a value, with what stands beside it such as the sign of a link, and
// of what follows its ones digit; null for one on more than one line.
function measureNumber({ text, end }: { text: Text; end: number }): { width: number; rest: number } | null {
  const range = document.createRange();
  range.selectNodeContents(text);
  if (new Set(Array.from(range.getClientRects(), line => Math.round(line.top))).size > 1) return null;
  let { width } = range.getBoundingClientRect();
  for (let box = text.parentElement!; !box.matches('td, th') && !/^(block|flex|grid)/.test(getComputedStyle(box).display); box = box.parentElement!) {
    width = Math.max(width, box.getBoundingClientRect().width);
  }
  range.setStart(text, end);
  return { width, rest: range.getBoundingClientRect().width };
}

let nextListId = 0;

interface ColumnHint { text: string; button: HTMLElement; top: number; left: number }

@Component({
  selector: 'app-signal-list',
  standalone: true,
  imports: [CommonModule, RouterModule, UsageGaugeComponent, AppBusyComponent, AppAreaLoaderComponent, CopyToClipboardComponent, AbbrTextComponent, GroupChoiceComponent, SignalListColumnsPanelComponent, SignalListSortOptionsComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './signal-list.component.html',
  // On a small or much enlarged screen the page scrolls, not the list: its
  // filters would leave the rows no room.
  host: { class: 'block h-full min-h-0 tight:h-auto tight:min-h-full' },
})
export class SignalListComponent<T> implements AfterViewInit {
  readonly config = input.required<SignalListConfig<T>>();

  private readonly injector = inject(Injector);

  // The error banner's label for an errorsByCnsi key: the endpoint's name,
  // or the key itself when no endpoint has that guid. Resolved only while
  // the banner shows, so lists without errors need no endpoint data.
  endpointLabel(cnsiGuid: string): string {
    return this.injector.get(EndpointsDataService).endpoints().get(cnsiGuid)?.name || cnsiGuid;
  }

  // Optional content-projected template for fully-custom card rendering.
  // When supplied AND viewMode is 'card', signal-list delegates the card
  // body to this template (passing each row as the implicit context),
  // bypassing the default column-based card layout. Toolbar, pagination,
  // empty/loading states, and overflow handling all stay in signal-list.
  // Used by the helm catalog tab to render <app-chart-item> per row.
  readonly cardTemplate = contentChild<unknown, TemplateRef<{ $implicit: T }>>('cardTemplate', { read: TemplateRef });

  // What `config.statistics` shows in place of the rows.
  readonly statisticsTemplate = contentChild<unknown, TemplateRef<{ $implicit: readonly SignalListShownColumn[] }>>('statistics', { read: TemplateRef });

  // Named cell templates supplied by the host page. Each tagged with
  // `appSignalListCell="<name>"`; columns of `kind: 'template'` reference
  // them by name via SignalListColumn.templateName.
  readonly cellTemplates = contentChildren(SignalListCellTemplateDirective);

  readonly scrollBody = viewChild<ElementRef<HTMLElement>>('scrollBody');
  private readonly table = viewChild<ElementRef<HTMLTableElement>>('table');

  private readonly host: ElementRef<HTMLElement> = inject(ElementRef);

  protected readonly Math = Math;

  // True when there is MORE content below the current scroll position —
  // i.e. the body overflows AND the user hasn't scrolled to the bottom
  // yet. Used to gate the bottom scroll-fade indicator so it shows only
  // when scrolling would actually reveal more rows. Hides when the user
  // has reached the bottom of the list.
  readonly hasOverflow = signal(false);

  // Horizontal twin of hasOverflow: true when more columns exist to the
  // right of the current scroll position. Gates the right edge fade so it
  // shows only when scrolling right would reveal more.
  readonly canScrollRight = signal(false);

  // True while the body scrolls either way, wherever the scroll position
  // is. The body is then a tab stop, so a keyboard user can scroll it
  // even when its rows hold nothing focusable (WCAG 2.1.1).
  readonly isScrollable = signal(false);

  // True while a refresh-button click is in flight. Used to drive the
  // inline button spinner uniformly across list pages — many config
  // services still wire isAnyLoading to !hasLoadedOnce() (which only
  // flips during initial load), so without this internal signal the
  // refresh button stays static on every subsequent click. Reset in a
  // finally after onRefresh resolves, regardless of error.
  readonly isRefreshing = signal(false);

  // Click handler for the refresh button — wraps config.onRefresh so the
  // internal isRefreshing signal flips around the call. Components that
  // wire onRefresh return either void or Promise<void>; either way the
  // refresh state clears once the promise resolves (or synchronously on
  // void return).
  // A button that is off while it works, or at the end of what it can do,
  // is aria-disabled, not disabled, and its handler ignores the press:
  // Chromium takes focus off a focused button that becomes disabled and
  // puts it on the page body (WCAG 2.4.3). Refresh, Clear, the pager and
  // the bulk actions all turn off when pressed.
  refreshBusy(): boolean {
    return (this.config().isAnyLoading() || this.isRefreshing()) && this.config().totalFilteredResults() > 0;
  }

  onFirstPage(): boolean {
    return this.effectivePageIndex() === 0;
  }

  onLastPage(): boolean {
    return this.effectivePageIndex() + 1 >= Math.max(1, this.config().totalPages());
  }

  async invokeRefresh(): Promise<void> {
    const fn = this.config()?.onRefresh;
    if (!fn || this.refreshBusy()) return;
    this.isRefreshing.set(true);
    try {
      await fn();
    } finally {
      this.isRefreshing.set(false);
    }
  }

  private resizeObserver?: ResizeObserver;
  private mutationObserver?: MutationObserver;
  private onScroll = () => this.measureOverflow();

  constructor() {
    const destroyRef = inject(DestroyRef);
    destroyRef.onDestroy(() => {
      this.resizeObserver?.disconnect();
      this.mutationObserver?.disconnect();
      this.scrollBody()?.nativeElement.removeEventListener('scroll', this.onScroll);
    });
    // Changed columns change what overflows, and how wide the fixed ones are,
    // without a change to the elements the observers watch.
    afterRenderEffect({
      read: () => {
        if (!this.config().columnState) return;
        this.visibleColumns();
        this.tableWidth();
        this.measureOverflow();
      },
    });
    // What lines the numbers up depends on these too; the observer of the
    // rows sees every change of their texts.
    afterRenderEffect({
      mixedReadWrite: () => {
        this.columnWidths();
        this.visibleColumns().forEach(col => this.alignOf(col));
        this.alignNumbers();
      },
    });
    // Wrapped headings, a resize and a larger text all change the height of
    // the heading row, and the table's with it. An observer of its own: lining
    // the numbers up changes the table too, and would start itself again.
    effect(onCleanup => {
      const table = this.table()?.nativeElement;
      if (!table || typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(() => this.measureHead());
      observer.observe(table);
      onCleanup(() => observer.disconnect());
    });
    // The hint of a header goes away on Escape (WCAG 1.4.13). It follows the
    // header when the table scrolls, as it does to bring one that gets focus
    // into view: right after the focus, so the listener is there already.
    effect(onCleanup => {
      if (!this.config().columnState) return;
      const onKeydown = (ev: KeyboardEvent) => {
        if (ev.key !== 'Escape' || !this.columnHint()) return;
        ev.stopPropagation();
        this.columnHint.set(null);
      };
      // None for a header the table has scrolled out of sight.
      const follow = () => this.columnHint.update(hint => {
        if (!hint) return null;
        const table = this.scrollBody()?.nativeElement.getBoundingClientRect();
        const header = hint.button.getBoundingClientRect();
        return table && header.right >= table.left && header.left <= table.right
          ? this.placeHint(hint.text, hint.button) : null;
      });
      document.addEventListener('keydown', onKeydown, true);
      document.addEventListener('scroll', follow, true);
      onCleanup(() => {
        document.removeEventListener('keydown', onKeydown, true);
        document.removeEventListener('scroll', follow, true);
      });
    });
  }

  ngAfterViewInit(): void {
    const el = this.scrollBody()?.nativeElement;
    if (!el) return;
    this.measureOverflow();

    // Viewport changes (window resize, container resize) shift clientHeight.
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        this.alignNumbers();
        this.measureOverflow();
        this.measureHead();
      });
      this.resizeObserver.observe(el);
    }

    // Data changes add/remove DOM nodes in the scroll body, shifting
    // scrollHeight without triggering ResizeObserver on the body itself.
    // A MutationObserver catches those, and changed texts, before the paint.
    if (typeof MutationObserver !== 'undefined') {
      this.mutationObserver = new MutationObserver(() => {
        this.alignNumbers();
        this.measureOverflow();
      });
      this.mutationObserver.observe(el, { childList: true, subtree: true, characterData: true });
    }
    // Texts measured before the page's font was there have another width now.
    void document.fonts?.ready.then(() => this.alignNumbers());

    // Scroll position also matters: the fade should disappear when the
    // user reaches the bottom of the list.
    el.addEventListener('scroll', this.onScroll, { passive: true });
  }

  // Lines up the ones digits of each numeric column, by space on the right of
  // the shorter texts: the text itself stays whole for a screen reader and
  // for copying. `limited`: no more space than the column has room for.
  // Each space in em, to follow the size of the text.
  private spaces = new Map<HTMLElement, number>();

  private alignNumbers(limited = true): void {
    const spaces = this.numberSpacing(limited);
    // Only what changes is written, as each write has the browser lay out the whole table again.
    for (const cell of this.spaces.keys()) if (!spaces.has(cell)) cell.style.paddingRight = '';
    // px-3 is the padding of every cell.
    for (const [cell, em] of spaces) if (this.spaces.get(cell) !== em) cell.style.paddingRight = `calc(var(--spacing-3) + ${em.toFixed(4)}em)`;
    this.spaces = spaces;
  }

  private numberSpacing(limited: boolean): Map<HTMLElement, number> {
    const spacing = new Map<HTMLElement, number>();
    const table = this.scrollBody()?.nativeElement.querySelector('table');
    const cells = Array.from(table?.querySelectorAll<HTMLTableCellElement>('[data-numeric]') ?? []);
    if (cells.length === 0) return spacing;
    const columns = new Map<number, { cell: HTMLElement; total: boolean; number: NonNullable<ReturnType<typeof numberIn>> }[]>();
    for (const cell of cells) {
      const number = numberIn(cell);
      if (!number) continue;
      if (!columns.has(cell.cellIndex)) columns.set(cell.cellIndex, []);
      columns.get(cell.cellIndex)!.push({ cell, total: !!cell.closest('tfoot'), number });
    }
    // A cell has the same padding on both sides; the right one can have a space in it already.
    const { fontSize, paddingLeft } = getComputedStyle(cells[0]);
    const em = parseFloat(fontSize);
    const padding = 2 * (parseFloat(paddingLeft) || 0);
    for (const column of columns.values()) {
      // Plain counts line up as they are, and measuring them costs the most on a long page.
      if (!column.some(c => !c.total && c.number.hasRest)) continue;
      const width = limited ? column[0].cell.getBoundingClientRect().width - padding : Infinity;
      // Once for each text: a long column repeats a few, such as "1 / 1".
      const sizes = new Map<string, ReturnType<typeof measureNumber>>();
      const texts = column.flatMap(({ cell, total, number }) => {
        const key = `${total} ${number.text.data}`;
        let size = sizes.has(key) ? sizes.get(key) : measureNumber(number);
        // In a column that got narrower, the old space alone can have put the text on a second line.
        if (!size && this.spaces.delete(cell)) {
          cell.style.paddingRight = '';
          size = measureNumber(number);
        }
        sizes.set(key, size ?? null);
        if (!size) return [];
        const room = Math.floor(width - size.width);
        return [{ cell, total, rest: size.rest, room }];
      });
      // A total can name what it covers, which is longer than any value.
      const longest = Math.max(0, ...texts.filter(c => !c.total).map(c => c.rest));
      const spaces = numberSpaces(texts, longest);
      const before = texts.map(c => this.spaces.get(c.cell) ?? 0);
      // Safari measures a text up to a pixel wider or narrower by where it stands, so moving it for that would never end.
      // The text still gets the room first.
      const same = spaces.every((space, i) => Math.abs(space - before[i] * em) < ROUNDING && before[i] * em <= Math.max(0, texts[i].room) + 0.05);
      spaces.forEach((space, i) => {
        const inEm = same ? before[i] : space / em;
        if (inEm > 0) spacing.set(texts[i].cell, inEm);
      });
    }
    return spacing;
  }

  private readonly headHeight = signal<number | null>(null);
  // Wrapped headings could take the room of the rows: the heading row stays
  // in view with up to half the list.
  protected readonly headStays = signal(true);
  // Not where the page scrolls, in a low or narrow window: there the row goes
  // with the rows, and space kept free for it would push a control that gets
  // the focus out of the window at the other side.
  private readonly listScrolls = signal(true);
  // How much of the rows it covers; null until it is measured.
  protected readonly headCover = computed(() => {
    const height = this.headHeight();
    return height === null ? null : `${this.headStays() && this.listScrolls() ? height : 0}px`;
  });

  private measureHead(): void {
    const head = this.table()?.nativeElement.tHead;
    const area = this.scrollBody()?.nativeElement;
    if (!head || !area) return;
    const { height } = head.getBoundingClientRect();
    this.headHeight.set(height);
    this.headStays.set(height <= area.clientHeight / 2);
    this.listScrolls.set(area.scrollHeight > area.clientHeight + 1);
  }

  private measureOverflow(): void {
    const el = this.scrollBody()?.nativeElement;
    if (!el) {
      this.hasOverflow.set(false);
      this.canScrollRight.set(false);
      this.isScrollable.set(false);
      return;
    }
    // 2px tolerance: client/scroll sizes are integer-rounded while scroll
    // position is fractional, and on hidpi/zoomed displays the rounding
    // can stack past 1px — a too-tight bound leaves the fade stuck at the
    // far edge, obscuring the last column/row.
    const overflowing = el.scrollHeight > el.clientHeight + 1;
    const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 2;
    this.hasOverflow.set(overflowing && !atBottom);
    this.canScrollRight.set(el.scrollLeft + el.clientWidth < el.scrollWidth - 2);
    this.isScrollable.set(overflowing || el.scrollWidth > el.clientWidth + 1);
    this.isNarrow.set(window.innerWidth < NARROW);
    this.pinned.set(this.config().columnState && !this.isNarrow() ? this.measurePinned(el.clientWidth / 2) : NOTHING_PINNED);
  }

  trackByRow = (_: number, row: T) => this.config().getRowKey(row);

  readonly pillClasses = pillClasses;

  // Small colored circle rendered to the LEFT of the text for `kind: 'dot'`
  // columns. Used for status rendering that matches the legacy Stratos
  // app-wall ("● Deployed - Online", "● Incomplete", etc.).
  dotClasses(color: SignalListPillColor): string {
    switch (color) {
      case 'success': return 'inline-block h-2.5 w-2.5 rounded-full bg-success';
      case 'warning': return 'inline-block h-2.5 w-2.5 rounded-full bg-warning';
      case 'danger':  return 'inline-block h-2.5 w-2.5 rounded-full bg-danger';
      default:        return 'inline-block h-2.5 w-2.5 rounded-full bg-tentative';
    }
  }

  // Color class for the accent strip at the TOP of a card in card view.
  // Returns a Tailwind bg-* class matching the pill palette.
  accentBarClass(color: SignalListPillColor): string {
    switch (color) {
      case 'success': return 'bg-success';
      case 'warning': return 'bg-warning';
      case 'danger':  return 'bg-danger';
      default:        return 'bg-tentative';
    }
  }

  colorFor(col: SignalListColumn<T>, row: T): SignalListPillColor {
    return col.pillColor ? col.pillColor(row) : 'neutral';
  }

  cardAccentFor(row: T): SignalListPillColor {
    const config = this.config();
    return config.cardAccentColor ? config.cardAccentColor(row) : 'neutral';
  }

  cardGridColumns(): string {
    return `repeat(auto-fill, minmax(min(${this.config().cardMinWidth ?? '16rem'}, 100%), 1fr))`;
  }

  // What the select lists. A list whose page size is not one of the choices
  // (API Keys pages by 10 against 5/20/50/80) would show the first choice
  // while paging by another number, so the current size is always offered,
  // in order, with All kept last.
  pageSizeOptions(): readonly number[] {
    const config = this.config();
    const mode = config.viewMode ? config.viewMode() : 'table';
    const opts = this.effectivePageSizeOptions(mode);
    const size = this.config().pageSize();
    if (size <= 0 || opts.includes(size)) return opts;
    const sizes = [...opts.filter(o => o > 0), size].sort((a, b) => a - b);
    return opts.includes(-1) ? [...sizes, -1] : sizes;
  }

  // The smallest size counts as well as the one in use: else the bar goes when
  // the person picks a size that fits every row, with focus in it, and the
  // size cannot be set back (WCAG 3.2.2, 2.4.3).
  protected readonly showsPager = computed(() => {
    const config = this.config();
    if (!config.hidePagerWhenSingle || config.totalPages() > 1) return true;
    const smallest = Math.min(...this.pageSizeOptions().filter(size => size > 0));
    return smallest !== config.pageSize() && config.totalFilteredResults() > smallest;
  });

  // The option set actually offered in a view mode. Card views carry the
  // legacy app-paginator "All" (-1) option; table views deliberately don't
  // (switching to table reverts to a concrete size via the setViewMode
  // snap). setViewMode must validate against THIS set, not the raw config
  // lists, or a remembered "All" gets snapped away on return to card view.
  private effectivePageSizeOptions(mode: SignalListViewMode): readonly number[] {
    const opts = this.config().pageSizeOptions;
    if (!opts) return [5, 20, 50, 80];
    if ('table' in opts && 'card' in opts) {
      const list = mode === 'card' ? opts.card : opts.table;
      return mode === 'card' && !list.includes(-1) ? [...list, -1] : list;
    }
    return opts;
  }

  // The page index the list actually renders. The raw pageIndex signal
  // persists across navigation and can point past the end of a smaller
  // data set (wall → space tab); the data layer clamps its slice the same
  // way, so the pager must describe the clamped page — an unclamped label
  // read "85 – 1 of 1" over a one-row list (#5670). Navigation writes
  // derived from this also snap the stored signal back into range on
  // first interaction.
  effectivePageIndex(): number {
    return Math.max(0, Math.min(this.config().pageIndex(), this.config().totalPages() - 1));
  }

  rangeText(): string {
    const total = this.config().totalFilteredResults();
    if (total === 0) return '0 of 0';
    const size = this.config().pageSize();
    if (size <= 0) return `1 – ${total} of ${total}`;
    const start = this.effectivePageIndex() * size + 1;
    const end = Math.min(start + size - 1, total);
    return `${start} – ${end} of ${total}`;
  }

  // -1 is the "All" page-size sentinel (legacy app-paginator parity).
  pageSizeLabel(opt: number): string {
    return opt === -1 ? 'All' : String(opt);
  }

  onPageSizeChange(value: string): void {
    const n = parseInt(value, 10);
    if (!Number.isFinite(n) || (n <= 0 && n !== -1)) return;
    this.config().pageSize.set(n);
    this.config().pageIndex.set(0);
  }

  setViewMode(mode: SignalListViewMode): void {
    const config = this.config();
    config.viewMode?.set(mode);
    // Snap pageSize to a valid option for the new mode when per-mode
    // options are configured. Otherwise the dropdown would display blank
    // and the "X of Y" range would reflect a size not in the picker.
    const opts = config.pageSizeOptions;
    if (opts && 'table' in opts && 'card' in opts) {
      const next = this.effectivePageSizeOptions(mode);
      if (next.length && !next.includes(config.pageSize())) {
        config.pageSize.set(next[0]);
        config.pageIndex.set(0);
      }
    }
  }

  // Sort support ---------------------------------------------------------

  protected readonly columnKey = columnKey;

  isSortable(col: SignalListColumn<T>): boolean {
    return !!this.config().sort && col.sortField != null;
  }

  isSortedBy(col: SignalListColumn<T>): boolean {
    const config = this.config();
    return !!config.sort && config.sort()!.field === this.columnKey(col);
  }

  // The levels a multiSort list sorts by, first to last; empty for any other
  // list. A stored level whose column the list no longer has is left out, and
  // so is one that repeats a column: the first of them decides the order.
  protected readonly sortLevels = computed<readonly SignalListSortLevel[]>(() => {
    const config = this.config();
    const sort = config.multiSort ? config.sort?.() : undefined;
    if (!sort) return [];
    const keys = new Set(this.sortableColumns().map(c => this.columnKey(c)));
    return [{ field: sort.field, direction: sort.direction }, ...(sort.then ?? [])].filter(l => keys.delete(l.field));
  });

  private readonly ownSortUi = signal<SignalListSortUi>({});
  private readonly sortUi = computed(() => this.config().sortUi ?? this.ownSortUi);
  protected readonly sortOptionsOpen = computed(() => !!this.sortUi()().open);

  // Two levels are Multi whatever was kept; one level can be either.
  protected readonly sortMode = computed<SignalListSortMode>(() =>
    this.sortLevels().length > 1 ? 'multi' : this.sortUi()().mode ?? 'single');

  // Every change says the mode, so that Multi stays when its second level
  // goes. A change of mode keeps the sort of the one left.
  protected setSortLevels(levels: readonly SignalListSortLevel[], mode = this.sortMode()): void {
    const config = this.config();
    const [first, ...then] = levels;
    if (!config.sort || !first) return;
    const before = this.sortLevels();
    const left = mode === this.sortMode() ? {} : mode === 'multi' ? { single: before[0] } : { multi: before };
    this.sortUi().update(ui => ({ ...ui, ...left, mode }));
    const { caseSensitive } = config.sort();
    config.sort.set({ ...first, caseSensitive, ...(then.length > 0 ? { then } : {}) });
    config.pageIndex.set(0);
  }

  protected setSortMode(mode: SignalListSortMode): void {
    if (mode === this.sortMode()) return;
    const { single, multi } = this.sortUi()();
    const sortable = new Set(this.sortColumns().map(c => c.key));
    const kept = (mode === 'multi' ? multi ?? [] : single ? [single] : []).filter(l => sortable.has(l.field));
    const levels = this.sortLevels();
    this.setSortLevels(kept.length > 0 ? kept : mode === 'multi' ? levels : levels.slice(0, 1), mode);
  }

  protected readonly sortModes = [{ value: 'single', label: 'Single' }, { value: 'multi', label: 'Multi' }] as const;

  protected toggleSortOptions(): void {
    this.sortUi().update(ui => ({ ...ui, open: !ui.open }));
  }

  // A header's place in the order, shown when there is more than one level.
  sortLevelNumber(col: SignalListColumn<T>): number | null {
    const levels = this.sortLevels();
    const index = levels.findIndex(l => l.field === this.columnKey(col));
    return levels.length > 1 && index >= 0 ? index + 1 : null;
  }

  // For the sort options, in the order the columns have.
  protected readonly sortColumns = computed<readonly SignalListSortColumn[]>(() =>
    this.arrangedColumns().filter(c => c.col.sortField != null)
      .map(({ key, col, shown }) => ({ key, header: col.header, hidden: !shown, how: this.sortChoiceOf(key, col.sorts) })));

  // Whether Match Case is a column's own rather than the list's.
  protected readonly sortsByColumn = computed(() => !!this.config().multiSort && this.config().columns.some(c => c.sorts));

  private sortChoiceOf(key: string, kinds?: readonly SignalListSortKind[]): SignalListSortColumn['how'] {
    const choice = this.sortUi()().how?.[key];
    return kinds && kinds.length > 1 ? { kinds, kind: sortKindOf(kinds, choice), caseSensitive: !!choice?.caseSensitive } : undefined;
  }

  // A column keeps its choice when it leaves the sort, until Reset sort.
  protected chooseSort(key: string, choice: SignalListSortChoice): void {
    this.sortUi().update(ui => ({ ...ui, how: { ...ui.how, [key]: { ...ui.how?.[key], ...choice } } }));
    this.config().pageIndex.set(0);
  }

  // The list's own sort, in its mode: two levels are Multi, one is Single.
  protected resetSort(): void {
    const config = this.config();
    if (!config.defaultSort) return;
    this.sortUi().update(({ open }) => (open === undefined ? {} : { open }));
    config.sort?.set(config.defaultSort);
    config.pageIndex.set(0);
  }

  protected readonly namedLevels = computed(() => this.sortLevels().map(l =>
    ({ field: l.field, header: this.sortColumns().find(c => c.key === l.field)?.header, ascending: l.direction === 'asc' })));

  // The order in words, for the toolbar's live region.
  protected readonly sortOrderText = computed(() => {
    const levels = this.namedLevels().map(l => `${l.header}, ${l.ascending ? 'ascending' : 'descending'}`);
    return levels.length > 0 ? `Sorted by ${levels.join(', then ')}` : '';
  });

  protected flipSort(field: string): void {
    this.setSortLevels(this.sortLevels().map(l => l.field === field ? flipLevel(l) : l));
  }

  sortDirectionFor(col: SignalListColumn<T>): 'asc' | 'desc' | null {
    if (this.config().multiSort) {
      return this.sortLevels().find(l => l.field === this.columnKey(col))?.direction ?? null;
    }
    if (!this.isSortedBy(col)) return null;
    return this.config().sort!().direction;
  }

  // aria-sort goes on the sorted header only, as in the WAI-ARIA sortable
  // table pattern; the other headers leave it out rather than say "none".
  // With several levels that is the first one's header.
  ariaSortFor(col: SignalListColumn<T>): 'ascending' | 'descending' | null {
    if (this.config().multiSort && this.sortLevels()[0]?.field !== this.columnKey(col)) return null;
    const direction = this.isSortable(col) ? this.sortDirectionFor(col) : null;
    return direction === 'asc' ? 'ascending' : direction === 'desc' ? 'descending' : null;
  }

  // In a multiSort list a header flips its level when the sort has it. If
  // not, it becomes the sort in Single, or its last level in Multi, or with
  // Shift held (`asLevel`), which turns Multi on.
  onHeaderSort(col: SignalListColumn<T>, asLevel = false): void {
    const config = this.config();
    if (!this.isSortable(col) || !config.sort) return;
    const key = this.columnKey(col);
    if (config.multiSort) {
      const levels = this.sortLevels();
      const added: SignalListSortLevel = { field: key, direction: 'asc' };
      if (levels.some(l => l.field === key)) {
        this.flipSort(key);
      } else if (asLevel || this.sortMode() === 'multi') {
        this.setSortLevels([...levels, added], 'multi');
      } else {
        this.setSortLevels([added]);
      }
      return;
    }
    const current = config.sort();
    const nextDirection: 'asc' | 'desc' =
      current.field === key && current.direction === 'asc' ? 'desc' : 'asc';
    config.sort.set({ field: key, direction: nextDirection });
    config.pageIndex.set(0);
  }

  // Shift+Enter on a header, handled here so it does not depend on the
  // browser passing Shift on to the click it makes from the key.
  onHeaderSortKey(col: SignalListColumn<T>, ev: Event): void {
    if (!this.config().multiSort) return;
    ev.preventDefault();
    this.onHeaderSort(col, true);
  }

  sortableColumns(): SignalListColumn<T>[] {
    return this.config().columns.filter(c => c.sortField != null);
  }

  // Columns eligible for the text-filter dropdown. Returns columns whose
  // key (or header fallback) appears in config.filterColumns, preserving
  // the order the caller specified. Empty iff the caller didn't opt in or
  // listed keys that don't match any configured column.
  filterableColumns(): SignalListColumn<T>[] {
    const keys = this.config().filterColumns;
    if (!keys || keys.length === 0) return [];
    const byKey = new Map<string, SignalListColumn<T>>();
    for (const col of this.config().columns) byKey.set(this.columnKey(col), col);
    const out: SignalListColumn<T>[] = [];
    for (const k of keys) {
      const col = byKey.get(k);
      if (col) out.push(col);
    }
    return out;
  }

  showFilterFieldSelector(): boolean {
    return !!this.config().filterField && this.filterableColumns().length >= 2;
  }

  // Moving, hiding and resizing columns ----------------------------------

  private readonly view = computed<SignalListViewMode>(() => this.config().viewMode?.() ?? 'table');
  // Without columnState, only what needs no way back (see `wrap`) applies.
  private readonly columnLayout = computed<SignalListColumnLayout>(() => ({
    ...startLayout(this.config().columns, this.view() === 'card'),
    ...this.config().columnState?.()[this.view()],
  }));

  private readonly arrangedColumns = computed<readonly ArrangedColumn<T>[]>(() => {
    const { columnState, columns } = this.config();
    return columnState
      ? arrangeColumns(columns, this.columnLayout(), this.view() === 'card')
      : columns.map(col => ({ col, key: columnKey(col), role: 'data', shown: true, fixed: false }));
  });

  // The columns this view shows, in their order.
  protected readonly visibleColumns = computed(() => this.arrangedColumns().filter(c => c.shown).map(c => c.col));

  protected readonly showsStatistics = computed(() => !!this.config().statistics?.on());
  protected readonly statisticsColumns = computed<readonly SignalListShownColumn[]>(() => this.arrangedColumns()
    .filter(c => c.shown && !isControlColumn(c.col))
    .map(({ key, col }) => ({ key, header: col.header })));

  protected chooseStatistics(on: boolean): void {
    this.config().statistics?.choose(on);
    // From the top: how far the rows were scrolled says nothing here.
    const body = this.scrollBody()?.nativeElement;
    if (body) Object.assign(body, { scrollTop: 0, scrollLeft: 0 });
  }

  // For the Columns panel: those a person can change, hidden ones too.
  protected readonly panelColumns = computed<readonly SignalListPanelColumn[]>(() => this.arrangedColumns()
    .filter(c => c.role !== 'control')
    .map(({ key, col, shown, role, fixed }) => ({
      key, header: col.header, shown, title: role === 'title', fixed, full: this.pinned().full.includes(key), wrap: this.wraps(col), align: this.alignOf(col),
    })));

  // Said when a column changes (WCAG 4.1.3).
  protected readonly columnMessage = signal('');

  private changeColumns(change: SignalListColumnLayout, message: () => string): void {
    const view = this.view();
    this.config().columnState?.update(state => ({ ...state, [view]: { ...state[view], ...change } }));
    this.columnMessage.set(message());
  }

  private columnHeader(key: string): string {
    return this.panelColumns().find(c => c.key === key)?.header ?? key;
  }

  // The keys of the fixed columns, or of the others without the title: in
  // cards that is every other column.
  private columnGroup(fixed: boolean): string[] {
    return this.panelColumns().filter(c => c.fixed === fixed && (fixed || !c.title)).map(c => c.key);
  }

  private isFixed(key: string): boolean {
    return !!this.panelColumns().find(c => c.key === key)?.fixed;
  }

  // A column moves within its group; the title, first in its own, stays.
  protected dropColumn(key: string, target: string, after: boolean): void {
    const fixed = this.isFixed(key);
    const keys = dropIn(this.columnGroup(fixed), key, target, after);
    this.changeColumns(fixed ? { fixed: keys } : { order: keys }, () => {
      const columns = this.panelColumns();
      return `${this.columnHeader(key)} moved to column ${columns.findIndex(c => c.key === key) + 1} of ${columns.length}`;
    });
  }

  protected moveColumn(key: string, by: -1 | 1): void {
    const keys = this.columnGroup(this.isFixed(key));
    this.dropColumn(key, keys[keys.indexOf(key) + by], by > 0);
  }

  // Fixed, a column goes last in that group; released, first in the other.
  protected fixColumn(key: string, fixed: boolean): void {
    const group = this.columnGroup(true).filter(k => k !== key);
    const header = this.columnHeader(key);
    if (fixed) {
      this.changeColumns({ fixed: [...group, key] }, () => `${header} stays in view`);
    } else {
      const order = [key, ...this.columnGroup(false)];
      this.changeColumns({ fixed: group, order }, () => `${header} scrolls sideways`);
    }
  }

  protected showColumn(key: string, shown: boolean): void {
    const hidden = this.panelColumns().filter(c => (c.key === key ? !shown : !c.shown)).map(c => c.key);
    this.changeColumns({ hidden }, () => `${this.columnHeader(key)} ${shown ? 'shown' : 'hidden'}`);
  }

  private readonly wrapped = computed(() => new Set(this.columnLayout().wrap));

  protected wraps(col: SignalListColumn<T>): boolean {
    return this.wrapped().has(columnKey(col));
  }

  protected wrapColumn(key: string, wrap: boolean): void {
    const others = [...this.wrapped()].filter(k => k !== key);
    this.changeColumns({ wrap: wrap ? [...others, key] : others }, () => `${this.columnHeader(key)} ${wrap ? 'wraps' : 'is on one line'}`);
  }

  protected alignOf(col: SignalListColumn<T>): Required<SignalListColumnAlign> {
    return columnAlign(col, this.columnLayout().align);
  }

  // No message: the radio button itself says what is chosen.
  protected alignColumn(key: string, align: SignalListColumnAlign): void {
    const saved = this.columnLayout().align;
    this.changeColumns({ align: { ...saved, [key]: { ...saved?.[key], ...align } } }, () => '');
  }

  protected numericOf(col: SignalListColumn<T>): '' | 'version' | null {
    if (this.alignOf(col).content !== 'numeric') return null;
    return col.sorts?.includes('semver') ? 'version' : '';
  }

  protected contentAlign(col: SignalListColumn<T>): string {
    const { content, contentVertical } = this.alignOf(col);
    return `${ALIGN_CLASS[content]} ${VERTICAL_CLASS[contentVertical]}`;
  }

  protected headingAlign(col: SignalListColumn<T>): string {
    const { header, headerVertical } = this.alignOf(col);
    return `${ALIGN_CLASS[header]} ${VERTICAL_CLASS[headerVertical]}`;
  }

  protected readonly selfClass = SELF_CLASS;

  protected resetColumns(both: boolean): void {
    const view = this.view();
    this.config().columnState?.update(({ [view]: _reset, ...other }) => (both ? {} : other));
    this.columnMessage.set(both ? 'Table and card columns reset' : `${view === 'table' ? 'Table' : 'Card'} columns reset`);
  }

  // Touch scrolls the table; the panel moves columns there.
  protected dragHeader(ev: PointerEvent, col: SignalListColumn<T>): void {
    if (!this.config().columnState || isControlColumn(col) || this.isTitleColumn(col) || ev.pointerType === 'touch') return;
    const key = columnKey(col);
    startDrag(ev, {
      key,
      text: col.header,
      axis: 'x',
      items: () => this.headerCells().filter(th => th.matches(':not([data-title]):not([data-control])') && this.isFixed(th.dataset['key']!) === this.isFixed(key)),
      scroller: this.scrollBody()?.nativeElement,
      drop: (target, after) => this.dropColumn(key, target, after),
    });
  }

  protected isControl(col: SignalListColumn<T>): boolean {
    return isControlColumn(col);
  }

  // Widths: as the list gives them until the first resize, which gives every
  // column shown its width of that moment, in pixels. From then on a wider
  // column pushes the others along.
  private readonly draftWidths = signal<Readonly<Record<string, number>> | null>(null);
  protected readonly columnWidths = computed(() => this.draftWidths() ?? this.columnLayout().widths ?? null);

  protected columnWidth(col: SignalListColumn<T>): string | null {
    const widths = this.columnWidths();
    if (!widths) return col.widthHint ?? null;
    const width = widths[columnKey(col)];
    return width ? `${width}px` : col.widthHint ?? COLUMN_WIDTH;
  }

  protected readonly tableWidth = computed(() => {
    const widths = this.columnWidths();
    if (!widths) return null;
    const cols = this.visibleColumns().filter(c => c.kind !== 'favorite' && c.kind !== 'actions');
    const pixels = cols.reduce((sum, c) => sum + (widths[columnKey(c)] ?? 0), 0);
    const others = cols.filter(c => !widths[columnKey(c)]).map(c => c.widthHint ?? COLUMN_WIDTH);
    const controls = this.favoriteColumn() || this.actionsColumn() ? [CONTROLS_WIDTH] : [];
    return `calc(${[...controls, `${pixels}px`, ...others].join(' + ')})`;
  });

  private headerCells(): HTMLElement[] {
    return Array.from(this.host.nativeElement.querySelectorAll<HTMLElement>('thead th[data-key]'));
  }

  private measuredWidths(): Record<string, number> {
    return {
      ...this.columnLayout().widths,
      ...Object.fromEntries(this.headerCells().map(th => [th.dataset['key']!, Math.round(th.getBoundingClientRect().width)])),
    };
  }

  private saveWidths(key: string, widths: Record<string, number>): void {
    this.changeColumns({ widths }, () => `${this.columnHeader(key)} is ${widths[key]} pixels wide`);
  }

  protected resizeColumn(key: string, by: number): void {
    const widths = this.measuredWidths();
    this.saveWidths(key, { ...widths, [key]: Math.max(MIN_WIDTH, widths[key] + by) });
  }

  // As wide as its widest text: the browser is asked, by laying the table
  // out for a moment, within this call, with that column free.
  protected fitColumn(key: string): void {
    const widths = this.measuredWidths();
    const cells = this.headerCells();
    const cell = cells.find(th => th.dataset['key'] === key);
    const table = cell?.closest('table');
    const scroller = this.scrollBody()?.nativeElement;
    if (!cell || !table || !scroller) return;
    const col = table.querySelector<HTMLElement>(`col[data-key="${CSS.escape(key)}"]`);
    const foot = table.querySelector<HTMLElement>('tfoot');
    const { scrollLeft, scrollTop } = scroller;
    const before = { table: table.style.cssText, col: col?.style.cssText ?? '', foot: foot?.style.cssText ?? '', cell: cell.style.cssText };
    Object.assign(table.style, { tableLayout: 'auto', width: 'max-content', minWidth: '0' });
    if (col) col.style.width = 'auto';
    // A wrapped column has a least width.
    cell.style.minWidth = '';
    // Its heading can go on below, down to its longest word.
    const heading = this.wrapped().has(key) ? cell.querySelector<HTMLElement>('[data-heading]') : null;
    if (heading) heading.style.width = 'min-content';
    // The totals name what they cover, which is longer than any value.
    if (foot) foot.style.display = 'none';
    this.alignNumbers(false);
    const width = Math.ceil(cell.getBoundingClientRect().width);
    table.style.cssText = before.table;
    if (col) col.style.cssText = before.col;
    if (foot) foot.style.cssText = before.foot;
    cell.style.cssText = before.cell;
    if (heading) heading.style.width = '';
    Object.assign(scroller, { scrollLeft, scrollTop });
    this.saveWidths(key, { ...widths, [key]: Math.max(MIN_WIDTH, width) });
  }

  protected startResize(ev: PointerEvent, key: string): void {
    // The header under the edge must not start to move.
    ev.stopPropagation();
    if (ev.button !== 0) return;
    ev.preventDefault();
    const startX = ev.clientX;
    const widths = this.measuredWidths();
    document.body.classList.add(...RESIZE_CURSOR);
    followPointer(
      e => this.draftWidths.set({ ...widths, [key]: Math.max(MIN_WIDTH, Math.round(widths[key] + e.clientX - startX)) }),
      kept => {
        document.body.classList.remove(...RESIZE_CURSOR);
        const draft = this.draftWidths();
        this.draftWidths.set(null);
        if (kept && draft && draft[key] !== widths[key]) this.saveWidths(key, draft);
      },
    );
  }

  // What stays in view while the table scrolls sideways: up to half of it.
  // What gets focus scrolls clear of its width (WCAG 2.4.11).
  protected readonly pinned = signal<PinnedColumns>(NOTHING_PINNED, { equal: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  // On a narrow window even one would leave the rest no room.
  protected readonly isNarrow = signal(false);

  private measurePinned(room: number): PinnedColumns {
    const columns = new Map(this.arrangedColumns().map(c => [c.key, c]));
    return pinColumns(this.headerCells().flatMap(th => {
      const col = columns.get(th.dataset['key']!);
      return col && col.role !== 'control' ? [{ key: col.key, width: th.getBoundingClientRect().width, fixed: col.fixed }] : [];
    }), room);
  }

  protected pinClass(col: SignalListColumn<T>): string {
    const { left, last } = this.pinned();
    const key = columnKey(col);
    if (!(key in left)) return '';
    return ` sticky z-[1]${key === last ? ' shadow-[inset_-2px_0_0_var(--content-border)]' : ''}`;
  }

  // Beside a header with keyboard focus: that the Columns button does by
  // keyboard what a mouse does on the header itself.
  protected readonly hintId = `signal-list-hint-${nextListId++}`;
  protected readonly columnHint = signal<ColumnHint | null>(null);

  protected columnHintText(title: boolean): string {
    return `The Columns button can ${title ? '' : 'move, '}hide, freeze, wrap, align or size this column.`;
  }

  protected showColumnHint(ev: Event, col: SignalListColumn<T>): void {
    const button = ev.target as HTMLElement;
    if (!this.config().columnState || !button.matches(':focus-visible')) return;
    this.columnHint.set(this.placeHint(this.columnHintText(this.isTitleColumn(col)), button));
  }

  private placeHint(text: string, button: HTMLElement): ColumnHint {
    const { bottom, left } = button.getBoundingClientRect();
    return { text, button, top: bottom + 8, left: Math.max(16, Math.min(left, window.innerWidth - 276)) };
  }

  // Returns the first column configured as kind === 'favorite'; the
  // card-body uses this to attach the star to the Name row so the
  // favorite column doesn't render as a label:value detail line.
  favoriteColumn(): SignalListColumn<T> | null {
    return this.config().columns.find(c => c.kind === 'favorite' && !!c.favorite) ?? null;
  }

  // Returns the first column configured as kind === 'actions'; the
  // card-body uses this to attach the kebab to the Name row so the
  // column doesn't render as a label:value detail line.
  actionsColumn(): SignalListColumn<T> | null {
    return this.config().columns.find(c => c.kind === 'actions' && !!c.actions) ?? null;
  }

  // Returns the first non-control column; the card header renders it as the
  // title. Skips checkbox/favorite/actions/radio so a list that puts a
  // leading selection column first (e.g. routes) still gets a real title
  // instead of a blank one, and its checkbox moves to the header cluster.
  titleColumn(): SignalListColumn<T> | null {
    return this.config().columns.find(c => !isControlColumn(c)) ?? null;
  }

  // Keyboard groups: each row or card is one group. After its last stop a
  // choice moves on to the next one or back to the top of this one, and
  // the last offers the first instead (rules 4–6 of the keyboard access
  // plan). Only when the page shows more than one row.
  protected readonly rowChoice = computed(() => this.config().rowGroups !== false && this.config().pagedItems().length > 1);
  protected readonly itemName = computed(() => this.config().itemName ?? 'item');

  // The table cell that ends a row: the last data column (the favorite and
  // actions columns sit in the leading cell).
  isLastDataColumn(col: SignalListColumn<T>): boolean {
    const last = this.visibleColumns().filter(c => c.kind !== 'favorite' && c.kind !== 'actions').at(-1);
    return !!last && columnKey(last) === columnKey(col);
  }

  // The cell of the totals row that has its label: the title's, or that of
  // the first column shown while the title is hidden, beside its own total.
  protected readonly totalsLabelKey = computed(() => {
    const cols = this.visibleColumns().filter(c => !isControlColumn(c));
    const col = cols.find(c => this.isTitleColumn(c)) ?? cols[0];
    return col && columnKey(col);
  });

  /** The totals as one line, for card view; empty in the table, which has a row for them. */
  protected readonly totalsLine = computed(() => {
    const config = this.config();
    const totals = config.totals?.();
    if (!totals || this.showsStatistics() || config.viewMode?.() !== 'card' || config.totalFilteredResults() === 0) return '';
    const values = this.visibleColumns().flatMap(col => {
      const value = totals.values[this.columnKey(col)];
      return value === undefined || this.isTitleColumn(col) ? [] : [`${col.header} ${value}`];
    });
    return `${totals.label}: ${values.join(', ')}`;
  });

  rowName(row: T | undefined): string {
    if (row === undefined) return '';
    return this.config().rowName?.(row) ?? this.titleColumn()?.render(row) ?? '';
  }

  // Focus the index-th row or card on this page (see focusGroup).
  focusRow(index: number): void {
    focusGroup(this.host.nativeElement.querySelectorAll<HTMLElement>('[data-row-group]')[index]);
  }

  // True when `col` is the card's title column. Compared by identity (key,
  // falling back to header) rather than object reference so it holds even if
  // the consumer rebuilds its column array between change-detection reads.
  isTitleColumn(col: SignalListColumn<T>): boolean {
    const tc = this.titleColumn();
    return !!tc && columnKey(tc) === columnKey(col);
  }

  // Bulk-action bar helpers --------------------------------------------

  // Returns the first column configured as kind === 'checkbox'; the
  // bulk-action bar reads its selectedKeys signal to drive count and
  // pass-through to action handlers.
  checkboxColumn(): SignalListColumn<T> | null {
    return this.config().columns.find(c => c.kind === 'checkbox' && !!c.checkbox) ?? null;
  }

  // Number of rows currently selected via the checkbox column. 0 when no
  // checkbox column is configured.
  selectedCount(): number {
    return this.checkboxColumn()?.checkbox?.selectedKeys().size ?? 0;
  }

  // True when the bulk-action bar should render: bulkActions is non-empty,
  // a checkbox column exists, and at least one row is selected.
  showBulkBar(): boolean {
    const acts = this.config().bulkActions;
    if (!acts || acts.length === 0) return false;
    return this.selectedCount() > 0;
  }

  // Clears the checkbox column's selection. Used by the "Clear" button in
  // the bulk-action bar and is the recommended path for consumers to call
  // after a bulk action completes (delete-style actions especially).
  // The bar goes away with the selection; focus in it moves to the first
  // selection checkbox (Select all when shown) rather than the page body.
  clearBulkSelection(): void {
    const host = this.host.nativeElement;
    if (host.querySelector('[data-test="bulk-action-bar"]')?.contains(document.activeElement)) {
      host.querySelector<HTMLElement>('[data-test="select-all"], [data-test="row-checkbox"], [data-test="card-select-checkbox"]')?.focus();
    }
    const col = this.checkboxColumn();
    col?.checkbox?.selectedKeys.set(new Set());
  }

  bulkActionOff(act: SignalListBulkAction<T>): boolean {
    return !!act.disabled?.() || !!this.config().bulkRunning?.();
  }

  // Invokes a bulk action, passing the current selection snapshot. Errors
  // from the handler are caught and logged — the bar stays open so the
  // user can retry or clear manually. Selection is NOT auto-cleared; the
  // consumer decides whether the action invalidates the selection (delete:
  // yes; mark-favorite: no).
  async invokeBulkAction(act: SignalListBulkAction<T>): Promise<void> {
    if (this.bulkActionOff(act)) return;
    const col = this.checkboxColumn();
    const keys = col?.checkbox?.selectedKeys() ?? new Set<string>();
    if (keys.size === 0) return;
    try {
      await act.run(keys);
    } catch (err) {
      console.error(`Bulk action "${act.label}" failed:`, err);
    }
  }

  // Resolves the row-level link target — used to make the whole card /
  // table row clickable, mirroring the "name" link. Picks the first
  // column declared as kind === 'link' and asks it for the row's target.
  // Returns null when no link column exists or the column returns null
  // for this row (lookup still pending, permission denied, etc.) — the
  // template then renders the row as non-clickable.
  rowLink(row: T): readonly (string | number)[] | null {
    const col = this.config().columns.find(c => c.kind === 'link' && !!c.link);
    return col?.link?.(row) ?? null;
  }

  // Mirrors rowLink for the optional query-params accessor on the same
  // link column. Returned alongside the [routerLink] so the row-level
  // clickable area carries the same query hint as the name cell's
  // <a [routerLink] [queryParams]>.
  rowLinkQueryParams(row: T): Record<string, string | number> | null {
    const col = this.config().columns.find(c => c.kind === 'link' && !!c.link);
    return col?.linkQueryParams?.(row) ?? null;
  }

  // Row key whose kebab menu is currently open. null = no menu open.
  // Clicking a kebab sets this to the row's key; clicking it again or
  // anywhere outside an open menu clears it.
  readonly openActionsRowKey: WritableSignal<string | null> = signal(null);

  toggleRowActions(row: T, ev: Event): void {
    ev.stopPropagation();
    const key = this.config().getRowKey(row);
    const willOpen = this.openActionsRowKey() !== key;
    this.openActionsRowKey.update(curr => (curr === key ? null : key));
    if (willOpen) {
      // After the menu's DOM lands, scroll it into view. Rows near the
      // bottom of a scrollable container would otherwise drop the menu
      // below the fold (it's `position: absolute top-full`).
      const btn = ev.currentTarget as HTMLElement | null;
      setTimeout(() => {
        const menu = btn?.parentElement?.querySelector('[data-test="row-actions-menu"]') as HTMLElement | null;
        menu?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
      }, 0);
    }
  }

  invokeAction(act: SignalListRowAction<T>, row: T, ev: Event): void {
    ev.stopPropagation();
    if (act.disabled) return;
    // Focus goes back to the kebab before the menu closes: a dialog the
    // action opens returns focus, when it closes, to what had focus when it
    // opened, and the pressed menu item is gone by then (focus would fall to
    // the page body).
    this.host.nativeElement.querySelector<HTMLElement>('[data-test="row-actions"][aria-expanded="true"]')?.focus();
    this.openActionsRowKey.set(null);
    void act.invoke(row);
  }

  // Any click that bubbles up to the document and isn't inside an
  // open menu or on a kebab button closes the menu. Per-menu/kebab
  // handlers already stopPropagation so clicks on them never reach
  // here. Cheap enough to run always — no-op when no menu is open.
  // The only document:click listener: Angular keeps one handler per host
  // event, so the checklist popup's click-away runs from here too.
  @HostListener('document:click', ['$event'])
  onDocumentClickForActions(ev: MouseEvent): void {
    if (this.openActionsRowKey() !== null) {
      this.openActionsRowKey.set(null);
    }
    this.onDocumentClickForMultiPopup(ev);
  }

  // Escape closes the open actions popup and puts focus back on the kebab
  // that opened it, as a show/hide button's popup does. It is
  // handled on the host while focus is inside the list (on the kebab or an
  // item in the menu) and stopped there: dialogs and the side panel close on
  // any Escape that reaches the document, and one press should only close
  // the innermost popup. The document listener covers focus being nowhere
  // (Safari does not focus a clicked button). No-op when no menu is open, so
  // Escape still reaches whatever else wants it.
  @HostListener('keydown.escape', ['$event'])
  @HostListener('document:keydown.escape', ['$event'])
  onEscapeForActions(ev: Event): void {
    if (this.openActionsRowKey() === null) return;
    ev.stopPropagation();
    const kebab = this.host.nativeElement.querySelector<HTMLElement>('[data-test="row-actions"][aria-expanded="true"]');
    this.openActionsRowKey.set(null);
    kebab?.focus();
  }

  isFavorite(col: SignalListColumn<T>, row: T): boolean {
    return !!col.favorite && col.favorite.keys().has(this.config().getRowKey(row));
  }

  onToggleFavorite(col: SignalListColumn<T>, row: T, ev: Event): void {
    ev.stopPropagation();
    col.favorite?.toggle(row);
  }

  // Radio-select helpers -----------------------------------------------

  isRadioSelected(col: SignalListColumn<T>, row: T): boolean {
    return !!col.radio && col.radio.selectedKey() === this.config().getRowKey(row);
  }

  isRadioDisabled(col: SignalListColumn<T>, row: T): boolean {
    return !!col.radio?.isDisabled && col.radio.isDisabled(row);
  }

  onSelectRadio(col: SignalListColumn<T>, row: T, ev: Event): void {
    ev.stopPropagation();
    if (!col.radio || this.isRadioDisabled(col, row)) return;
    col.radio.selectedKey.set(this.config().getRowKey(row));
  }

  // Checkbox-select helpers --------------------------------------------

  isCheckboxSelected(col: SignalListColumn<T>, row: T): boolean {
    return !!col.checkbox && col.checkbox.selectedKeys().has(this.config().getRowKey(row));
  }

  isCheckboxDisabled(col: SignalListColumn<T>, row: T): boolean {
    return !!col.checkbox?.isDisabled && col.checkbox.isDisabled(row);
  }

  onToggleCheckbox(col: SignalListColumn<T>, row: T, ev: Event): void {
    ev.stopPropagation();
    if (!col.checkbox || this.isCheckboxDisabled(col, row)) return;
    const key = this.config().getRowKey(row);
    const next = new Set(col.checkbox.selectedKeys());
    let nowSelected: boolean;
    if (next.has(key)) {
      next.delete(key);
      nowSelected = false;
    } else {
      next.add(key);
      nowSelected = true;
    }
    col.checkbox.selectedKeys.set(next);
    col.checkbox.onToggle?.(row, nowSelected);
  }

  // Select-all header (tri-state) — restores v4.9.2 TableHeaderSelectComponent.
  // selectedCount defaults to selectedKeys().size when the binding doesn't
  // supply one (selection lives outside selectedKeys, e.g. a `_selected` flag).
  private selectAllCounts(col: SignalListColumn<T>): { selected: number; count: number } | null {
    const sa = col.checkbox?.selectAll;
    if (!sa) return null;
    const count = sa.selectableCount();
    const selected = sa.selectedCount ? sa.selectedCount() : (col.checkbox?.selectedKeys().size ?? 0);
    return { selected, count };
  }

  selectAllChecked(col: SignalListColumn<T>): boolean {
    const c = this.selectAllCounts(col);
    return !!c && c.count > 0 && c.selected >= c.count;
  }

  selectAllIndeterminate(col: SignalListColumn<T>): boolean {
    const c = this.selectAllCounts(col);
    return !!c && c.selected > 0 && c.selected < c.count;
  }

  selectAllDisabled(col: SignalListColumn<T>): boolean {
    return !!col.checkbox?.selectAll?.isDisabled?.();
  }

  onToggleSelectAll(col: SignalListColumn<T>, ev: Event): void {
    ev.stopPropagation();
    if (this.selectAllDisabled(col)) return;
    col.checkbox?.selectAll?.onToggle();
  }

  // Cell-template helpers ----------------------------------------------

  cellTemplateFor(col: SignalListColumn<T>): TemplateRef<{ $implicit: T; row: T }> | undefined {
    const cellTemplates = this.cellTemplates();
    if (col.kind !== 'template' || !col.templateName || !cellTemplates) return undefined;
    return cellTemplates.find(d => d.name() === col.templateName)?.template;
  }

  // Per-row state (RowState) -------------------------------------------
  // Reserved name for a fully-custom message body projected via
  // `<ng-template appSignalListCell="__rowMessage" let-row>`.
  private static readonly ROW_MESSAGE_TEMPLATE = '__rowMessage';

  // Current state for a row, or null when no rowState provider is configured
  // (or it returns null for this row). Reading the returned signal here
  // registers this view's dependency on it — zoneless re-renders the row
  // when the consumer mutates its state signal.
  rowStateOf(row: T): SignalListRowState | null {
    return this.config().rowState?.(row)?.() ?? null;
  }

  // Data rows stay neutral surfaces — severity colors belong to the message
  // strip only (tinting a whole data row fights the theme). Rows keep the
  // functional treatments: highlight, and dim/non-interactive for
  // blocked/deleting/disabled (cf. v4.9.2 table-row).
  rowStateRowClass(row: T): string {
    const s = this.rowStateOf(row);
    if (!s) return '';
    const dim = (s.blocked || s.deleting || s.disabled) ? ' opacity-60 pointer-events-none' : '';
    if (s.highlighted) return 'bg-accent/5' + dim;
    return dim.trim();
  }

  // Tailwind tint for the row's message strip, by severity precedence
  // error → warning → info.
  rowStateMessageClass(row: T): string {
    const s = this.rowStateOf(row);
    if (!s) return '';
    const dim = (s.blocked || s.deleting || s.disabled) ? ' opacity-60 pointer-events-none' : '';
    if (s.error)   return 'bg-danger-50 dark:bg-danger-900/30 border-l-2 border-danger-300 dark:border-danger-700' + dim;
    if (s.warning) return 'bg-warning-50 dark:bg-warning-900/30 border-l-2 border-warning-300 dark:border-warning-700' + dim;
    if (s.info)    return 'bg-info-50 dark:bg-info-900/30 border-l-2 border-info-300 dark:border-info-700' + dim;
    return dim.trim();
  }

  // Blocked/deleting rows suppress navigation (cf. legacy non-interactive rows).
  rowStateBlocksNav(row: T): boolean {
    const s = this.rowStateOf(row);
    return !!s && (!!s.blocked || !!s.deleting);
  }

  // True while a row is mid-delete — renders the "Deleting" indeterminate bar.
  rowStateDeleting(row: T): boolean {
    return !!this.rowStateOf(row)?.deleting;
  }

  // True while a row has a non-delete operation in flight — renders a spinner.
  rowStateBusy(row: T): boolean {
    const s = this.rowStateOf(row);
    return !!s && !!s.busy && !s.deleting;
  }

  // True when a row has a non-empty message to render in a sub-row.
  hasRowMessage(row: T): boolean {
    const m = this.rowStateOf(row)?.message;
    if (!m) return false;
    return typeof m === 'string' ? m.length > 0 : m.length > 0;
  }

  // Leading icon for the message sub-row: warning glyph for error/warning,
  // info glyph otherwise. Mirrors the legacy table-row treatment.
  rowMessageIcon(row: T): 'warning' | 'info' {
    const s = this.rowStateOf(row);
    return s && (s.error || s.warning) ? 'warning' : 'info';
  }

  // Text color for the message icon, matching severity.
  rowMessageIconClass(row: T): string {
    const s = this.rowStateOf(row);
    if (s?.error)   return 'text-danger';
    if (s?.warning) return 'text-warning';
    return 'text-info';
  }

  // Normalize string | segments into a segment array for uniform rendering.
  rowMessageSegments(row: T): readonly SignalListMessageSegment[] {
    const m = this.rowStateOf(row)?.message;
    if (!m) return [];
    return typeof m === 'string' ? [{ text: m }] : m;
  }

  // The projected `__rowMessage` template, if the host supplied one.
  rowMessageTemplate(): TemplateRef<{ $implicit: T; row: T }> | undefined {
    return this.cellTemplates()?.find(d => d.name() === SignalListComponent.ROW_MESSAGE_TEMPLATE)?.template;
  }

  // Per-segment text classes: bold emphasis + optional tone color.
  segmentClass(seg: SignalListMessageSegment): string {
    const weight = seg.bold ? 'font-semibold ' : '';
    switch (seg.tone) {
      case 'success': return weight + 'text-success';
      case 'warning': return weight + 'text-warning';
      case 'danger':  return weight + 'text-danger';
      case 'neutral': return weight + 'text-content-muted';
      default:        return weight.trim();
    }
  }

  // colspan for the message sub-row: data columns (excluding the
  // favorite/actions columns, which collapse into one leading control cell)
  // plus 1 when that leading control cell is present.
  totalColumnCount(): number {
    const dataCols = this.visibleColumns().filter(c => c.kind !== 'favorite' && c.kind !== 'actions').length;
    const leading = (this.favoriteColumn() || this.actionsColumn()) ? 1 : 0;
    return dataCols + leading;
  }

  // Compound-cell overflow ---------------------------------------------

  // Set of `${rowKey}::${columnKey}` entries currently in the expanded
  // state. Keyed per (row, column) so two compound columns on the same
  // row (e.g. Org Roles + Space Roles on the cf users page) expand and
  // collapse independently — keying by row alone would surprise users
  // who clicked "…and N more spaces" and saw orgs expand too. Survives
  // re-renders because the signal lives on the component instance, but
  // resets when the user navigates away (component teardown).
  readonly expandedCompoundCells: WritableSignal<ReadonlySet<string>> = signal(new Set<string>());

  // Internal — composes the (row, column) key used by expandedCompoundCells.
  private compoundCellKey(col: SignalListColumn<T>, row: T): string {
    return `${this.config().getRowKey(row)}::${this.columnKey(col)}`;
  }

  // True when the compound cell for (row, col) should render every segment
  // — either because the user expanded it OR because the segment count
  // doesn't exceed the column's maxVisible cap (no overflow to hide).
  // Always true when col.maxVisible is unset.
  isCompoundExpanded(col: SignalListColumn<T>, row: T): boolean {
    return this.expandedCompoundCells().has(this.compoundCellKey(col, row));
  }

  // Click handler for "…and N more" / "…show fewer" indicators. Toggles
  // the (row, column) entry in the expanded set. stopPropagation so the
  // click doesn't bubble to row-level selection (and doesn't close any
  // open kebab menus, which is the document:click handler's job).
  toggleCompoundExpanded(col: SignalListColumn<T>, row: T, ev: Event): void {
    ev.stopPropagation();
    const key = this.compoundCellKey(col, row);
    this.expandedCompoundCells.update(curr => {
      const next = new Set(curr);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  // Returns the segments to render for the cell, respecting maxVisible
  // and the per-cell expanded state. When the cap applies and the cell
  // is collapsed, returns a slice of the first `maxVisible`; otherwise
  // returns the full list. Centralises the slicing so the template
  // doesn't have to call .compound(row) twice (filter then count).
  visibleCompoundSegments(col: SignalListColumn<T>, row: T): readonly SignalListCompoundSegment[] {
    const all = col.compound!(row);
    const cap = col.maxVisible;
    if (cap == null || all.length <= cap || this.isCompoundExpanded(col, row)) {
      return all;
    }
    return all.slice(0, cap);
  }

  // Number of segments hidden by the maxVisible cap when the cell is
  // collapsed. Returns 0 when the cell renders fully (either no cap, no
  // overflow, or expanded) — the template uses this as a guard to skip
  // the "…and N more" affordance when there's nothing to hide.
  hiddenCompoundCount(col: SignalListColumn<T>, row: T): number {
    const cap = col.maxVisible;
    if (cap == null) return 0;
    if (this.isCompoundExpanded(col, row)) return 0;
    const total = col.compound!(row).length;
    return total > cap ? total - cap : 0;
  }

  // Caller-supplied or default phrasing for the "…and N more" affordance.
  // Default uses the ellipsis-prefixed form so it reads as a continuation
  // of the visible segments rather than a standalone label.
  collapsedLabelFor(col: SignalListColumn<T>, hidden: number): string {
    if (col.collapsedLabel) return col.collapsedLabel(hidden);
    return `…and ${hidden} more`;
  }

  onFilterFieldChange(field: string): void {
    const config = this.config();
    config.filterField?.set(field);
    config.pageIndex.set(0);
    this.multiPopupOpen.set(false);
  }

  // Popup-open state for the checklist-style filter input (see
  // SignalListMultiFilter). Only one checklist field can be active at a
  // time — filterField() names a single column — so a single boolean
  // suffices rather than one open-flag per configured field.
  readonly multiPopupOpen = signal(false);

  // Close and Escape: the popup goes away with the focused control in it,
  // so focus goes back to the button that opened it.
  closePopup(): void {
    const wrap = this.host.nativeElement.querySelector('[data-test="multi-filter-wrap"], [data-test="range-filter-wrap"]');
    const hadFocus = wrap?.contains(document.activeElement);
    this.multiPopupOpen.set(false);
    if (hadFocus) {
      wrap!.querySelector<HTMLElement>('[data-test="multi-filter-toggle"], [data-test="range-filter-toggle"]')?.focus();
    }
  }

  // The filterMultis entry whose field matches the active filterField(),
  // or undefined when the current field uses the plain text input.
  activeMulti(): SignalListMultiFilter | undefined {
    const config = this.config();
    const field = config.filterField?.();
    return config.filterMultis?.find(m => m.field === field);
  }

  // The filterRanges entry whose field matches the active filterField().
  // Same single-active-field contract as activeMulti — the two popups
  // can never be live simultaneously, so they share multiPopupOpen.
  activeRange(): SignalListRangeFilter | undefined {
    const config = this.config();
    const field = config.filterField?.();
    return config.filterRanges?.find(r => r.field === field);
  }

  // Single source of truth for a range filter's bound mode: number-domain
  // filters are always absolute, date-domain ones follow the stored mode.
  // Every relative-vs-absolute decision (labels, summary, input types)
  // routes through here.
  private rangeMode(fr: SignalListRangeFilter): SignalListRangeBoundMode {
    return fr.valueType === 'date' ? (fr.selected()?.mode ?? 'date') : 'date';
  }

  rangeSummary(fr: SignalListRangeFilter): string {
    const sel = fr.selected();
    if (sel === null) return 'Any';
    const mode = this.rangeMode(fr);
    if (mode !== 'date') {
      const relUnit = mode === 'businessDays' ? 'business days' : 'days';
      const n = sel.a || '…';
      switch (sel.op) {
        case 'lt': return `older than ${n} ${relUnit}`;
        case 'lte': return `at least ${n} ${relUnit} old`;
        case 'gt': return `newer than ${n} ${relUnit}`;
        case 'gte': return `within ${n} ${relUnit}`;
        case 'between': return `${n} – ${sel.b || '…'} ${relUnit} ago`;
      }
    }
    const unit = fr.unit ? ` ${fr.unit}` : '';
    const sym: Record<string, string> = { lt: '<', lte: '≤', gt: '>', gte: '≥' };
    if (sel.op === 'between') return `${sel.a || '…'}${unit} – ${sel.b || '…'}${unit}`;
    return `${sym[sel.op]} ${sel.a || '…'}${unit}`;
  }

  // Op wording tracks the bound mode: absolute dates read as positions on a
  // calendar ("before"), relative counts read as ages ("older than").
  opLabel(fr: SignalListRangeFilter, op: SignalListRangeValue['op']): string {
    const labels: Record<SignalListRangeValue['op'], string> = this.isRelativeRange(fr)
      ? { lt: 'older than', lte: 'at least', gt: 'newer than', gte: 'within', between: 'between' }
      : { lt: 'before', lte: 'on or before', gt: 'after', gte: 'on or after', between: 'between' };
    return labels[op];
  }

  // The calendar day a relative bound currently resolves to, formatted for
  // the popup ("Fri, Aug 7, 2026"), or null when the bound is absolute or
  // not yet parsable. Shown next to the holiday warning so the user can
  // verify the date and bump the holiday count if it lands on one.
  resolvedDayLabel(fr: SignalListRangeFilter, bound: 'a' | 'b'): string | null {
    const sel = fr.selected();
    if (sel === null || fr.valueType !== 'date') return null;
    const day = resolveRelativeDay(sel, bound);
    if (day === null) return null;
    return day.toLocaleDateString(undefined, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' });
  }

  isRelativeRange(fr: SignalListRangeFilter): boolean {
    return this.rangeMode(fr) !== 'date';
  }

  // Thursday-first so every real-world weekend reads as a consecutive run:
  // Thu–Fri (Iran, Afghanistan), Fri–Sat (much of MENA), Sat–Sun (most of
  // the world), and the single-day conventions all sit in the head of the
  // row with nothing wrapping (Sun-first split the default Sat+Sun weekend
  // across the row's two far ends). Values stay getDay() numbers.
  readonly weekdayToggles = [
    { value: 4, label: 'Th' }, { value: 5, label: 'Fr' }, { value: 6, label: 'Sa' },
    { value: 0, label: 'Su' }, { value: 1, label: 'Mo' }, { value: 2, label: 'Tu' },
    { value: 3, label: 'We' },
  ];

  // Clear button in the checklist/range popups: resets THIS filter to its
  // neutral state and leaves the popup open, so the toggle summary flipping
  // to All/Any is the visible feedback. For a relative range this is the
  // one deliberate gesture that discards the stored configuration — the
  // implicit collapse rules in updateRange stay date-mode-only.
  clearPopupFilter(f: SignalListMultiFilter | SignalListRangeFilter): void {
    if (f.selected() === null) return;
    f.selected.set(null);
    this.config().pageIndex.set(0);
  }

  // Flips one weekday in the business-day working week. Routed through
  // updateRange so paging reset and storage rules stay in one place.
  // Removing the last working day is refused — a 7-day weekend would make
  // the walk unresolvable while the summary still reads as a constraint.
  toggleWorkingDay(fr: SignalListRangeFilter, day: number): void {
    const curr = fr.selected()?.workingDays ?? [];
    if (curr.includes(day) && curr.length === 1) return;
    const workingDays = curr.includes(day) ? curr.filter(d => d !== day) : [...curr, day];
    this.updateRange(fr, { workingDays });
  }

  // Merges a partial edit into the current range. Only collapses to null
  // when the edit touched a BOUND ('a' or 'b') and every bound is now
  // empty — an op-only change (e.g. picking "between" before typing any
  // date) must never collapse, or the template's between-branch gate
  // (`selected()?.op === 'between'`) would never see the op and the
  // second input/checkboxes could never render. Half-typed non-empty
  // ranges are stored as-is; hasActiveFilter() and the row predicate both
  // treat an incomplete bound as inert rather than as "no constraint", so
  // a stray non-null selected() here can't blank the list or the Clear
  // button under the user's cursor mid-edit.
  updateRange(fr: SignalListRangeFilter, patch: Partial<SignalListRangeValue>): void {
    const curr = fr.selected() ?? { op: 'gte' as const, a: '' };
    let next: SignalListRangeValue = { ...curr, ...patch };
    // A mode switch clears the bounds — `a`/`b` change meaning between a
    // date string and a day count, so carrying one across modes would store
    // garbage. The op and any chosen working week survive; businessDays
    // seeds Mon–Fri on first entry so the toggles have a sane start.
    if (patch.mode !== undefined && patch.mode !== (curr.mode ?? 'date')) {
      next = { ...next, a: '', b: undefined };
      if (patch.mode === 'businessDays' && next.workingDays === undefined) {
        next = { ...next, workingDays: [1, 2, 3, 4, 5] };
      }
    }
    if (patch.holidayCount !== undefined) {
      const n = Math.floor(Number(patch.holidayCount));
      next = { ...next, holidayCount: Number.isFinite(n) && n > 0 ? n : 0 };
    }
    const touchedBound = 'a' in patch || 'b' in patch;
    const allBoundsEmpty = next.a === '' && !next.b;
    // Collapse-to-null is a date-mode rule only: a relative range carries
    // configuration beyond its bounds (mode, working week, holiday count)
    // that emptying a count input to retype it must not destroy. An empty
    // relative range is simply inert; Clear remains the real reset.
    const collapse = touchedBound && allBoundsEmpty && (next.mode ?? 'date') === 'date';
    fr.selected.set(collapse ? null : next);
    this.config().pageIndex.set(0);
  }

  // Button label for the checklist popup: "All (n)" when every option is
  // implicitly or explicitly selected, the bare value for a single pick,
  // "x of y selected" for a partial pick, and a "showing all" note when
  // the user has explicitly unchecked everything (see toggleMultiOption
  // for why that's kept distinct from null rather than collapsed to it).
  multiSummary(fm: SignalListMultiFilter): string {
    const sel = fm.selected();
    const total = fm.options().length;
    if (sel === null || sel.length === total) return `All (${total})`;
    if (sel.length === 0) return 'None — showing all';
    if (sel.length === 1) return sel[0];
    return `${sel.length} of ${total} selected`;
  }

  // Closes the checklist popup on any click outside its wrapper — the
  // same "click away" pattern as the row-actions kebab menu, keyed off
  // the multi-filter-wrap data-test hook so it works uniformly across
  // every consumer without a template ref. Called from
  // onDocumentClickForActions, the list's one document:click listener.
  onDocumentClickForMultiPopup(event: Event): void {
    if (!this.multiPopupOpen()) return;
    const target = event.target as HTMLElement | null;
    if (target && !target.closest('[data-test="multi-filter-wrap"], [data-test="range-filter-wrap"]')) {
      this.multiPopupOpen.set(false);
    }
  }

  // selected === null (or, degenerately, an explicit list containing
  // every option) reads as "all" — every checkbox renders checked
  // without the caller having to populate a full option list up front.
  multiChecked(fm: SignalListMultiFilter, name: string): boolean {
    const sel = fm.selected();
    return sel === null || sel.includes(name);
  }

  // Checking every option back on collapses the selection to null
  // (matching multiChecked's "all == every option" read) rather than
  // leaving an explicit full list around, so `selected === null` stays
  // the one canonical "no constraint" state for predicates to check.
  // Unchecking the LAST option is deliberately NOT collapsed to null —
  // it's preserved as [] so the popup can render its "showing all" note;
  // silently reverting to null there would hide that the user just
  // cleared every box, and a filter that quietly shows everything after
  // an all-uncheck reads as a bug.
  toggleMultiOption(fm: SignalListMultiFilter, name: string): void {
    const all = fm.options();
    const curr = fm.selected() ?? all;
    const next = curr.includes(name) ? curr.filter(n => n !== name) : [...curr, name];
    fm.selected.set(next.length === all.length ? null : next);
    this.config().pageIndex.set(0);
  }

  // Page position saved when the user starts typing a filter, restored
  // when they erase it — filtering is a detour, not a destination.
  private prefilterPageIndex: number | null = null;

  // Text-filter input. Entering or changing the filter redefines the
  // result set, so the pager goes to page 1 (staying mid-list would show
  // the filtered set's last page and hide matches that sort earlier,
  // #5670). Entering the filter from an empty box first saves the
  // unfiltered position; erasing the filter restores it, so a user who
  // filtered from page 2 lands back on page 2. The clamp in the data
  // layer covers a restored index that outlived a shrunken data set.
  onNameFilterChange(value: string): void {
    const previous = this.config().nameFilter!();
    if (previous === '' && value !== '') {
      this.prefilterPageIndex = this.config().pageIndex();
    }
    this.config().nameFilter!.set(value);
    if (value === '') {
      this.config().pageIndex.set(this.prefilterPageIndex ?? 0);
      this.prefilterPageIndex = null;
    } else {
      this.config().pageIndex.set(0);
    }
  }

  // Placeholder text for the text-filter input; tracks the active field
  // when the selector is shown so users see e.g. "Filter by CF/Org/Space".
  // Falls back to "Filter by Name" for the single-field case.
  filterPlaceholder(): string {
    if (!this.showFilterFieldSelector()) return 'Filter by Name';
    const header = this.filterFieldHeader();
    // A column shown as parts (CF/Org/Space) matches part by part on "/"
    // (see textFilterMatches); say so where the user types.
    return header.includes('/') ? `Filter by ${header} (use / between parts)` : `Filter by ${header}`;
  }

  // Header of the column the filter-field selector names.
  filterFieldHeader(): string {
    const config = this.config();
    const key = config.filterField?.();
    const col = config.columns.find(c => this.columnKey(c) === key);
    return col?.header ?? 'Name';
  }

  // Accessible name of a row's checkbox or radio: the column's header (or
  // "Select" for an unheaded selection column) and the row's title cell.
  // The row's icon buttons say which row they act on: a screen reader user
  // who Tabs to one hears "Add web-app to favorites", not the same words on
  // every row. A list with no title column keeps the plain names.
  favoriteLabel(col: SignalListColumn<T>, row: T): string {
    const name = this.rowName(row);
    if (this.isFavorite(col, row)) {
      return name ? `Remove ${name} from favorites` : 'Remove from favorites';
    }
    return name ? `Add ${name} to favorites` : 'Add to favorites';
  }

  actionsLabel(row: T): string {
    const name = this.rowName(row);
    return name ? `Actions for ${name}` : 'Row actions';
  }

  rowSelectLabel(col: SignalListColumn<T>, row: T): string {
    const title = this.titleColumn()?.render(row) ?? '';
    return `${col.header || 'Select'} ${title}`.trim();
  }

  onSortFieldChange(field: string): void {
    const config = this.config();
    if (!config.sort) return;
    const current = config.sort();
    config.sort.set({ field, direction: current.direction, caseSensitive: current.caseSensitive });
    config.pageIndex.set(0);
  }

  toggleSortDirection(): void {
    const config = this.config();
    if (!config.sort) return;
    const current = config.sort();
    config.sort.set({
      field: current.field,
      direction: current.direction === 'asc' ? 'desc' : 'asc',
      caseSensitive: current.caseSensitive,
    });
    config.pageIndex.set(0);
  }

  toggleSortCaseSensitive(): void {
    const config = this.config();
    if (!config.sort) return;
    const current = config.sort();
    config.sort.set({ ...current, caseSensitive: !current.caseSensitive });
    config.pageIndex.set(0);
  }

  // The filter state as one value, to see when the person changes it.
  private readonly filterKey = computed(() => {
    const config = this.config();
    return JSON.stringify([
      (config.filterDropdowns ?? []).map(dd => dd.selected()),
      (config.filterMultis ?? []).map(fm => fm.selected()),
      (config.filterRanges ?? []).map(fr => fr.selected()),
      config.nameFilter?.() ?? '',
    ]);
  });
  private firstFilterKey?: string;
  private filterChanged = false;

  // Said by the list's status line (WCAG 4.1.3): empty until the person
  // changes a filter, then the number of results, once they have loaded.
  // NOTE: the two plain fields are set inside the computed; they only latch.
  protected readonly resultStatus = computed(() => {
    const key = this.filterKey();
    this.firstFilterKey ??= key;
    if (key !== this.firstFilterKey) this.filterChanged = true;
    const config = this.config();
    if (!this.filterChanged || config.isAnyLoading()) return '';
    const n = config.totalFilteredResults();
    return `${n} ${n === 1 ? 'result' : 'results'}`;
  });

  hasActiveFilter(): boolean {
    for (const dd of this.config().filterDropdowns ?? []) {
      if (dd.selected() != null) return true;
    }
    // A filterMultis selection of null means "all" (inactive); toggling
    // any option away from that — including down to an explicit empty
    // selection — sets a non-null value, so this mirrors the dropdown
    // check above without needing to special-case the checklist's
    // null/[]/partial states individually.
    for (const fm of this.config().filterMultis ?? []) {
      if (fm.selected() != null) return true;
    }
    // updateRange stores a half-typed range (e.g. op picked, no date yet)
    // as non-null so the popup keeps the user's choice across keystrokes —
    // so `!= null` alone would flag Clear active on an inert filter.
    // rangeIsComplete gates on the bound(s) actually parsing.
    for (const fr of this.config().filterRanges ?? []) {
      if (rangeIsComplete(fr.selected(), fr.valueType)) return true;
    }
    const config = this.config();
    if (config.nameFilter && config.nameFilter().length > 0) return true;
    return false;
  }

  onToggleChange(toggle: SignalListToggle, checked: boolean): void {
    toggle.set(checked);
    this.config().pageIndex.set(0);
  }

  onDropdownChange(dropdown: SignalListDropdown, value: string): void {
    // The <select> value is a string, but our model uses `null` for the
    // "All" option. The option with value=null renders as an empty string
    // attribute, so treat empty string as the null selection.
    dropdown.selected.set(value === '' ? null : value);
    // Reset to first page so filtered results don't land on an empty page.
    this.config().pageIndex.set(0);
  }

}
