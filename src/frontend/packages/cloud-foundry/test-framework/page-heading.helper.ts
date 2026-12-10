import { ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { PageHeaderComponent } from '@stratosui/core';

// The text of a page's h1. The page header renders through a portal outside
// the fixture, so its template is instantiated here to see it.
export function pageHeading(fixture: ComponentFixture<unknown>): string | undefined {
  const header: PageHeaderComponent = fixture.debugElement.query(By.directive(PageHeaderComponent)).componentInstance;
  const view = header.pageHeaderTmpl().createEmbeddedView({});
  view.detectChanges();
  const h1 = view.rootNodes.map((node: Node) => (node as HTMLElement).querySelector?.('h1')).find(Boolean);
  const text = h1?.textContent?.trim();
  view.destroy();
  return text;
}
