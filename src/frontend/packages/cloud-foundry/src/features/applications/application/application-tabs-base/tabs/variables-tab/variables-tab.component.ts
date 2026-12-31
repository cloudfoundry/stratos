import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  Signal,
  WritableSignal,
  computed,
  inject,
  signal,
} from '@angular/core';
import { take } from 'rxjs/operators';

import {
  ConfirmationDialogConfig,
  ConfirmationDialogService,
  CopyToClipboardComponent,
  ListSubNavAddAction,
  ListSubNavComponent,
  SignalListColumn,
  SignalListComponent,
  SignalListConfig,
  SignalListRowAction,
  TailwindDialogService,
  TailwindSnackBarService,
} from '@stratosui/core';
import { leadPieces } from '@stratosui/store';

import { CodeBlockComponent } from '../../../../../../../../core/src/shared/components/code-block/code-block.component';
import {
  SignalListCellTemplateDirective,
} from '../../../../../../../../core/src/shared/components/signal-list/signal-list-cell-template.directive';
import {
  ListAppEnvVar,
} from '../../../../../../shared/signal-list-configs/app-variables/cf-app-variables.types';
import {
  CfAppVariablesSignalConfigService,
} from '../../../../../../shared/signal-list-configs/app-variables/cf-app-variables-signal-config.service';
import {
  VariableEditDialogComponent,
  VariableEditDialogResult,
} from '../../../../../../shared/components/variable-edit-dialog/variable-edit-dialog.component';
import {
  CredentialField,
  collectSecrets,
  maskEnvValue,
  toCredentialField,
} from '../../../../../../shared/components/masked-credentials/masked-credentials.component';
import { AppVariableActionsService } from '../../../../../../shared/services/app-variable-actions.service';
import { AppDetailDataService } from '../../../../app-detail-data.service';

export interface VariableTabAllEnvVarType {
  name: string;
  value: any;
  section?: boolean;
}

/**
 * VariablesTabComponent — signal-native app-detail Variables tab.
 *
 * - Tab-scoped CfAppVariablesSignalConfigService and
 *   AppVariableActionsService so per-variable transition state and
 *   filter/sort/page reset cleanly between apps.
 * - Reads the env envelope from `AppDetailDataService.envVars()`; refreshes
 *   on tab init and after each successful mutation so the next read reflects
 *   the canonical CF view.
 * - Add / Edit / Rename all go through a single popup `VariableEditDialogComponent`
 *   (stacked editable Name + multiline Monaco value editor). The L5 sub-nav's
 *   Add button and the per-row Edit action both open it; the dialog returns
 *   `{name, value}` and this component routes to add / update / rename.
 * - Delete is wrapped in a confirmation dialog and uses the action service's
 *   explicit-`null` merge-patch delete.
 * - "All Variables" code block at the bottom renders the full env envelope.
 */
@Component({
  selector: 'app-variables-tab',
  templateUrl: './variables-tab.component.html',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [
    AppVariableActionsService,
    CfAppVariablesSignalConfigService,
  ],
  imports: [
    CommonModule,
    SignalListComponent,
    SignalListCellTemplateDirective,
    ListSubNavComponent,
    CodeBlockComponent,
    CopyToClipboardComponent,
  ]
})
export class VariablesTabComponent implements OnInit {
  private dataService = inject(AppDetailDataService);
  private variablesConfig = inject(CfAppVariablesSignalConfigService);
  private actionsService = inject(AppVariableActionsService);
  private confirmDialog = inject(ConfirmationDialogService);
  private dialog = inject(TailwindDialogService);
  private snackBar = inject(TailwindSnackBarService);

  /** Loading projection for the signal-list framework. */
  private readonly _isAnyLoading: Signal<boolean> = computed(() => this.dataService.loading().envVars);
  private readonly _errorsByCnsi: WritableSignal<Map<string, unknown>> = signal(new Map());

  readonly listConfig: SignalListConfig<ListAppEnvVar>;

  /** Reactive total surfaced to the L5 sub-nav row above the list. */
  readonly totalVariables: Signal<number>;

  /** Signal: names of user-defined environment variables. Used to seed the
   *  editor dialog's duplicate-name check from the same canonical source the
   *  list rows render from. */
  readonly envVarNames: Signal<string[]> = computed(() => {
    const env = this.dataService.envVars()?.environment;
    return env ? Object.keys(env) : [];
  });

