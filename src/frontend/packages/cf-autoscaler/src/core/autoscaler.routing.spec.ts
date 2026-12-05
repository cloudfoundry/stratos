import { Routes } from '@angular/router';
import { describe, expect, it } from 'vitest';

import { autoscalerRoutes } from './autoscaler.routing';

describe('Autoscaler catch-all routes', () => {
  // The titles of every catch-all route in `routes`, at any depth.
  const notFoundTitles = (routes: Routes): unknown[] => routes.flatMap(r => [
    ...(r.path === '**' ? [r.title] : []),
    ...notFoundTitles(r.children ?? []),
  ]);

  it('titles each "Page not found" (WCAG 2.4.2)', () => {
    expect(notFoundTitles(autoscalerRoutes)).toEqual(['Page not found']);
  });
});
