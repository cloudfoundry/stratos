// The findings of every foundation as one list in the scanner's row
// order, read a page at a time from each foundation.
import type { FindingsPage, QueryBody, Row } from './api';
import type { Foundation, FoundationId, VulnscanHost } from './host';
import { buildQuery, type Filters } from './query';
import { settle, type Outcome } from './summary';

/** The most rows a merged list shows. */
export const ROW_CAP = 2000;
/** The rows asked of a scanner per page. */
export const PAGE_SIZE = 200;

export type MergedRow = Row & { foundation: FoundationId };

export interface MergedPage {
  rows: MergedRow[];
  /** No more rows will come: every foundation is read or failed, or the cap is reached. */
  done: boolean;
  /** Stopped at ROW_CAP with rows left unread. */
  capped: boolean;
  /** The foundations that failed; the rows they gave before failing stay. */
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

interface Source {
  foundation: Foundation;
  body: QueryBody;
  buffer: Row[];
  /** The cursor of the next page: undefined before the first, '' after the last. */
  next: string | undefined;
}

/**
 * Merges the foundations' findings pages into one list (a k-way merge).
 * A row is shown only when every foundation still being read has a
 * buffered row to compare it with, so a later page can never hold a row
 * that sorts before one already shown. `compare` must agree with the
 * order of the scanner's pages. Call `more` again only after the last
 * call settles.
 */
export class RowMerger {
  private sources: Source[];
  private readonly rows: MergedRow[] = [];
  private readonly incomplete: Outcome<never>[] = [];
  private capped = false;

  constructor(
    private readonly host: VulnscanHost,
    fs: Foundation[],
    f: Filters,
    private readonly compare: (a: Row, b: Row) => number = compareRows,
  ) {
    this.sources = fs.flatMap(foundation => {
      const body = buildQuery(f, foundation);
      return body ? [{ foundation, body, buffer: [], next: undefined }] : [];
    });
  }

  /**
   * All rows so far, after loading at most one more page from each
   * foundation that has run out of buffered rows. A foundation that fails
   * leaves the merge and is listed as incomplete. Rejects when the signal
   * aborts, and leaves the merger as it was.
   */
  async more(signal: AbortSignal): Promise<MergedPage> {
    if (!this.done()) {
      const needing = this.sources.filter(s => s.buffer.length === 0 && s.next !== '');
      const outcomes = await settle(
        needing.map(s => s.foundation),
        (foundation, i) => this.host.call<FindingsPage>(foundation.id, 'POST', '/v1/findings', pageBody(needing[i]), signal),
        signal,
      );
      outcomes.forEach((outcome, i) => {
        if (outcome.ok) {
          needing[i].buffer.push(...outcome.value.rows);
          needing[i].next = outcome.value.next;
        } else {
          this.incomplete.push(outcome);
          this.sources = this.sources.filter(s => s !== needing[i]);
        }
      });
      this.emit();
    }
    return { rows: [...this.rows], done: this.done(), capped: this.capped, incomplete: [...this.incomplete] };
  }

  private done(): boolean {
    return this.capped || this.sources.length === 0;
  }

  /**
   * Moves rows from the buffers to the list while every foundation still
   * being read has one to compare. On a tie the earlier foundation's row
   * goes first.
   */
  private emit(): void {
    for (;;) {
      this.sources = this.sources.filter(s => s.buffer.length > 0 || s.next !== '');
      if (this.sources.length === 0) {
        return;
      }
      if (this.rows.length >= ROW_CAP) {
        this.capped = true;
        return;
      }
      if (this.sources.some(s => s.buffer.length === 0)) {
        return;
      }
      let first = this.sources[0];
      for (const s of this.sources) {
        if (this.compare(s.buffer[0], first.buffer[0]) < 0) {
          first = s;
        }
      }
      this.rows.push({ ...first.buffer[0], foundation: first.foundation.id });
      first.buffer.shift();
    }
  }
}

function pageBody(s: Source): QueryBody {
  return s.next ? { ...s.body, limit: PAGE_SIZE, cursor: s.next } : { ...s.body, limit: PAGE_SIZE };
}
