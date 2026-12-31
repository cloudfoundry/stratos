// The findings of every foundation as one list in the scanner's row
// order, read a page at a time from each foundation.
import type { FindingsPage, QueryBody, Row } from './api';
import type { Foundation, FoundationId, VulnscanHost } from './host';
import { queriesFor, type Filters } from './query';
import { listIn, settle, unusable, type Outcome } from './summary';

/** The rows asked of a scanner per page: the most it gives in one answer. */
export const PAGE_SIZE = 1000;

export type MergedRow = Row & { foundation: FoundationId };

export interface MergedPage {
  rows: MergedRow[];
  /**
   * The rows of every page, read or not, as the scanners last counted
   * them. It can change from one page to the next, when a scan is
   * published in between.
   */
  total: number;
  /** No more rows will come: every foundation is read or failed. */
  done: boolean;
  /**
   * The foundations that failed; the rows they gave before failing stay,
   * and one that gave some is `unread`, not `unreachable`.
   */
  incomplete: Outcome<never>[];
}

/**
 * The scanner's row order. findings.Rows sorts with
 *
 *   ORDER BY f.cf, f.app_guid, f.droplet_guid, f.merge_vuln_id, f.component_key
 *
 * and its cursor reads past the same five columns. A Row's vuln_id is the
 * merge id. The component key is not in the API, so rows equal on the
 * first four compare equal here; the merge keeps each foundation's own
 * order for them, which is the scanner's. Strings compare by code unit,
 * as the database compares the GUIDs, URLs and IDs, not by locale.
 */
export function compareRows(a: Row, b: Row): number {
  return cmp(a.cf, b.cf) || cmp(a.app_guid, b.app_guid) || cmp(a.droplet_guid, b.droplet_guid) || cmp(a.vuln_id, b.vuln_id);
}

function cmp(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}

/** Some droplets of one app, and how many findings they have. */
export interface OnlyDroplets {
  droplets: string[];
  total: number;
}

interface Source {
  foundation: Foundation;
  body: QueryBody;
  /** The rows it gave that are not in the list yet: those from `at` on. */
  buffer: Row[];
  at: number;
  /** The cursor of the next page: undefined before the first, '' when no more is asked. */
  next: string | undefined;
  /** Every cursor it gave so far. */
  cursors: Set<string>;
  /** The rows it gave so far, and the number its latest page says there are. */
  given: number;
  total: number;
}

/**
 * Merges the foundations' findings pages into one list (a k-way merge).
 * A row is shown only when every foundation still being read has a
 * buffered row to compare it with, so a later page can never hold a row
 * that sorts before one already shown. `compare` must agree with the
 * order of the scanner's pages. Call `more` again only after the last
 * call settles. With `only`, for the findings of one app, the rows of its
 * other droplets are left out, and the total is the one given.
 */
export class RowMerger {
  private readonly sources: Source[];
  private readonly rows: MergedRow[] = [];
  private readonly incomplete: Outcome<never>[] = [];

  constructor(
    private readonly host: VulnscanHost,
    fs: Foundation[],
    f: Filters,
    private readonly compare: (a: Row, b: Row) => number = compareRows,
    private readonly only?: OnlyDroplets,
  ) {
    this.sources = queriesFor(f, fs).map(({ foundation, body }) => ({ foundation, body, buffer: [], at: 0, next: undefined, cursors: new Set(), given: 0, total: 0 }));
  }

  /**
   * All rows so far, after loading at most one more page from each
   * foundation that has run out of buffered rows, or with `ahead` from
   * each that has more. A foundation that fails is asked no more and is
   * listed as incomplete. Rejects when the signal aborts, and leaves the
   * merger as it was.
   */
  async more(signal: AbortSignal, ahead = false): Promise<MergedPage> {
    if (!this.done()) {
      const needing = this.sources.filter(s => s.next !== '' && (ahead || !buffered(s)));
      const outcomes = await settle(
        needing.map(s => s.foundation),
        async (foundation, i) => sound(
          await this.host.call<FindingsPage>(foundation.id, 'POST', '/v1/findings', pageBody(needing[i]), signal),
          needing[i].cursors,
        ),
        signal,
      );
      outcomes.forEach((outcome, i) => {
        const source = needing[i];
        if (outcome.ok) {
          const { rows, next, total } = this.kept(outcome.value);
          source.buffer = [...source.buffer.slice(source.at), ...rows];
          source.at = 0;
          source.next = next;
          source.cursors.add(source.next);
          source.given += rows.length;
          source.total = total;
        } else {
          this.incomplete.push(source.given === 0 ? outcome
            : { ...outcome, coverage: outcome.coverage === 'unreachable' ? 'unread' : outcome.coverage, partial: true });
          source.next = '';
        }
      });
      this.emit();
    }
    return this.page();
  }

