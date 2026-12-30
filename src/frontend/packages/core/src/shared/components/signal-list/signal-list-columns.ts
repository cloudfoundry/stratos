import type { SignalListColumn } from './signal-list.component';

/** `numeric` lines up the ones digits of the first number. */
export type SignalListContentAlign = 'left' | 'center' | 'right' | 'numeric';
export type SignalListHeaderAlign = 'left' | 'center' | 'right';
export type SignalListVerticalAlign = 'top' | 'middle' | 'bottom';

export interface SignalListColumnAlign {
  readonly content?: SignalListContentAlign;
  readonly header?: SignalListHeaderAlign;
  readonly contentVertical?: SignalListVerticalAlign;
  readonly headerVertical?: SignalListVerticalAlign;
}

/** What a person changed about the columns of one view, by column key. */
export interface SignalListColumnLayout {
  readonly order?: readonly string[];
  readonly hidden?: readonly string[];
  /** In pixels; for the table only. */
  readonly widths?: Readonly<Record<string, number>>;
  /** Those that stay in view while the table scrolls sideways, in their order; absent, only the title. */
  readonly fixed?: readonly string[];
  /** For the table only: those whose text goes on below when it does not fit; that of the others is cut off. */
  readonly wrap?: readonly string[];
  /** For the table only: those with another alignment than the list gives them, and only the part that differs. */
  readonly align?: Readonly<Record<string, SignalListColumnAlign>>;
}

/** The table and the cards each have their own; a view left out is as the list came. */
export interface SignalListColumnState {
  readonly table?: SignalListColumnLayout;
  readonly card?: SignalListColumnLayout;
}

export interface ArrangedColumn<T> {
  readonly col: SignalListColumn<T>;
  readonly key: string;
  /** `control`: a choice, star or menu, which a person cannot move or hide. */
  readonly role: 'control' | 'title' | 'data';
  readonly shown: boolean;
  /** Meant to stay in view; whether it does depends on the room (see pinColumns). */
  readonly fixed: boolean;
}

export function columnKey<T>(col: SignalListColumn<T>): string {
  return col.key ?? col.header;
}

export function isControlColumn<T>(col: SignalListColumn<T>): boolean {
  return col.kind === 'checkbox' || col.kind === 'radio' || col.kind === 'favorite' || col.kind === 'actions';
}

const HEADER_ALIGNS: readonly unknown[] = ['left', 'center', 'right'] satisfies SignalListHeaderAlign[];
const CONTENT_ALIGNS: readonly unknown[] = [...HEADER_ALIGNS, 'numeric'];
const VERTICAL_ALIGNS: readonly unknown[] = ['top', 'middle', 'bottom'] satisfies SignalListVerticalAlign[];

/** The saved alignment of a column over the one it starts with; a saved value that is not known is ignored. */
export function columnAlign<T>(col: SignalListColumn<T>, saved: SignalListColumnLayout['align']): Required<SignalListColumnAlign> {
  const { content, header, contentVertical, headerVertical } = saved?.[columnKey(col)] ?? {};
  const start = col.align ?? 'left';
  return {
    content: CONTENT_ALIGNS.includes(content) ? content! : start,
    // From how the content starts, not how it is now: changing one never moves the other.
    header: HEADER_ALIGNS.includes(header) ? header! : col.headerAlign ?? (start === 'numeric' ? 'right' : start),
    contentVertical: VERTICAL_ALIGNS.includes(contentVertical) ? contentVertical! : col.verticalAlign ?? 'top',
    headerVertical: VERTICAL_ALIGNS.includes(headerVertical) ? headerVertical! : col.headerVerticalAlign ?? 'bottom',
  };
}