  // ---------------------------------------------------------------------------
  // Secret masking (list rows): sensitive-looking values render masked until
  // the row's Show toggle is clicked. Component-local state — resets on nav.
  // ---------------------------------------------------------------------------

  /** The shown rows: the variable's name, with the value that was shown. A
   *  value that has changed since then is hidden again. */
  private readonly revealedRows = signal<ReadonlyMap<string, string>>(new Map());

  /** The secrets in all variables of the app, those of its services included.
   *  They are hidden under any other name too. */
  private readonly secrets = computed(() => collectSecrets(this.dataService.envVars()));

  readonly rowField = (row: ListAppEnvVar): CredentialField => toCredentialField(row.name, row.value, this.secrets());

  readonly rowRevealed = (row: ListAppEnvVar): boolean => this.revealedRows().get(row.name) === row.value;

  readonly rowDisplay = (row: ListAppEnvVar): string => {
    const field = this.rowField(row);
    return field.sensitive && !this.rowRevealed(row) ? field.displayMasked : field.value;
  };

  toggleRowReveal(row: ListAppEnvVar): void {
    if (this.rowRevealed(row)) {
      this.hideRow(row.name);
    } else {
      this.revealedRows.update(prev => new Map(prev).set(row.name, row.value));
    }
  }

  private hideRow(name: string): void {
    this.revealedRows.update(prev => new Map([...prev].filter(([shown]) => shown !== name)));
  }

  /** L5 add action — opens the editor dialog in add mode. */
  readonly addVariableAction: ListSubNavAddAction = {
    label: 'Add Variable',
    icon: 'add',
    invoke: () => this.openEditor('add'),
  };

  // ---------------------------------------------------------------------------
  // "All Variables" projection (read-only code block at the bottom)
  // ---------------------------------------------------------------------------

  /**
   * Flattened sections list for the "All Variables" code block: one
   * section per env source (USER PROVIDED / SYSTEM PROVIDED / APPLICATION /
   * RUNNING / STAGING) followed by its keys.
   */
  readonly allEnvVars: Signal<VariableTabAllEnvVarType[]> = computed(() => {
    const env = this.dataService.envVars();
    if (!env) {
      return [];
    }
    const out: VariableTabAllEnvVarType[] = [];
    const sections: Array<[string, Record<string, any> | undefined]> = [
      ['environment', env.environment],
      ['systemProvided', env.systemProvided as any],
      ['applicationProvided', env.applicationProvided],
      ['runningProvided', env.runningProvided],
      ['stagingProvided', env.stagingProvided],
    ];
    for (const [name, body] of sections) {
      if (!body || Object.keys(body).length === 0) {
        continue;
      }
      out.push({ section: true, name, value: '' });
      for (const key of Object.keys(body)) {
        const raw = (body as Record<string, any>)[key];
        out.push({
          name: key,
          value: key === 'STRATOS_PROJECT' ? this.parseStratosProject(raw) : raw,
        });
      }
    }
    return out;
  });

  /** Whether the All Variables block shows real secret values. Off by default;
   *  the card-header toggle is the explicit request that flips it. */
  readonly showAllSecrets = signal(false);

  /** Display projection of `allEnvVars`: deep-masked unless secrets are shown.
   *  Section header rows pass through untouched. */
  readonly allEnvVarsDisplay: Signal<VariableTabAllEnvVarType[]> = computed(() => {
    const rows = this.allEnvVars();
    if (this.showAllSecrets()) {
      return rows;
    }
    const secrets = this.secrets();
    return rows.map(r => (r.section ? r : { ...r, value: maskEnvValue(r.name, r.value, secrets) }));
  });

  constructor() {
    // Build columns from the wave-2 config service, then replace the
    // actions column's factory with our Edit-opens-dialog / confirm-delete
    // version.
    const baseColumns = this.variablesConfig.buildColumns();
    const columns: SignalListColumn<ListAppEnvVar>[] = baseColumns.map(col => {
      if (col.key === 'actions' && col.kind === 'actions') {
        return { ...col, actions: this.buildRowActions };
      }
      return col;
    });

    this.listConfig = {
      pagedItems: this.variablesConfig.view.pagedItems,
      totalFilteredResults: this.variablesConfig.view.totalFilteredResults,
      totalPages: this.variablesConfig.view.totalPages,
      pageIndex: this.variablesConfig.pageIndex,
      pageSize: this.variablesConfig.pageSize,
      isAnyLoading: this._isAnyLoading,
      errorsByCnsi: this._errorsByCnsi.asReadonly(),
      columns,
      itemName: 'variable',
      getRowKey: (row: ListAppEnvVar) => row.name,
      emptyMessage: 'There are no variables',
      emptyFilterMessage: 'No variables match the current filter',
      loadingMessage: 'Loading variables…',
      pageSizeOptions: {
        table: [10, 25, 50, 100],
        card: [6, 12, 24, 48, 96],
      },
      nameFilter: this.variablesConfig.nameFilter,
      onRefresh: () => this.variablesConfig.refresh(),
      onClear: () => this.variablesConfig.clearFilters(),
      viewMode: this.variablesConfig.viewMode,
      sort: this.variablesConfig.sort,
    };

    this.totalVariables = this.variablesConfig.view.totalItems;
  }

