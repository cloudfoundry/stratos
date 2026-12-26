import type { SignalListColumn } from './signal-list.component';

/** What a person changed about the columns of one view, by column key. */
export interface SignalListColumnLayout {
  readonly order?: readonly string[];
  readonly hidden?: readonly string[];
  /** In pixels; for the table only. */
  readonly widths?: Readonly<Record<string, number>>;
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
}

export function columnKey<T>(col: SignalListColumn<T>): string {
  return col.key ?? col.header;
}

export function isControlColumn<T>(col: SignalListColumn<T>): boolean {
  return col.kind === 'checkbox' || col.kind === 'radio' || col.kind === 'favorite' || col.kind === 'actions';
}

/**
 * All the columns, in the order of the layout: the controls, the title (the
 * first other column of the list), then the rest. A key the list lacks is
 * ignored, and a column the layout does not name goes last. The title is a
 * card's heading, so cards always show it; a table that would show no
 * column shows the title.
 */
export function arrangeColumns<T>(
  columns: readonly SignalListColumn<T>[],
  { order = [], hidden = [] }: SignalListColumnLayout,
  card: boolean,
): ArrangedColumn<T>[] {
  const controls = columns.filter(isControlColumn);
  const [title, ...rest] = columns.filter(c => !isControlColumn(c));
  if (!title) return controls.map(col => ({ col, key: columnKey(col), role: 'control', shown: true }));

  const place = (col: SignalListColumn<T>) => {
    const at = order.indexOf(columnKey(col));
    return at < 0 ? order.length : at;
  };
  const isShown = (col: SignalListColumn<T>) => !hidden.includes(columnKey(col));
  const showTitle = card || isShown(title) || !rest.some(isShown);
  return [
    ...controls.map(col => ({ col, key: columnKey(col), role: 'control' as const, shown: true })),
    { col: title, key: columnKey(title), role: 'title', shown: showTitle },
    ...rest.sort((a, b) => place(a) - place(b)).map(col => ({ col, key: columnKey(col), role: 'data' as const, shown: isShown(col) })),
  ];
}

/** `keys` with `key` taken out and put before or after `target`. */
export function dropIn(keys: readonly string[], key: string, target: string, after: boolean): string[] {
  const rest = keys.filter(k => k !== key);
  rest.splice(rest.indexOf(target) + (after ? 1 : 0), 0, key);
  return rest;
}
