import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';
import { By } from '@angular/platform-browser';
import { ActivatedRoute } from '@angular/router';
import { PageHeaderComponent } from '@stratosui/core';
import { signal } from '@angular/core';

import { TabNavService } from '../../../../core/src/tab-nav.service';
import { KubernetesBaseTestModules } from '../kubernetes.testing.module';
import { EndpointsDataService } from '../../../../store/src/services/endpoints-data.service';
import { KubernetesTabBaseComponent } from './kubernetes-tab-base.component';

describe('KubernetesTabBaseComponent', () => {
  let component: KubernetesTabBaseComponent;
  let fixture: ComponentFixture<KubernetesTabBaseComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [KubernetesTabBaseComponent, ...KubernetesBaseTestModules],
      providers: [
        TabNavService,
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              params: {
                endpointId: 'anything'
              },
              queryParams: {}
            }
          }
        }
      ]
    }).compileComponents();
  });

  beforeEach(() => {
    fixture = TestBed.createComponent(KubernetesTabBaseComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  // Until there is a name, and when there never is one, the heading says
  // what kind of page it is: it is never empty (WCAG 1.3.1).
  it('has a page heading without the cluster', async () => {
    await fixture.whenStable();
    // The header renders through a portal; instantiate its template to see the heading.
    const header: PageHeaderComponent = fixture.debugElement.query(By.directive(PageHeaderComponent)).componentInstance;
    const view = header.pageHeaderTmpl().createEmbeddedView({});
    view.detectChanges();
    const h1 = view.rootNodes.map((node: Node) => (node as HTMLElement).querySelector?.('h1')).find(Boolean);
    expect(h1?.textContent?.trim()).toBe('Kubernetes');
    view.destroy();
  });

  // The cluster page leads back to the cluster list, but only while there is
  // a list: with one connected cluster the list page opens it again.
  it('leads back to the cluster list while more than one cluster is connected', () => {
    const kube = (connectionStatus: string) => ({ cnsi_type: 'k8s', connectionStatus });
    const kubes = signal([kube('connected'), kube('connected')]);
    Object.defineProperty(TestBed.inject(EndpointsDataService), 'endpointsList', { value: kubes });
    const page = TestBed.createComponent(KubernetesTabBaseComponent).componentInstance;
    expect(page.breadcrumbs()).toEqual([{ breadcrumbs: [{ value: 'Kubernetes', routerLink: '/kubernetes' }] }]);
    kubes.set([kube('connected'), kube('disconnected')]);
    expect(page.breadcrumbs()).toEqual([]);
  });
});