/** How the list itself lays out its columns: what a saved layout goes on top of. */
export function startLayout<T>(columns: readonly SignalListColumn<T>[], card: boolean): SignalListColumnLayout {
  const data = columns.filter(c => !isControlColumn(c));
  const keysOf = (is: (col: SignalListColumn<T>) => boolean | undefined) => data.filter(is).map(columnKey);
  const hidden = keysOf(c => c.hidden === 'both' || c.hidden === (card ? 'card' : 'table'));
  const wrap = card ? [] : keysOf(c => c.wrap);
  const frozen = card ? [] : keysOf(c => c.frozen);
  return {
    ...(hidden.length > 0 ? { hidden } : {}),
    ...(wrap.length > 0 ? { wrap } : {}),
    // The title starts frozen in every list.
    ...(frozen.length > 0 ? { fixed: [...new Set([columnKey(data[0]), ...frozen])] } : {}),
  };
}

/**
 * All the columns, in the order of the layout: the controls, the fixed
 * columns, then the rest. The title, the first column of the list that is
 * no control, is the first of its group. A key the list lacks is ignored,
 * and a column the layout does not name goes last. The title is a card's
 * heading, so cards always show it first; a table that would show no
 * column shows the title.
 */
export function arrangeColumns<T>(
  columns: readonly SignalListColumn<T>[],
  { order = [], hidden = [], fixed }: SignalListColumnLayout,
  card: boolean,
): ArrangedColumn<T>[] {
  const controls = columns.filter(isControlColumn);
  const [title, ...rest] = columns.filter(c => !isControlColumn(c));
  const arranged = controls.map(col => ({ col, key: columnKey(col), role: 'control' as const, shown: true, fixed: false }));
  if (!title) return arranged;

  const fixedKeys = card || !fixed ? [columnKey(title)] : fixed;
  const isFixed = (col: SignalListColumn<T>) => fixedKeys.includes(columnKey(col));
  const inOrderOf = (keys: readonly string[]) => {
    const place = (col: SignalListColumn<T>) => {
      const at = keys.indexOf(columnKey(col));
      return at < 0 ? keys.length : at;
    };
    return (a: SignalListColumn<T>, b: SignalListColumn<T>) => place(a) - place(b);
  };
  const isShown = (col: SignalListColumn<T>) => !hidden.includes(columnKey(col));
  const showTitle = card || isShown(title) || !rest.some(isShown);
  const first = { col: title, key: columnKey(title), role: 'title' as const, shown: showTitle, fixed: isFixed(title) };
  const others = (cols: SignalListColumn<T>[], keys: readonly string[]) => cols.sort(inOrderOf(keys))
    .map(col => ({ col, key: columnKey(col), role: 'data' as const, shown: isShown(col), fixed: isFixed(col) }));
  return [
    ...arranged,
    ...(first.fixed ? [first] : []),
    ...others(rest.filter(isFixed), fixedKeys),
    ...(first.fixed ? [] : [first]),
    ...others(rest.filter(col => !isFixed(col)), order),
  ];
}

/** Which fixed columns of a table stay in view, and what that leaves. */
export interface PinnedColumns {
  /** Where each of them stays, in pixels from the left, by key. */
  readonly left: Readonly<Record<string, number>>;
  /** How much of the left of the table they cover together. */
  readonly width: number;
  readonly last: string | null;
  /** The other columns that cannot be fixed as well. */
  readonly full: readonly string[];
}

/**
 * Fixed columns stay in view while they fit in `room`; from the first that
 * does not, they scroll like the rest. One stays however wide it is.
 * `columns` are those shown, fixed ones first.
 */
export function pinColumns(columns: readonly { key: string; width: number; fixed: boolean }[], room: number): PinnedColumns {
  const left: Record<string, number> = {};
  let width = 0;
  let last: string | null = null;
  const fixed = columns.filter(c => c.fixed);
  for (const col of fixed) {
    if (last !== null && width + col.width > room) break;
    left[col.key] = width;
    width += col.width;
    last = col.key;
  }
  const allFit = Object.keys(left).length === fixed.length;
  return { left, width, last, full: columns.filter(c => !c.fixed && (!allFit || width + c.width > room)).map(c => c.key) };
}

/** `keys` with `key` taken out and put before or after `target`. */
export function dropIn(keys: readonly string[], key: string, target: string, after: boolean): string[] {
  const rest = keys.filter(k => k !== key);
  rest.splice(rest.indexOf(target) + (after ? 1 : 0), 0, key);
  return rest;
}
