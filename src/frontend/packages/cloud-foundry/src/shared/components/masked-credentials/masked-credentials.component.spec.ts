import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, it, expect } from 'vitest';

import { MaskedCredentialsComponent, collectSecrets, toCredentialFields, toCredentialField, maskEnvValue } from './masked-credentials.component';

const HIDDEN = '••••••••';

describe('toCredentialFields — a set of service credentials', () => {
  it('hides every field, host and port included, and keeps the value for copy and Show', () => {
    const creds = { hostname: 'db.local', port: 5432, name: 'orders', username: 'bob', password: 'AA', uri: 'postgres://bob:AA@db.local/orders' };
    const fields = toCredentialFields(creds);
    expect(fields.map(f => f.key)).toEqual(Object.keys(creds));
    expect(fields.every(f => f.sensitive && f.displayMasked === HIDDEN)).toBe(true);
    expect(fields.map(f => f.value)).toEqual(['db.local', '5432', 'orders', 'bob', 'AA', 'postgres://bob:AA@db.local/orders']);
  });

  it('gives a value that is not a string as JSON', () => {
    expect(toCredentialFields({ config: { nested: true } })[0].value).toBe('{"nested":true}');
  });
});

describe('MaskedCredentialsComponent — reveal toggle', () => {
  it('shows the partial mask when hidden and the real value once revealed', () => {
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    const c = TestBed.createComponent(MaskedCredentialsComponent).componentInstance;
    const field = { key: 'uri', value: 'postgres://user:s3cr3t@host/db', sensitive: true, displayMasked: 'postgres://user:<redacted>@host/db' };

    // Hidden by default.
    expect(c.displayValue(field)).toBe('postgres://user:<redacted>@host/db');

    c.toggleField('uri');
    expect(c.displayValue(field)).toBe('postgres://user:s3cr3t@host/db');

    // Toggling back re-masks.
    c.toggleField('uri');
    expect(c.displayValue(field)).toBe('postgres://user:<redacted>@host/db');
  });

  it('never masks a non-sensitive field regardless of reveal state', () => {
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    const c = TestBed.createComponent(MaskedCredentialsComponent).componentInstance;
    const field = { key: 'host', value: 'db.example.com', sensitive: false, displayMasked: '••••••••' };
    expect(c.displayValue(field)).toBe('db.example.com');
  });
});

describe('MaskedCredentialsComponent — buttons', () => {
  it('names each Show and Hide button after its field', async () => {
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    const fixture = TestBed.createComponent(MaskedCredentialsComponent);
    fixture.componentRef.setInput('fields', toCredentialFields({ username: 'bob', password: 'AA' }));
    await fixture.whenStable();
    const names = () => [...fixture.nativeElement.querySelectorAll('button[aria-label*="value for"]')]
      .map((b: HTMLButtonElement) => `${b.textContent!.trim()}|${b.getAttribute('aria-label')}`);
    expect(names()).toEqual(['Show|Show value for username', 'Show|Show value for password']);

    fixture.nativeElement.querySelector('button[aria-label="Show value for password"]').click();
    await fixture.whenStable();
    expect(names()).toEqual(['Show|Show value for username', 'Hide|Hide value for password']);
  });
});

describe('maskEnvValue — deep env masking', () => {
  it('hides a value with a secret name, whatever its type', () => {
    expect(maskEnvValue('API_TOKEN', 'abc123')).toBe(HIDDEN);
    expect(maskEnvValue('DB_PASSWORD', 42)).toBe(HIDDEN);
    expect(maskEnvValue('SECRET_URL', 'postgres://user:pass@host:5432/db')).toBe(HIDDEN);
  });

  it('leaves values with harmless names as they are', () => {
    expect(maskEnvValue('LOG_LEVEL', 'info')).toBe('info');
    expect(maskEnvValue('INSTANCES', 3)).toBe(3);
    expect(maskEnvValue('DEBUG', true)).toBe(true);
    expect(maskEnvValue('EMPTY', null)).toBe(null);
  });

  it('hides everything in the credentials of a service, and nothing else of it', () => {
    const vcap = {
      'my-db': [{
        label: 'postgres', plan: 'small', tags: ['sql'],
        credentials: { hostname: 'db.local', port: 5432, name: 'orders', hosts: ['a', 'b'], tls: { on: true, ca: null } },
      }],
    };
    const before = structuredClone(vcap);
    expect(maskEnvValue('VCAP_SERVICES', vcap)).toEqual({
      'my-db': [{
        label: 'postgres', plan: 'small', tags: ['sql'],
        credentials: { hostname: HIDDEN, port: HIDDEN, name: HIDDEN, hosts: [HIDDEN, HIDDEN], tls: { on: HIDDEN, ca: null } },
      }],
    });
    expect(vcap).toEqual(before);
  });

  it('hides every level under a secret name', () => {
    expect(maskEnvValue('SIGNING_KEY', { material: 'AA', algorithm: 'RS256' })).toEqual({ material: HIDDEN, algorithm: HIDDEN });
    expect(maskEnvValue('CONFIG', { secrets: { db: { primary: ['AA', 'BB'] } } }))
      .toEqual({ secrets: { db: { primary: [HIDDEN, HIDDEN] } } });
  });
});

