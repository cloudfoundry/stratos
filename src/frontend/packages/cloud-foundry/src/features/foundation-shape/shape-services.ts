/**
 * Service composition (GH #5702) from the service instances the session
 * already holds: which offerings and plans are consumed, and how heavily.
 * Pure. Only managed instances carry a plan; user-provided ones belong to no
 * offering and are not counted here.
 */
import { StServiceInstance } from '../../services/endpoint-data/stratos-types';
import { RankedRow, rank } from './shape-rank';
import { dist, Distribution } from './shape-stats';

export interface ServiceUsageRow {
  guid: string;
  name: string;
  instances: number;
}

export interface ServiceUsage {
  offerings: ServiceUsageRow[];
  /** Named "offering / plan": plan names repeat across offerings. */
  plans: ServiceUsageRow[];
}

const byInstances = (a: ServiceUsageRow, b: ServiceUsageRow): number =>
  b.instances - a.instances || a.name.localeCompare(b.name);

export const serviceUsage = (instances: StServiceInstance[]): ServiceUsage => {
  const offerings = new Map<string, ServiceUsageRow>();
  const plans = new Map<string, ServiceUsageRow>();
  const bump = (rows: Map<string, ServiceUsageRow>, guid: string, name: string): void => {
    const row = rows.get(guid) ?? { guid, name, instances: 0 };
    row.instances++;
    rows.set(guid, row);
  };
  for (const instance of instances) {
    const plan = instance.servicePlan;
    if (!plan) {
      continue;
    }
    const offering = plan.serviceOffering;
    const offeringName = offering?.name ?? offering?.guid ?? 'unknown offering';
    if (offering) {
      bump(offerings, offering.guid, offeringName);
    }
    bump(plans, plan.guid, `${offeringName} / ${plan.name ?? plan.guid}`);
  }
  return { offerings: [...offerings.values()].sort(byInstances), plans: [...plans.values()].sort(byInstances) };
};

export interface ServiceDistributions {
  service_instances_per_offering: Distribution | null;
  service_instances_per_plan: Distribution | null;
}

/** Over consumed offerings and plans only: ones nothing uses are not in the session's instance list. */
export const buildServiceDistributions = (instances: StServiceInstance[]): ServiceDistributions => {
  const usage = serviceUsage(instances);
  return {
    service_instances_per_offering: dist(usage.offerings.map(o => o.instances)),
    service_instances_per_plan: dist(usage.plans.map(p => p.instances)),
  };
};

export interface ServiceBoards {
  offerings: RankedRow[];
  plans: RankedRow[];
}

/** Offerings and plans have no console page of their own, so rows link to the endpoint's services tab. */
export const serviceBoards = (cfGuid: string, instances: StServiceInstance[]): ServiceBoards => {
  const link = ['/cloud-foundry', cfGuid, 'services'];
  const rows = (items: ServiceUsageRow[]) =>
    rank(items.map(item => ({ guid: item.guid, name: item.name, value: item.instances, link })));
  const usage = serviceUsage(instances);
  return { offerings: rows(usage.offerings), plans: rows(usage.plans) };
};
