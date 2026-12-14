import { describe, expect, it } from 'vitest';

import { classifyUsers, userKind } from './shape-users';
import { user } from './testing/entity-builders';

const client = (id: string) => user('', { guid: id, username: '', origin: '', presentationName: id });

describe('userKind', () => {
  it('reads a user with a username as an individual, whatever the origin', () => {
    expect(userKind(user('alice', { origin: 'uaa' }))).toBe('individual');
    expect(userKind(user('bob', { origin: 'ldap' }))).toBe('individual');
  });

  it('reads a user with neither username nor origin as a client credential', () => {
    expect(userKind(client('my-ci-client'))).toBe('client_credentials');
  });

  it('reads well-known platform clients as system identities', () => {
    expect(userKind(client('cf_smoke_tests'))).toBe('system');
    expect(userKind(client('cc_routing'))).toBe('system');
  });

  it('keeps a user with an origin but no username apart as unknown', () => {
    expect(userKind(user('', { origin: 'saml-idp' }))).toBe('unknown');
  });
});

describe('classifyUsers', () => {
  it('counts every kind, with a missing kind as zero', () => {
    const users = [user('alice', { origin: 'uaa' }), user('bob', { origin: 'ldap' }), client('ci'), client('cf_x')];
    expect(classifyUsers(users)).toEqual({ individual: 2, client_credentials: 1, system: 1, unknown: 0 });
  });
});