describe('PEM detection (by value)', () => {
  // Build PEM strings from a template so no complete private-key header
  // literal sits in the source (secret scanners pattern-match on it).
  const pemBlock = (label: string) =>
    `-----BEGIN ${label}-----\nZHVtbXktbm90LWEta2V5\n-----END ${label}-----`;

  it('fully masks a private-key PEM under an innocuous name in toCredentialField', () => {
    const f = toCredentialField('SERVER_CRT', pemBlock('RSA PRIVATE KEY'));
    expect(f.sensitive).toBe(true);
    expect(f.displayMasked).toBe('••••••••');
  });

  it('fully masks every private-key PEM variant in maskEnvValue', () => {
    for (const label of ['PRIVATE KEY', 'RSA PRIVATE KEY', 'EC PRIVATE KEY', 'OPENSSH PRIVATE KEY', 'ENCRYPTED PRIVATE KEY']) {
      expect(maskEnvValue('SSL_PEM', pemBlock(label))).toBe('••••••••');
    }
  });

  it.each(['CERTIFICATE', 'TRUSTED CERTIFICATE', 'CERTIFICATE REQUEST', 'PUBLIC KEY', 'PGP PUBLIC KEY BLOCK'])('hides a %s too', label => {
    expect(maskEnvValue('SERVER_CRT', pemBlock(label))).toBe(HIDDEN);
    expect(maskEnvValue('SERVER_CRT', btoa(pemBlock(label)))).toBe(HIDDEN);
    expect(toCredentialField('SERVER_CRT', pemBlock(label)).displayMasked).toBe(HIDDEN);
  });

  it('masks a private-key PEM leaf inside a nested object while its siblings stay readable', () => {
    const masked = maskEnvValue('VCAP_SERVICES', {
      svc: [{ settings: { tls: pemBlock('EC PRIVATE KEY'), mode: 'strict' } }],
    }) as any;
    expect(masked.svc[0].settings).toEqual({ tls: HIDDEN, mode: 'strict' });
  });
});

