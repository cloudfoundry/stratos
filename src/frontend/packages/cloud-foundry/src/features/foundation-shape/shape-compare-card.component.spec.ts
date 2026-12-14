import { provideZonelessChangeDetection, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { computeSessionShape } from './session-shape';
import { ShapeCompareCardComponent } from './shape-compare-card.component';
import { AgnosticExport, buildAgnosticExport } from './shape-export';
import { MeasuredTimings } from './shape-timings';
import { MeasuredBindings, MeasuredEcosystem, MeasuredEnvironment, MeasuredLifecycle, MeasuredRoutes, MeasuredTotals, ShapeMeasureService } from './shape-measure.service';
import { ShapeSection } from './shape-section';
import { app, org, serviceInstance, space } from './testing/entity-builders';

const stamp = { fetchedAt: new Date('2026-08-01T10:00:00Z'), stale: false };

const makeSection = (guid: string, name: string, stackName: string): ShapeSection => ({
  guid,
  name,
  shape: computeSessionShape(
    [org('o1'), org('o2')],
    [space('s1', 'o1')],
    [app(`${guid}-a1`, { spaceGuid: 's1', orgGuid: 'o1', memory: 256, diskQuota: 1024, stackName })]
  ),
  totals: {
    orgs: 2, spaces: 1, apps: 1, routes: 5,
    serviceInstances: 3, serviceOfferings: 4, servicePlans: 6, serviceBrokers: 1,
  },
  drains: { orgs: stamp, spaces: stamp, apps: stamp },
  drainDurationsMs: {},
  loading: false,
  hasDrains: true,
  countsLoaded: true,
  servicesCountsLoaded: true,
  admin: true,
});

const exportFile = (name: string, exported: object): File =>
  new File([JSON.stringify(exported)], name, { type: 'application/json' });

const sampleExport = (): AgnosticExport =>
  buildAgnosticExport({
    shape: computeSessionShape([org('o1'), org('o2')], [space('s1', 'o1')], [
      app('f-a1', { spaceGuid: 's1', orgGuid: 'o1', memory: 512, stackName: 'cflinuxfs3' }),
    ]),
    sessionTotals: {
      orgs: 2, spaces: 1, apps: 1, routes: 9,
      serviceInstances: 0, serviceOfferings: 0, servicePlans: 0, serviceBrokers: 0,
    },
    drains: { counts: true, servicesCounts: true, orgs: true, spaces: true, apps: true },
    collectedAt: new Date('2026-07-31T12:00:00Z'),
  });

describe('ShapeCompareCardComponent', () => {
  let fixture: ComponentFixture<ShapeCompareCardComponent>;
  let component: ShapeCompareCardComponent;
  let measure: {
    totals: ReturnType<typeof signal<ReadonlyMap<string, MeasuredTotals>>>;
    ecosystem: ReturnType<typeof signal<ReadonlyMap<string, MeasuredEcosystem>>>;
    bindings: ReturnType<typeof signal<ReadonlyMap<string, MeasuredBindings>>>;
    environment: ReturnType<typeof signal<ReadonlyMap<string, MeasuredEnvironment>>>;
    routes: ReturnType<typeof signal<ReadonlyMap<string, MeasuredRoutes>>>;
    lifecycle: ReturnType<typeof signal<ReadonlyMap<string, MeasuredLifecycle>>>;
    timings: ReturnType<typeof signal<ReadonlyMap<string, MeasuredTimings>>>;
    operations: ReturnType<typeof signal<ReadonlyMap<string, Record<string, number>>>>;
  };

  const text = (): string => (fixture.nativeElement as HTMLElement).textContent ?? '';

  beforeEach(async () => {
    measure = {
      totals: signal<ReadonlyMap<string, MeasuredTotals>>(new Map()),
      ecosystem: signal<ReadonlyMap<string, MeasuredEcosystem>>(new Map()),
      bindings: signal<ReadonlyMap<string, MeasuredBindings>>(new Map()),
      environment: signal<ReadonlyMap<string, MeasuredEnvironment>>(new Map()),
      routes: signal<ReadonlyMap<string, MeasuredRoutes>>(new Map()),
      timings: signal<ReadonlyMap<string, MeasuredTimings>>(new Map()),
      operations: signal<ReadonlyMap<string, Record<string, number>>>(new Map()),
      lifecycle: signal<ReadonlyMap<string, MeasuredLifecycle>>(new Map()),
    };
    await TestBed.configureTestingModule({
      imports: [ShapeCompareCardComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: ShapeMeasureService, useValue: measure },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(ShapeCompareCardComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('sections', [
      makeSection('cf-1', 'Lab CF', 'cflinuxfs4'),
      makeSection('cf-2', 'AWS CF', 'cflinuxfs3'),
    ]);
    await fixture.whenStable();
  });

  it('prompts until two sides are selected', () => {
    expect(component.sideCount()).toBe(0);
    expect(component.comparison()).toBeNull();
    expect(text()).toContain('Select at least two sides');
    component.toggleLive('cf-1');
    expect(component.comparison()).toBeNull();
  });

  it('compares live sections in selection order, first selected as baseline', async () => {
    component.toggleLive('cf-2');
    component.toggleLive('cf-1');
    await fixture.whenStable();
    const cmp = component.comparison();
    expect(cmp?.sides.map(s => s.label)).toEqual(['AWS CF', 'Lab CF']);
    expect(component.sideVms()[0].isBaseline).toBe(true);
    // each side pins a different stack: both categories appear with zero-fill
    const stacks = cmp?.categorical.find(c => c.dimension === 'stacks_pinned_by_apps');
    expect(stacks?.rows.find(r => r.category === 'cflinuxfs3')?.counts).toEqual([1, 0]);
    expect(text()).toContain('Totals');
  });

  it('names the row label column of the totals table', async () => {
    component.toggleLive('cf-2');
    component.toggleLive('cf-1');
    await fixture.whenStable();
    const corner = (fixture.nativeElement as HTMLElement).querySelector('table thead th');
    expect(corner?.textContent?.trim()).toBe('Total');
  });

  it('lines the measured environment up beside the totals', async () => {
    measure.environment.set(new Map([
      ['cf-1', { cfApiVersion: '3.199.0', latency: { medianMs: 40, samples: 5 }, fetchedAt: new Date() }],
      ['cf-2', { cfApiVersion: '3.201.0', latency: { medianMs: 90, samples: 5 }, fetchedAt: new Date() }],
    ]));
    component.toggleLive('cf-1');
    component.toggleLive('cf-2');
    await fixture.whenStable();
    expect(text()).toContain('3.199.0');
    expect(text()).toContain('3.201.0');
    expect(text()).toContain('(+50)');
  });

  it('lines the cost baseline and the CSP nonce flag up per side, so two exports around a server change compare', async () => {
    const timings = (cspNonce: boolean, ms: number): MeasuredTimings => ({
      samples: 5,
      cspNonce,
      fetchedAt: new Date(),
      resources: { apps: { scope: 'first_page', raw: { ms: 100 }, native: { ms } } },
    });
    measure.timings.set(new Map([['cf-1', timings(false, 900)], ['cf-2', timings(true, 950)]]));
    measure.operations.set(new Map([['cf-2', { totals: 80 }]]));
    component.toggleLive('cf-1');
    component.toggleLive('cf-2');
    await fixture.whenStable();
    expect(text()).toContain('apps native ms');
    expect(text()).toContain('(+50)');
    expect(text()).toContain('csp nonce');
    expect(text()).toContain('operation totals ms');
  });

  it('folds a live side\'s measured routes and loaded service instances into the comparison', async () => {
    const routes = (shared: number): MeasuredRoutes => ({
      domains: Array.from({ length: shared }, (_, i) => ({ guid: `d${i}`, name: `d${i}`, scope: 'shared' as const, routes: 1 })),
      multiDestination: [],
      byDestinations: { '0': 0, '1': shared, '2+': 0 },
      routeCount: shared,
      fetchedAt: new Date(),
    });
    measure.routes.set(new Map([['cf-1', routes(2)], ['cf-2', routes(3)]]));
    fixture.componentRef.setInput('serviceInstances', (section: ShapeSection) =>
      section.guid === 'cf-1' ? [serviceInstance('i1', 's1', { servicePlan: { guid: 'p1', name: 'small', serviceOffering: { guid: 'o1', name: 'db' } } })] : undefined
    );
    component.toggleLive('cf-1');
    component.toggleLive('cf-2');
    await fixture.whenStable();
    const scope = component.comparison()?.categorical.find(c => c.dimension === 'domains_by_scope');
    expect(scope?.rows.find(r => r.category === 'shared')?.counts).toEqual([2, 3]);
    const perOffering = component.comparison()?.distributions.find(row => row.key === 'service_instances_per_offering');
    expect(perOffering?.values[0]).toMatchObject({ n: 1, sum: 1 });
    expect(perOffering?.values[1]).toBeUndefined();
  });

  it('folds a live side\'s quota tallies into the comparison', async () => {
    fixture.componentRef.setInput('quotaComposition', (section: ShapeSection) =>
      section.guid === 'cf-1'
        ? { orgs_by_memory_limit: { limited: 3, unlimited: 1 } }
        : undefined
    );
    component.toggleLive('cf-1');
    component.toggleLive('cf-2');
    await fixture.whenStable();
    const limit = component.comparison()?.categorical.find(c => c.dimension === 'orgs_by_memory_limit');
    expect(limit?.rows).toContainEqual({ category: 'unlimited', counts: [1, undefined], shares: [0.25, undefined] });
  });

  it('folds a live side\'s measured lifecycle into the comparison', async () => {
    measure.lifecycle.set(new Map([[
      'cf-1',
      { apps: [{ guid: 'a1', type: 'docker', pinned: false, buildpacks: [] }], fetchedAt: new Date() },
    ]]));
    component.toggleLive('cf-1');
    component.toggleLive('cf-2');
    await fixture.whenStable();
    const type = component.comparison()?.categorical.find(c => c.dimension === 'lifecycle_by_type');
    expect(type?.rows.find(r => r.category === 'docker')?.counts).toEqual([1, undefined]);
  });

  it('unselecting on the bar removes the side again', () => {
    component.toggleLive('cf-1');
    component.toggleLive('cf-2');
    expect(component.comparison()).not.toBeNull();
    component.toggleLive('cf-1');
    expect(component.isSelected('cf-1')).toBe(false);
    expect(component.comparison()).toBeNull();
  });

  it('imports a valid export file as a side, labelling it from the filename', async () => {
    component.toggleLive('cf-1');
    await component.importFrom(exportFile('aws-foundational-shape-anonymous-2026-07-31.json', sampleExport()));
    await fixture.whenStable();
    const cmp = component.comparison();
    expect(cmp?.sides.map(s => s.label)).toEqual(['Lab CF', 'aws-foundational-shape-anonymous-2026-07-31']);
    expect(component.importError()).toBeNull();
  });

  it('opens the file picker from a button, so the keyboard reaches it', async () => {
    const root = fixture.nativeElement as HTMLElement;
    const button = [...root.querySelectorAll('button')].find(b => b.textContent?.includes('Import export file'));
    expect(button).toBeDefined();
    const input = root.querySelector<HTMLInputElement>('[data-test="compare-import"]')!;
    const click = vi.spyOn(input, 'click').mockImplementation(() => undefined);
    button!.click();
    expect(click).toHaveBeenCalledOnce();
  });

  it('prefers the file foundation_label when the export carries one', async () => {
    component.toggleLive('cf-1');
    await component.importFrom(exportFile('x.json', { ...sampleExport(), foundation_label: 'prod-east' }));
    expect(component.comparison()?.sides[1].label).toBe('prod-east');
  });

  it('rejects an invalid file with a reason and adds no side', async () => {
    await component.importFrom(exportFile('bad.json', { schema_version: 2 }));
    await fixture.whenStable();
    expect(component.importError()).toContain('schema_version');
    expect(component.sideCount()).toBe(0);
    expect(text()).toContain('bad.json');
  });

  it('compares three sides and re-baselines on demand', async () => {
    component.toggleLive('cf-1');
    component.toggleLive('cf-2');
    await component.importFrom(exportFile('imported.json', sampleExport()));
    await fixture.whenStable();
    expect(component.comparison()?.sides.map(s => s.label)).toEqual(['Lab CF', 'AWS CF', 'imported']);

    const fileId = component.sideVms()[2].id;
    component.makeBaseline(fileId);
    await fixture.whenStable();
    expect(component.comparison()?.sides.map(s => s.label)).toEqual(['imported', 'Lab CF', 'AWS CF']);
    expect(component.sideVms()[0].isBaseline).toBe(true);
  });

  it('keeps each side its identity color across re-baselining', async () => {
    component.toggleLive('cf-1');
    component.toggleLive('cf-2');
    const colorsBefore = new Map(component.sideVms().map(vm => [vm.id, vm.dotColor]));
    expect(colorsBefore.get('cf-1')).not.toBe(colorsBefore.get('cf-2'));
    component.makeBaseline(component.sideVms()[1].id);
    const colorsAfter = new Map(component.sideVms().map(vm => [vm.id, vm.dotColor]));
    expect(colorsAfter).toEqual(colorsBefore);
    // the bar chip matches the side's color everywhere
    expect(component.dotFor('cf-2')).toBe(colorsBefore.get('cf-2'));
    expect(component.dotFor('cf-1')).toBe(colorsBefore.get('cf-1'));
  });

  it('gives six concurrent sides six distinct colors', async () => {
    component.toggleLive('cf-1');
    component.toggleLive('cf-2');
    for (let i = 0; i < 4; i++) {
      await component.importFrom(exportFile(`snap-${i}.json`, sampleExport()));
    }
    const colors = component.sideVms().map(vm => vm.dotColor);
    expect(colors).toHaveLength(6);
    expect(new Set(colors).size).toBe(6);
  });

  it('sizes the color range to contain the endpoint count', async () => {
    expect(component.paletteSize()).toBe(8); // floor, even with only two endpoints
    const many = Array.from({ length: 10 }, (_, i) => makeSection(`cf-${i}`, `CF ${i}`, 'cflinuxfs4'));
    fixture.componentRef.setInput('sections', many);
    await fixture.whenStable();
    expect(component.paletteSize()).toBe(12); // contains 10, never an exact fit
    for (const section of many) {
      component.toggleLive(section.guid);
    }
    const colors = component.sideVms().map(vm => vm.dotColor);
    expect(new Set(colors).size).toBe(10);
  });

  it('frees a removed side color for the next selection', () => {
    component.toggleLive('cf-1');
    component.toggleLive('cf-2');
    const first = component.dotFor('cf-1');
    component.toggleLive('cf-1'); // unselect: frees the first color
    component.toggleLive('cf-1'); // reselect: takes the freed slot again
    expect(component.dotFor('cf-1')).toBe(first);
    expect(component.dotFor('cf-1')).not.toBe(component.dotFor('cf-2'));
  });

  it('names the chip buttons by their side', async () => {
    component.toggleLive('cf-1');
    component.toggleLive('cf-2');
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const names = (sel: string) => [...root.querySelectorAll(sel)].map(b => b.getAttribute('aria-label'));
    expect(names('[data-test="compare-make-baseline"]')).toEqual(['Make AWS CF the baseline']);
    expect(names('[data-test="compare-remove-side"]')).toEqual(['Remove Lab CF', 'Remove AWS CF']);
  });

  it('removes a side by chip', async () => {
    component.toggleLive('cf-1');
    component.toggleLive('cf-2');
    const id = component.sideVms()[1].id;
    component.remove(id);
    expect(component.sideCount()).toBe(1);
    expect(component.comparison()).toBeNull();
  });

  it('collapses unchanged matrix rows behind a toggle, keeping changed rows visible', async () => {
    const shared = ['a_bp', 'b_bp', 'c_bp', 'd_bp', 'e_bp', 'f_bp', 'g_bp'];
    await component.importFrom(exportFile('one.json', {
      ...sampleExport(), composition: { buildpacks_defined: [...shared, 'only_in_one'] },
    }));
    await component.importFrom(exportFile('two.json', {
      ...sampleExport(), composition: { buildpacks_defined: shared },
    }));
    await fixture.whenStable();
    const list = component.listVms().find(l => l.key === 'buildpacks_defined');
    // the changed row survives the collapse; 5 of 7 unchanged show
    expect(list?.rows.some(row => row.label === 'only_in_one')).toBe(true);
    expect(list?.rows).toHaveLength(6);
    expect(list?.more).toBe(2);
    expect(text()).toContain('2 more unchanged');
    component.toggleList('buildpacks_defined');
    await fixture.whenStable();
    expect(component.listVms().find(l => l.key === 'buildpacks_defined')?.rows).toHaveLength(8);
  });

  it('judges added and removed against the baseline side', async () => {
    await component.importFrom(exportFile('base.json', {
      ...sampleExport(), composition: { stacks_defined: ['cflinuxfs3', 'cflinuxfs4'] },
    }));
    await component.importFrom(exportFile('next.json', {
      ...sampleExport(), composition: { stacks_defined: ['cflinuxfs4', 'windows'] },
    }));
    await fixture.whenStable();
    const list = component.listVms().find(l => l.key === 'stacks_defined');
    expect(list?.rows.find(r => r.label === 'windows')?.cells).toEqual(['absent', 'added']);
    expect(list?.rows.find(r => r.label === 'cflinuxfs3')?.cells).toEqual(['present', 'removed']);
    expect(list?.rows.find(r => r.label === 'cflinuxfs4')?.cells).toEqual(['present', 'present']);
  });

  it('marks a side that never measured a list as unmeasured, not empty', async () => {
    component.toggleLive('cf-1'); // live section without measured ecosystem
    await component.importFrom(exportFile('file.json', {
      ...sampleExport(), composition: { stacks_defined: ['cflinuxfs4'] },
    }));
    await fixture.whenStable();
    const list = component.listVms().find(l => l.key === 'stacks_defined');
    expect(list?.rows.find(r => r.label === 'cflinuxfs4')?.cells[0]).toBe('unmeasured');
  });

  it('folds measured ecosystem data of a live section into its side', async () => {
    measure.ecosystem.set(new Map([
      ['cf-1', { stacksDefined: ['cflinuxfs4'], buildpacksDefined: ['ruby_buildpack'], fetchedAt: new Date() }],
    ]));
    component.toggleLive('cf-1');
    component.toggleLive('cf-2');
    await fixture.whenStable();
    const list = component.listVms().find(l => l.key === 'stacks_defined');
    expect(list?.measured).toEqual([true, false]);
    expect(list?.rows.find(r => r.label === 'cflinuxfs4')?.cells[0]).toBe('present');
  });
});
