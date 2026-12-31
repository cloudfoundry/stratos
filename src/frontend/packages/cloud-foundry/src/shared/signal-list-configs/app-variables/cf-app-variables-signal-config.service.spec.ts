import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AppDetailDataService } from '../../../features/applications/app-detail-data.service';
import { AppVariableActionsService } from '../../services/app-variable-actions.service';
import { CfAppVariablesSignalConfigService } from './cf-app-variables-signal-config.service';

describe('CfAppVariablesSignalConfigService', () => {
  let config: CfAppVariablesSignalConfigService;

  beforeEach(() => {
    const environment = { A_SECRET: 'zz', B_SECRET: 'aa', C_LEVEL: 'info', D_COPY: 'long-enough', E_TOKEN: 'long-enough' };
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        CfAppVariablesSignalConfigService,
        { provide: AppDetailDataService, useValue: { envVars: signal({ environment }), refresh: vi.fn() } },
        { provide: AppVariableActionsService, useValue: { inFlight: signal(false) } },
      ],
    });
    config = TestBed.inject(CfAppVariablesSignalConfigService);
    TestBed.tick();
  });

  it('gives the masked text as the plain text of the Value column', () => {
    const value = config.buildColumns().find(c => c.key === 'value')!;
    expect(value.render({ name: 'A_SECRET', value: 'zz' })).toBe('••••••••');
    expect(value.render({ name: 'C_LEVEL', value: 'info' })).toBe('info');
    // The same value as E_TOKEN, under a harmless name.
    expect(value.render({ name: 'D_COPY', value: 'long-enough' })).toBe('••••••••');
  });

  it('does not give away the order of hidden values when sorting by Value', () => {
    const names = () => config.view.pagedItems().map(v => v.name);
    config.sort.set({ field: 'value', direction: 'asc' });
    expect(names()).toEqual(['A_SECRET', 'B_SECRET', 'D_COPY', 'E_TOKEN', 'C_LEVEL']);
  });
});