// Every case goes through both functions: the variables list and the Service
// Keys page use the first, the All Variables block the second.
describe('secrets inside a value (#6376)', () => {
  const shown = (key: string, value: string) => {
    const field = toCredentialField(key, value);
    const inList = field.sensitive ? field.displayMasked : field.value;
    expect(maskEnvValue(key, value)).toBe(inList);
    expect(field.value).toBe(value);
    return inList;
  };

  it.each([
    ['a password with @', 'postgres://u:AA@BB@h/d', 'postgres://<redacted>/d'],
    ['a password with /', 'postgres://u:AA/BB@h/d', 'postgres://<redacted>/d'],
    ['a password with @ and /', 'postgres://u:AA@BB/CC@h/d', 'postgres://<redacted>/d'],
    ['a password with ? and #', 'postgres://u:AA?BB#CC@h/d', 'postgres://<redacted>/d'],
    ['no user name', 'redis://:AA@cache:6379', 'redis://<redacted>'],
    ['a user name only', 'amqp://user@host/vhost', 'amqp://<redacted>/vhost'],
    ['the user of a repository', 'ssh://git@github.com/org/repo', 'ssh://<redacted>/org/repo'],
    ['a token only', 'https://AA@github.com/org/repo', 'https://<redacted>/org/repo'],
    ['a token only, with a port', 'https://AA@git.example.com:8443/r', 'https://<redacted>/r'],
    ['a token as the user name', 'https://AA:x-oauth-basic@github.com/r', 'https://<redacted>/r'],
    ['a token with nothing after its colon', 'https://AA:@api.example.com/v1', 'https://<redacted>/v1'],
    ['two URLs', 'postgres://u:AA@h1,postgres://u:BB@h2', 'postgres://<redacted>,postgres://<redacted>'],
    ['two URLs apart', 'http://u:AA@h1/x http://u:BB@h2/y', 'http://<redacted>/x http://<redacted>/y'],
    ['several hosts', 'mongodb://u:AA@h1:27017,h2:27017/d', 'mongodb://<redacted>/d'],
    ['the host and port of a service', 'redis://cache:6379/0', 'redis://<redacted>/0'],
    ['the host of a JDBC URL', 'jdbc:mysql://h:3306/d?allowPublicKeyRetrieval=true', 'jdbc:mysql://<redacted>/d?allowPublicKeyRetrieval=true'],
    ['a URL query', 'jdbc:postgresql://h/d?user=u&token=AA&ssl=true', 'jdbc:postgresql://<redacted>/d?user=<redacted>&token=<redacted>&ssl=true'],
    ['a property list', 'jdbc:sqlserver://h:1433;user=u;token=A&A;encrypt=true', 'jdbc:sqlserver://<redacted>;user=<redacted>;token=<redacted>;encrypt=true'],
    ['an Oracle JDBC URL', 'jdbc:oracle:thin:u/AA@h:1521:sid', 'jdbc:oracle:thin:<redacted>'],
    ['a Go data source', 'u:AA@tcp(h:3306)/d?parseTime=true', '<redacted>/d?parseTime=true'],
    ['a connection string', 'AccountName=n;AccountKey=A A==;EndpointSuffix=s', 'AccountName=n;AccountKey=<redacted>;EndpointSuffix=s'],
    ['names of two words', 'Data Source=h;User Id=u;Database=d', 'Data Source=<redacted>;User Id=<redacted>;Database=d'],
    ['short names', 'Server=h;UID=u;Database=d', 'Server=<redacted>;UID=<redacted>;Database=d'],
    ['a quoted parameter', 'Mode=m;AccountKey="A;A";Database=d', 'Mode=m;AccountKey=<redacted>;Database=d'],
    ['parameters set apart by spaces', 'host=h port=1 token=AA dbname=d', 'host=<redacted> port=<redacted> token=<redacted> dbname=d'],
    ['both forms', 'postgres://u:AA@h/d?token=BB', 'postgres://<redacted>/d?token=<redacted>'],
  ])('redacts %s', (_, value, masked) => {
    expect(shown('CONN', value)).toBe(masked);
  });

  it.each([
    'https://example.com/path',
    'http://localhost:8080/@scope/pkg',
    'https://registry.example.com/@scope/pkg',
    'https://example.com/?email=a@b.com',
    'http://[::1]:8080/@scope/pkg',
    'file:///etc/config.yml',
    'git@github.com:org/repo.git',
    'a=1;b=2',
    'me@example.com',
    '{"region":"eu","size":5432}',
    '{not json',
    '[1, 2]',
  ])('leaves %s readable', value => {
    expect(toCredentialField('CONN', value).sensitive).toBe(false);
    expect(shown('CONN', value)).toBe(value);
  });

  it.each(['DB_PWD', 'MYSQL_PW', 'BASIC_AUTH', 'JWT', 'SENTRY_DSN', 'pwd', 'auth'])('masks the value of %s', key => {
    expect(shown(key, 'AA')).toBe('••••••••');
  });

  it.each(['AUTHOR', 'AUTH_DOMAIN', 'PWM_RATE'])('does not take %s for a secret', key => {
    expect(shown(key, 'AA')).toBe('AA');
  });

  it.each([
    'KEYCLOAK_URL', 'BYPASS_CACHE', 'KEYSTORE_PATH', 'KEYSTORE_TYPE', 'CREDIT_LIMIT',
    'COMPASS_URL', 'KEYBOARD_LAYOUT', 'SEARCH_KEYWORDS', 'FTP_PASSIVE_MODE', 'keystorePath',
  ])('does not take part of a word in %s for a secret', key => {
    expect(shown(key, 'AA')).toBe('AA');
  });

  it.each([
    'KEYSTORE', 'KEYSTORE_PASSWORD', 'KEYCLOAK_CLIENT_SECRET', 'KEYCLOAK_KEY', 'CREDIT_CARD_NUMBER', 'BYPASS_TOKEN', 'LOBBYPASSWORD', 'API_KEY',
  ])('still masks the value of %s', key => {
    expect(shown(key, 'AA')).toBe('••••••••');
  });

  it('masks the secrets in JSON stored as text', () => {
    expect(shown('CONFIG', '{"password":"AA","region":"eu","uri":"redis://:BB@c"}'))
      .toBe('{"password":"••••••••","region":"eu","uri":"redis://<redacted>"}');
    expect(shown('CONFIG', '[{"token":"AA"}]')).toBe('[{"token":"••••••••"}]');
  });

  it('shows nothing of a secret variable', () => {
    expect(shown('DB_SECRETS', '{"a":"AA"}')).toBe(HIDDEN);
    expect(shown('DB_SECRETS', 'AA&token=BB')).toBe(HIDDEN);
    expect(shown('API_KEYS', 'AA https://BB@h')).toBe(HIDDEN);
    expect(shown('DB_SECRETS', 'postgres://u:AA@h1,postgres://u:BB@h2')).toBe(HIDDEN);
  });
});