  ngOnInit(): void {
    // envVars are typically prefetched by the app-detail shell; refresh on
    // mount handles a direct deep link / refresh without the prefetch chain.
    void this.dataService.refresh('envVars');
  }

  // ---------------------------------------------------------------------------
  // Editor dialog (Add / Edit / Rename)
  // ---------------------------------------------------------------------------

  /**
   * Open the popup editor. Add mode forbids every existing name; edit mode
   * forbids every name except the row's own (so an unchanged name passes,
   * and a change to another existing key is blocked). On close the result
   * `{name, value}` is routed to the matching verb.
   */
  private openEditor(mode: 'add' | 'edit', row?: ListAppEnvVar): void {
    const existingNames = mode === 'edit'
      ? this.envVarNames().filter(n => n !== row!.name)
      : this.envVarNames();

    const ref = this.dialog.open(VariableEditDialogComponent, {
      ariaLabelledBy: 'variable-edit-dialog-title',
      // Movable + corner-resizable: drag the header to reposition, drag the
      // bottom-right corner to grow/shrink (the Monaco editor fills the panel).
      // A roomy default size, capped at the viewport.
      width: '40rem',
      height: '34rem',
      maxWidth: '92vw',
      maxHeight: '90vh',
      resizable: true,
      // The dialog runs the save and stays open, with what was typed and the
      // reason, when it fails.
      data: {
        mode, name: row?.name, value: row?.value, existingNames,
        save: (result: VariableEditDialogResult) => this.applyEditorResult(mode, row, result),
      },
    });

    ref.afterClosed().pipe(take(1)).subscribe((result?: VariableEditDialogResult) => {
      if (!result) {
        return; // cancelled
      }
      void this.variablesConfig.refresh();
    });
  }

  /** Route a dialog result to add / update / rename. Throws on failure. */
  private async applyEditorResult(
    mode: 'add' | 'edit',
    row: ListAppEnvVar | undefined,
    result: VariableEditDialogResult,
  ): Promise<void> {
    if (mode === 'add') {
      await this.actionsService.addVariable(result.name, result.value);
    } else if (row && result.name !== row.name) {
      await this.actionsService.renameVariable(row.name, result.name, result.value);
    } else {
      await this.actionsService.updateVariable(result.name, result.value);
    }
  }

  // ---------------------------------------------------------------------------
  // Per-row actions (Edit opens the dialog; Delete confirms + null-deletes)
  // ---------------------------------------------------------------------------

  private readonly buildRowActions = (row: ListAppEnvVar): readonly SignalListRowAction<ListAppEnvVar>[] => {
    const disabled = this.actionsService.inFlight();
    return [
      {
        label: 'Edit', icon: 'edit',
        disabled,
        invoke: () => this.openEditor('edit', row),
      },
      {
        label: 'Delete', icon: 'delete', danger: true,
        disabled,
        invoke: () => {
          const confirm = new ConfirmationDialogConfig(
            'Delete Environment Variable?',
            `Are you sure you want to delete '${row.name}'?`,
            'Delete',
            true,
          );
          this.confirmDialog.open(confirm, async () => {
            try {
              await this.actionsService.deleteVariable(row.name);
              this.hideRow(row.name);
              await this.variablesConfig.refresh();
            } catch (err: unknown) {
              this.snackBar.error(leadPieces('Delete failed', err));
            }
          });
        },
      },
    ];
  };

  isObject(test: any): boolean {
    return typeof test === 'object';
  }

  private parseStratosProject(value: unknown): object | string {
    if (typeof value === 'object' && value !== null) {
      return value as object;
    }
    try {
      return JSON.parse(String(value));
    } catch (err) {
      console.warn('Failed to parse STRATOS_PROJECT env var', err);
    }
    return '';
  }
}
