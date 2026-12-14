/**
 * User kinds (GH #5702), from the CF API alone: UAA is not read, because the
 * console has no path to list a UAA's users and clients with a CF admin's
 * token. CAPI gives each user a `username` and `origin`; a user created for a
 * UAA client has neither, and carries the client id as its presentation name.
 * So an individual and a client credential can be told apart, but a client is
 * never confirmed against UAA's client list.
 */
import { StUser } from '../../services/endpoint-data/stratos-types';

export type UserKind = 'individual' | 'client_credentials' | 'system' | 'unknown';

export type UserKinds = Record<UserKind, number>;

/** Platform clients that cf-deployment creates; a heuristic, not UAA's word. */
const SYSTEM_CLIENT_IDS = new Set([
  'cc_routing',
  'cc-service-dashboards',
  'cc_service_key_client',
  'routing_api_client',
  'network-policy',
  'tcp_emitter',
  'tcp_router',
  'gorouter',
  'doppler',
]);

const isSystemClient = (id: string): boolean => id.startsWith('cf_') || SYSTEM_CLIENT_IDS.has(id);

export const userKind = (user: StUser): UserKind => {
  if (user.username) {
    return 'individual';
  }
  if (user.origin) {
    return 'unknown';
  }
  return isSystemClient(user.presentationName ?? user.guid) ? 'system' : 'client_credentials';
};

export const classifyUsers = (users: StUser[]): UserKinds => {
  const kinds: UserKinds = { individual: 0, client_credentials: 0, system: 0, unknown: 0 };
  for (const u of users) {
    kinds[userKind(u)]++;
  }
  return kinds;
};
