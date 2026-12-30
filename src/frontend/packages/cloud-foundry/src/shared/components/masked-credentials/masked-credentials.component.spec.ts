import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, it, expect } from 'vitest';

import { MaskedCredentialsComponent, toCredentialFields, toCredentialField, maskEnvValue } from './masked-credentials.component';

describe('toCredentialFields — credential masking', () => {
  const fieldFor = (key: string, value: unknown) =>
    toCredentialFields({ [key]: value }).find(f => f.key === key)!;

  it('redacts only the password in an embedded-credential URL, keeping the rest visible', () => {
    const f = fieldFor('uri', 'postgres://user:s3cr3t@host:5432/db');
    expect(f.sensitive).toBe(true);
    expect(f.displayMasked).toBe('postgres://user:<redacted>@host:5432/db');
    // The real value is preserved for copy / reveal.
    expect(f.value).toBe('postgres://user:s3cr3t@host:5432/db');
  });

  it('fully masks a key-sensitive non-URL secret', () => {
    const f = fieldFor('password', 's3cr3t');
    expect(f.sensitive).toBe(true);
    expect(f.displayMasked).toBe('••••••••');
  });

  it('leaves a plain non-sensitive value unmasked', () => {
    const f = fieldFor('host', 'db.example.com');
    expect(f.sensitive).toBe(false);
  });

  it('does not mask a URL that carries no embedded credentials', () => {
    const f = fieldFor('dashboard_url', 'https://dashboard.example.com/db');
    expect(f.sensitive).toBe(false);
  });

  it('serialises a non-string value before masking', () => {
    const f = fieldFor('config', { nested: true });
    expect(f.value).toBe('{"nested":true}');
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

describe('toCredentialField — single-pair classification', () => {
  it('classifies one pair identically to toCredentialFields', () => {
    const single = toCredentialField('password', 's3cr3t');
    const viaSet = toCredentialFields({ password: 's3cr3t' })[0];
    expect(single).toEqual(viaSet);
  });

  it('redacts embedded credentials even when key is sensitive-named', () => {
    const field = toCredentialField('SECRET_URL', 'postgres://user:pass@host:5432/db');
    expect(field.sensitive).toBe(true);
    expect(field.displayMasked).toBe('postgres://user:<redacted>@host:5432/db');
  });
});

describe('maskEnvValue — deep env masking', () => {
  it('fully masks a scalar under a sensitive key', () => {
    expect(maskEnvValue('API_TOKEN', 'abc123')).toBe('••••••••');
    expect(maskEnvValue('DB_PASSWORD', 42)).toBe('••••••••');
  });

  it('redacts only the password in an embedded-credential string under a plain key', () => {
    expect(maskEnvValue('DATABASE_URL', 'postgres://user:s3cr3t@host:5432/db'))
      .toBe('postgres://user:<redacted>@host:5432/db');
  });

  it('leaves non-sensitive scalars untouched', () => {
    expect(maskEnvValue('PORT', '8080')).toBe('8080');
    expect(maskEnvValue('DEBUG', true)).toBe(true);
    expect(maskEnvValue('EMPTY', null)).toBe(null);
  });

  it('walks objects and masks only sensitive leaves (VCAP_SERVICES shape)', () => {
    const vcap = {
      'my-db': [{
        credentials: {
          hostname: 'db.local',
          password: 'pw',
          uri: 'postgres://u:pw@db.local/db',
        },
      }],
    };
    const masked = maskEnvValue('VCAP_SERVICES', vcap) as any;
    expect(masked['my-db'][0].credentials.hostname).toBe('db.local');
    expect(masked['my-db'][0].credentials.password).toBe('••••••••');
    expect(masked['my-db'][0].credentials.uri).toBe('postgres://u:<redacted>@db.local/db');
    // input untouched
    expect(vcap['my-db'][0].credentials.password).toBe('pw');
  });

  it('masks every element of an array under a sensitive key', () => {
    expect(maskEnvValue('SIGNING_KEYS', ['k1', 'k2'])).toEqual(['••••••••', '••••••••']);
  });

  it('redacts embedded credentials even when key is sensitive-named', () => {
    expect(maskEnvValue('SECRET_URL', 'postgres://user:pass@host:5432/db'))
      .toBe('postgres://user:<redacted>@host:5432/db');
  });

  it('recurses an object under a sensitive key rather than blanket-masking it (known leaf-based ceiling)', () => {
    const masked = maskEnvValue('SIGNING_KEY', { material: 'raw-bytes', algorithm: 'RS256' }) as any;
    expect(masked.material).toBe('raw-bytes');
    expect(masked.algorithm).toBe('RS256');
  });
});

describe('PEM private-key detection (by value)', () => {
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

  it('leaves a certificate PEM visible (public material)', () => {
    const cert = pemBlock('CERTIFICATE');
    expect(toCredentialField('CA_CERT', cert).sensitive).toBe(false);
    expect(maskEnvValue('CA_CERT', cert)).toBe(cert);
  });

  it('masks a private-key PEM leaf inside a nested object while its siblings stay readable', () => {
    const masked = maskEnvValue('VCAP_SERVICES', {
      svc: [{ credentials: { tls: pemBlock('EC PRIVATE KEY'), host: 'db.local' } }],
    }) as any;
    expect(masked.svc[0].credentials.tls).toBe('••••••••');
    expect(masked.svc[0].credentials.host).toBe('db.local');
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
    ['a password with @', 'postgres://u:AA@BB@h/d', 'postgres://u:<redacted>@h/d'],
    ['a password with /', 'postgres://u:AA/BB@h/d', 'postgres://u:<redacted>@h/d'],
    ['a password with @ and /', 'postgres://u:AA@BB/CC@h/d', 'postgres://u:<redacted>@h/d'],
    ['a password with ? and #', 'postgres://u:AA?BB#CC@h/d', 'postgres://u:<redacted>@h/d'],
    ['no user name', 'redis://:AA@cache:6379', 'redis://:<redacted>@cache:6379'],
    ['a token only', 'https://AA@github.com/org/repo', 'https://<redacted>@github.com/org/repo'],
    ['a token only, with a port', 'https://AA@git.example.com:8443/r', 'https://<redacted>@git.example.com:8443/r'],
    ['a token as the user name', 'https://AA:x-oauth-basic@github.com/r', 'https://<redacted>@github.com/r'],
    ['a token with nothing after its colon', 'https://AA:@api.example.com/v1', 'https://<redacted>@api.example.com/v1'],
    ['two URLs', 'postgres://u:AA@h1,postgres://u:BB@h2', 'postgres://u:<redacted>@h1,postgres://u:<redacted>@h2'],
    ['two URLs apart', 'http://u:AA@h1/x http://u:BB@h2/y', 'http://u:<redacted>@h1/x http://u:<redacted>@h2/y'],
    ['several hosts', 'mongodb://u:AA@h1:27017,h2:27017/d', 'mongodb://u:<redacted>@h1:27017,h2:27017/d'],
    ['a URL query', 'jdbc:postgresql://h/d?user=u&token=AA&ssl=true', 'jdbc:postgresql://h/d?user=u&token=<redacted>&ssl=true'],
    ['a property list', 'jdbc:sqlserver://h:1433;user=u;token=A&A;encrypt=true', 'jdbc:sqlserver://h:1433;user=u;token=<redacted>;encrypt=true'],
    ['a connection string', 'AccountName=n;AccountKey=A A==;EndpointSuffix=s', 'AccountName=n;AccountKey=<redacted>;EndpointSuffix=s'],
    ['a quoted parameter', 'Server=h;AccountKey="A;A";Database=d', 'Server=h;AccountKey=<redacted>;Database=d'],
    ['parameters set apart by spaces', 'host=h token=AA dbname=d', 'host=h token=<redacted> dbname=d'],
    ['both forms', 'postgres://u:AA@h/d?token=BB', 'postgres://u:<redacted>@h/d?token=<redacted>'],
  ])('redacts %s', (_, value, masked) => {
    expect(shown('CONN', value)).toBe(masked);
  });

  it.each([
    'https://example.com/path',
    'http://localhost:8080/@scope/pkg',
    'https://registry.example.com/@scope/pkg',
    'https://example.com/?email=a@b.com',
    'http://[::1]:8080/@scope/pkg',
    'ssh://git@github.com/org/repo',
    'amqp://user@host/vhost',
    'jdbc:mysql://h/d?allowPublicKeyRetrieval=true',
    'a=1;b=2',
    'me@example.com',
    '{"host":"h","port":5432}',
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
    expect(shown('CONFIG', '{"password":"AA","host":"h","uri":"redis://:BB@c"}'))
      .toBe('{"password":"••••••••","host":"h","uri":"redis://:<redacted>@c"}');
    expect(shown('CONFIG', '[{"token":"AA"}]')).toBe('[{"token":"••••••••"}]');
  });

  it('shows nothing of a secret variable that is not just a URL', () => {
    expect(shown('DB_SECRETS', '{"a":"AA"}')).toBe('••••••••');
    expect(shown('DB_SECRETS', 'AA&token=BB')).toBe('••••••••');
    expect(shown('API_KEYS', 'AA https://BB@h')).toBe('••••••••');
    expect(shown('DB_SECRETS', 'postgres://u:AA@h1,postgres://u:BB@h2'))
      .toBe('postgres://u:<redacted>@h1,postgres://u:<redacted>@h2');
  });
});
