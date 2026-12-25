import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';
import { EndpointModel } from '@stratosui/store';
import { STORE_TEST_PROVIDERS } from '@stratosui/store/testing';
import { BaseTestModulesNoShared, BASE_TEST_PROVIDERS } from "@test-framework/core-test.helper";
import { BackupEndpointsService } from '../backup-endpoints.service';
import { BackupConnectionCellComponent } from './backup-connection-cell.component';

describe('BackupConnectionCellComponent', () => {
  let component: BackupConnectionCellComponent;
  let fixture: ComponentFixture<BackupConnectionCellComponent>;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [
        ...BaseTestModulesNoShared,
        BackupConnectionCellComponent,
      ],
      providers: [
        ...BASE_TEST_PROVIDERS,
        ...(STORE_TEST_PROVIDERS || []),
        BackupEndpointsService,
        provideZonelessChangeDetection(),
      ]
    });
    TestBed.compileComponents();
  });

  beforeEach(async () => {
    fixture = TestBed.createComponent(BackupConnectionCellComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('row', {
      guid: 'test',
      name: 'Metrics East',
      cnsi_type: 'metrics',
    } as EndpointModel);
    component.service.initialize([{
      guid: 'test'
    } as EndpointModel]);
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  // WCAG 2.4.6: every row of the table has this drop-down.
  it('names its drop-down after the endpoint of the row', () => {
    const trigger = (fixture.nativeElement as HTMLElement).querySelector('[role="combobox"]');
    expect(trigger).toBeTruthy();
    expect(trigger!.getAttribute('aria-label')).toBe('Connection Details for Metrics East');
  });
});
