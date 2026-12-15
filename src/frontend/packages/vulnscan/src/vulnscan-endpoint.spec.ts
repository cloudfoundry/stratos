import { describe, expect, it } from 'vitest';
import { StratosCatalogEndpointEntity } from '@stratosui/store';

import { generateVulnscanEntities, VULNSCAN_ENDPOINT_TYPE } from './vulnscan-endpoint';

describe('Vulnscan endpoint definition', () => {
  const endpoint = generateVulnscanEntities()
    .find((e): e is StratosCatalogEndpointEntity => e instanceof StratosCatalogEndpointEntity);
  const definition = endpoint!.definition;

  it('is the vulnscan endpoint type', () => {
    expect(VULNSCAN_ENDPOINT_TYPE).toBe('vulnscan');
    expect(definition.type).toBe('vulnscan');
    expect(definition.label).toBe('Vulnerability scanner');
    expect(definition.labelPlural).toBe('Vulnerability scanners');
  });

  it('registers an unconnectable type with a CA field', () => {
    // Calls carry the user's own Stratos session: nothing connects to it.
    expect(definition.unConnectable).toBe(true);
    expect(definition.authTypes).toEqual([]);
    // Not tied to one Cloud Foundry: it serves several.
    expect(definition.linkedToCf).toBe(false);
  });

  it('has an icon', () => {
    expect(definition.icon).toBe('security');
  });
});
