import { Resource, Signal, linkedSignal } from '@angular/core';

/**
 * A resource's value, kept while the next one is read. A read that fails
 * takes it away, and so does a resource that has nothing to ask.
 */
export function lastRead<T>(of: Resource<T | undefined>): Signal<T | undefined> {
  return linkedSignal<{ reading: boolean; value: T | undefined }, T | undefined>({
    source: () => ({ reading: of.isLoading(), value: of.hasValue() ? of.value() : undefined }),
    computation: (now, previous) => (now.reading ? previous?.value : now.value),
  });
}
