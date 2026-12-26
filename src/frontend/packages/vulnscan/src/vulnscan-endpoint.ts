import {
  StratosBaseCatalogEntity,
  StratosCatalogEndpointEntity,
  StratosEndpointExtensionDefinition,
} from '@stratosui/store';

export const VULNSCAN_ENDPOINT_TYPE = 'vulnscan';

export function generateVulnscanEntities(): StratosBaseCatalogEntity[] {
  const endpointDefinition: StratosEndpointExtensionDefinition = {
    type: VULNSCAN_ENDPOINT_TYPE,
    label: 'Vulnerability scanner',
    labelPlural: 'Vulnerability scanners',
    icon: 'security',
    // No image: the tile draws the icon. logoUrl is a required string, so
    // an empty string stands for none.
    logoUrl: '',
    authTypes: [],
    // Calls go out with the signed-in user's own session, so there is
    // nothing to connect.
    unConnectable: true,
    // One scanner serves several Cloud Foundries: it is not registered
    // against one.
    linkedToCf: false,
    // After Cloud Foundry (1) and its autoscaler (2).
    renderPriority: 3,
  };
  return [new StratosCatalogEndpointEntity(endpointDefinition)];
}