  /**
   * Reads on, a page at a time from each foundation, while `readsOn` says
   * to. The total is read anew with every page, so a scan published
   * meanwhile can stop a read that began within the size. A read of every
   * row asks the foundations side by side: the rows of one often all sort
   * before those of the next, which would then wait for them.
   */
  async read(size: number, signal: AbortSignal): Promise<MergedPage> {
    let page = this.page();
    while (readsOn(page, size)) {
      page = await this.more(signal, page.total <= size);
    }
    return page;
  }

  /** The page without the rows of other droplets. The rows of an app come by droplet: none follow after the last one wanted. */
  private kept(page: FindingsPage): FindingsPage {
    if (!this.only) {
      return page;
    }
    const { droplets, total } = this.only;
    const past = page.rows.some(r => droplets.every(d => r.droplet_guid > d));
    return { ...page, rows: page.rows.filter(r => droplets.includes(r.droplet_guid)), next: past ? '' : page.next, total };
  }

  private page(): MergedPage {
    return { rows: [...this.rows], total: this.total(), done: this.done(), incomplete: [...this.incomplete] };
  }

  private done(): boolean {
    return !this.sources.some(unfinished);
  }

  /** A foundation asked no more counts for the rows it gave, also when it failed with rows left. */
  private total(): number {
    return this.sources.reduce((sum, s) => sum + (s.next === '' ? s.given : Math.max(s.given, s.total)), 0);
  }

  /**
   * Moves rows from the buffers to the list while every foundation still
   * being read has one to compare. On a tie the earlier foundation's row
   * goes first.
   */
  private emit(): void {
    for (;;) {
      const sources = this.sources.filter(unfinished);
      if (sources.length === 0) {
        return;
      }
      if (!sources.every(buffered)) {
        return;
      }
      let first = sources[0];
      for (const s of sources) {
        if (this.compare(s.buffer[s.at], first.buffer[first.at]) < 0) {
          first = s;
        }
      }
      this.rows.push({ ...first.buffer[first.at++], foundation: first.foundation.id });
    }
  }
}

/**
 * Whether a read for a list of at most `size` rows goes on after a page:
 * to the last row when no more than that are counted, and otherwise only
 * until it has the first PAGE_SIZE rows.
 */
export function readsOn(page: MergedPage, size: number): boolean {
  return !page.done && (page.total <= size || page.rows.length < PAGE_SIZE);
}

/** Rows are left to show or to ask for. */
function unfinished(s: Source): boolean {
  return buffered(s) || s.next !== '';
}

function buffered(s: Source): boolean {
  return s.at < s.buffer.length;
}

/**
 * The page, when a read can go on from it. An empty page with a cursor,
 * or a cursor given before, would be asked for without end. Without a
 * total the page would give the rows read so far as all there are.
 */
function sound(page: FindingsPage | null, given: Set<string>): FindingsPage {
  const rows = listIn(page?.rows, 'rows');
  if (typeof page?.total !== 'number') {
    throw unusable("The scanner's answer has no total");
  }
  const next = page.next ?? '';
  if (next !== '' && (rows.length === 0 || given.has(next))) {
    throw unusable('The scanner gave a cursor that leads to no more rows');
  }
  return { ...page, rows, next };
}

function pageBody(s: Source): QueryBody {
  return s.next ? { ...s.body, limit: PAGE_SIZE, cursor: s.next } : { ...s.body, limit: PAGE_SIZE };
}