// Made-up values, put together here so that no complete token is in the source.
describe('content that is hidden under any name (#6427)', () => {
  const run = (text: string, times: number) => text.repeat(times);
  const jwt = ['eyJ' + run('a', 20), 'eyJ' + run('b', 30), run('c', 43)].join('.');
  const mask = (key: string, value: string) => {
    const masked = toCredentialField(key, value).displayMasked;
    expect(maskEnvValue(key, value)).toBe(masked);
    return masked;
  };

  const tokens: [string, string][] = [
    ['JWT', jwt],
    ['encrypted JWT', `${jwt}.${run('d', 20)}.${run('e', 22)}`],
    ...['p', 'o', 'u', 's', 'r'].map((t): [string, string] => [`GitHub gh${t} token`, `gh${t}_` + run('a', 36)]),
    ['long GitHub app token', 'ghs' + `_12345_${jwt}`],
    ['fine-grained GitHub token', 'github' + '_pat_' + run('aB1', 20) + '_' + run('c', 20)],
    ...['pat', 'oas', 'dt', 'rt', 'rtr', 'cbt', 'jsrt', 'ptt', 'ft', 'imt', 'agent', 'wt', 'soat', 'ffct', 'hcat']
      .map((t): [string, string] => [`GitLab gl${t} token`, `gl${t}-` + run('a-1_', 5)]),
    ...['xoxb', 'xoxp', 'xapp', 'xoxe.xapp', 'xwfp'].map((t): [string, string] => [`Slack ${t} token`, `${t}-` + run('12-', 5) + run('a', 32)]),
    ['AWS access key ID', 'AK' + 'IA' + run('A7', 8)],
    ['temporary AWS access key ID', 'AS' + 'IA' + run('A7', 8)],
  ];

  it.each(tokens)('hides a %s, and only that when there is other text', (_, token) => {
    expect(mask('NOTES', token)).toBe(HIDDEN);
    expect(mask('NOTES', `use ${token} here`)).toBe('use <redacted> here');
    expect(mask('NOTES', `{"a":"${token}","b":"x"}`)).toBe(`{"a":"${HIDDEN}","b":"x"}`);
  });

  it('hides the token of an Authorization header', () => {
    expect(mask('HEADER', `Bearer ${jwt}`)).toBe('Bearer <redacted>');
  });

  it.each([
    ['a DER certificate in base64', 'MIID' + run('aB1+', 30)],
    ['an SSH public key', 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5' + run('a', 44) + ' me@laptop'],
    ['an SSH key without its type', 'AAAAB3NzaC1yc2E' + run('a', 60)],
    ['an SSH fingerprint', 'SHA256:' + run('aB1', 14) + 'a'],
    ['a fingerprint with colons', Array(20).fill('AB').join(':')],
    ['an MD5 fingerprint', Array(16).fill('0f').join(':')],
  ])('hides %s', (_, value) => {
    expect(mask('NOTES', value)).toBe(HIDDEN);
  });

  it('hides only the certificate in JSON stored as text', () => {
    expect(mask('CONFIG', JSON.stringify({ region: 'eu', ca: 'MIID' + run('aB1+', 30) }))).toBe(`{"region":"eu","ca":"${HIDDEN}"}`);
  });

  it.each([
    'CERT_FINGERPRINT', 'ssh_host_key_fingerprint', 'thumbprint',
    'user', 'username', 'USER_NAME', 'DB_USER', 'PGUSER', 'userId', 'MYSQL_USER_2', 'smtp-login', 'uid', 'CLIENT_ID', 'clientId',
    'host', 'hostname', 'DB_HOST', 'dbHost', 'PGHOST', 'hosts', 'REDIS_HOST_1', 'port', 'DB_PORT', 'jdbcPort', 'PGPORT',
    'MEMCACHED_SERVERS', 'KAFKA_BROKERS', 'S3_ENDPOINT', 'CF_INSTANCE_IP', 'CF_INSTANCE_ADDR',
  ])('hides the value of %s', key => {
    expect(mask(key, 'AA')).toBe(HIDDEN);
  });

  it.each([
    'USER_AGENT', 'USER_ENDPOINTS_ENABLED', 'USERS_PER_PAGE', 'LOGIN_URL', 'APP_GUID', 'HOST_PATH', 'SUPPORT', 'EXPORT', 'TRANSPORT',
    'REPORT', 'GHOST', 'SKIP', 'ZIP', 'SERVER_MODE', 'CERT_PATH', 'CLIENT_NAME', 'PORT_RANGE_COUNT',
  ])('shows the value of %s', key => {
    expect(mask(key, 'AA')).toBe('AA');
  });

  it.each([
    ['a GUID', '7f0c1b52-4a2e-4d0f-9a51-0c7e5f2d9b11'],
    ['a commit', '915df492ba0f3c5d7e9a1b2c3d4e5f60718293a4'],
    ['an image digest', 'registry.example.com/app@sha256:' + run('ab', 32)],
    ['a version', '5.8.0-alpha.1+build.7'],
    ['a MAC address', '00:1b:44:11:3a:b7'],
    ['an IPv6 address', '2001:0db8:85a3:0000:0000:8a2e:0370:7334'],
    ['an e-mail address', 'me@example.com'],
    ['words that begin like a token', 'global-navigation-component-v2 glyph-regular-monospace-font'],
    ['the address of a page', 'https://app.example.com:8443/docs?page=2'],
  ])('shows %s', (_, value) => {
    expect(mask('NOTES', value)).toBe(value);
  });

  it('takes a long value without a break in its stride', () => {
    const start = performance.now();
    for (const text of ['a', 'a.', 'ab:', 'user ', 'eyJ', '@']) {
      mask('NOTES', run(text, 200_000 / text.length));
    }
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

describe('the same secret in another place (#6427)', () => {
  const env = {
    environment: { DB_PASSWORD: 'Sup3r-S3cret', SHORT_TOKEN: 'admin', DB_USER: 'bob-the-user', secrets: { db: { primary: 'N3sted-one' } } },
    systemProvided: { VCAP_SERVICES: { db: [{ credentials: { name: 'orders-database', pin_key: 12345678 } }] } },
  };
  const secrets = collectSecrets(env);

  it('collects what has a secret name, at any level', () => {
    expect([...secrets].sort()).toEqual(['12345678', 'N3sted-one', 'Sup3r-S3cret']);
  });

  it('hides it under another name and inside other text', () => {
    expect(maskEnvValue('NOTES', 'Sup3r-S3cret', secrets)).toBe(HIDDEN);
    expect(toCredentialField('NOTES', 'Sup3r-S3cret', secrets)).toMatchObject({ sensitive: true, displayMasked: HIDDEN });
    expect(maskEnvValue('CMD', 'login -p Sup3r-S3cret -v', secrets)).toBe('login -p <redacted> -v');
    expect(maskEnvValue('CONFIG', { list: ['N3sted-one', 'x'], n: 12345678 }, secrets)).toEqual({ list: [HIDDEN, 'x'], n: HIDDEN });
    expect(maskEnvValue('CONFIG', '{"a":"Sup3r-S3cret"}', secrets)).toBe(`{"a":"${HIDDEN}"}`);
  });

  it('leaves short values, user names and the plain fields of a service readable elsewhere', () => {
    expect(maskEnvValue('NOTES', 'admin, bob-the-user, orders-database', secrets)).toBe('admin, bob-the-user, orders-database');
  });

  it('hides the longest one where one secret holds another', () => {
    const both = collectSecrets({ A_TOKEN: 'abcdefgh', B_TOKEN: 'abcdefgh-more' });
    expect(maskEnvValue('NOTES', 'x abcdefgh-more y', both)).toBe('x <redacted> y');
  });
});
