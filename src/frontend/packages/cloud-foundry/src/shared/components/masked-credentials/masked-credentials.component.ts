import { ChangeDetectionStrategy, Component, input, signal } from '@angular/core';

import { CopyToClipboardComponent } from '@stratosui/core';

// One displayable credential entry. `sensitive` drives on-screen masking;
// `value` always holds the real value so copy works even while masked;
// `displayMasked` is what to show while hidden: bullets, or the text with only
// its secret parts redacted.
export interface CredentialField {
  key: string;
  value: string;
  sensitive: boolean;
  displayMasked: string;
}

// The masking is for people who can see the screen but not use the console:
// someone nearby, or watching a shared screen. In doubt a value is hidden,
// as Show is one click. Only the display is masked, never the copied value.

// Names of secrets. Everything below such a name is hidden too, so the
// `credentials` of a service are hidden whole.
const SENSITIVE_WORD = /pass|pwd|secret|token|private|key|cred|jwt|dsn/i;
// Too short to look for inside other words: PW as a word of its own, AUTH as
// the last one (BASIC_AUTH, but not AUTH_DOMAIN).
const SENSITIVE_SHORT_WORD = /(?:^|[^a-z])(?:pw(?:$|[^a-z])|auth$)/i;
// Names of what helps to use or to probe a service: who signs in, and where it
// is. They count at the end of the name (DB_USER, but not USER_AGENT), also
// with a number after them.
const USER_WORD = /(?:user(?:[\s._-]?(?:name|id))?|(?:^|[^a-z])(?:login|uid|client[\s._-]?id))[\s._-]?\d*$/i;
const PLACE_WORD = /(?:(?<!(?<!p)g)host(?:s|[\s._-]?names?)?|(?:^|[^a-z]|pg|db)ports?|(?:^|[^a-z])(?:servers?|brokers?|endpoints?|addr|ips?|data source))[\s._-]?\d*$/i;
const FINGERPRINT_WORD = /finger[\s._-]?print|thumb[\s._-]?print/i;
// Ordinary words that hold one of the words above. The rest of the name still
// counts: KEYCLOAK_URL is shown, KEYCLOAK_CLIENT_SECRET is not. KEYSTORE by
// itself stays sensitive, as it can hold the store.
const HARMLESS_WORD = /(?:by|com)pass(?!w)|passive|keycloak|keyboard|keyword|keystore[._-]?(?:path|type)|credit(?![._-]?card)/gi;

// Certificates and keys, public ones included, hidden by VALUE: as PEM, as PEM
// or DER in base64, and as an SSH public key.
const KEY_MATERIAL = /-----BEGIN |\bLS0tLS1CRUdJTi|^\s*MII[\w+/]{60}|\bAAAA[BCEG][\w+/]{40}/;
// Content with a fixed format, wherever it is in a text. The prefixes are the
// documented ones; they are hidden too, as they say what the secret is for.
const FIXED_FORMATS = new RegExp([
  /\beyJ[\w-]{8,}(?:\.[\w-]*){2,4}/, // JWT, signed or encrypted
  /\bgh[a-z]_[\w.-]{20,}|\bgithub_pat_\w{20,}/, // GitHub
  /\bgl(?:pat|oas|dt|rtr?|cbt|jsrt|ptt|ft|imt|agent|wt|soat|ffct|hcat)-[\w.-]{20,}/, // GitLab
  /\b(?:xoxe\.)?(?:xox[a-z]|xapp|xwfp)-[\w-]{10,}/, // Slack
  /\bA[KSB]IA[A-Z0-9]{16}\b/, // AWS access key ID
  /\bSHA(?:256|512|1):[\w+/]{27,86}={0,2}(?![\w+/=])/, // SSH fingerprint
  /\b(?:[0-9A-Fa-f]{2}:){15,}[0-9A-Fa-f]{2}\b/, // fingerprint of a certificate
  /(?<=\bjdbc:oracle:\w{1,10}:)[^\s"']+/, // user/password@host:port:sid
  /(?<![^\s"'=])[^\s"'=@]{1,200}@(?:tcp|unix)\([^)\s]*\)/, // Go: user:password@tcp(host:port)
].map(format => format.source).join('|'), 'g');
const FULL_MASK = '••••••••';
const REDACTED = '<redacted>';
const NO_SECRETS: ReadonlySet<string> = new Set();
// A shorter secret ("admin") would hide too much harmless text elsewhere.
const MIN_SECRET_LENGTH = 8;

const isSecretKey = (key: string): boolean => {
  const name = key.replace(HARMLESS_WORD, ' ');
  return SENSITIVE_WORD.test(name) || SENSITIVE_SHORT_WORD.test(name);
};

const isSensitiveKey = (key: string): boolean => {
  const name = key.replace(/([a-z0-9])([A-Z])/g, '$1_$2');
  return isSecretKey(key) || USER_WORD.test(name) || PLACE_WORD.test(name) || FINGERPRINT_WORD.test(name);
};

// Redacts who signs in and where, in one URL given without its scheme. A URL
// of a page (http, ws) without credentials stays; any other is the address of
// a service, and its host and port are hidden also without them. The password
// runs to the LAST @: one that was not percent-encoded may hold @ / ? or #.
// NOTE: a password of digits followed by a slash reads as a port and stays.
function redactAddress(rest: string, isPage: boolean): string {
  const end = rest.search(/[\s"'<>`]/);
  const url = end < 0 ? rest : rest.slice(0, end);
  const authority = url.split(/[/?#]/, 1)[0];
  const hostAt = authority.lastIndexOf('@');
  const colon = authority.indexOf(':');
  const isPort = hostAt < 0 ? /^(?:\[|[^:]*:\d{0,5}$)/.test(authority) : colon > hostAt;
  const at = colon >= 0 && !isPort ? url.lastIndexOf('@') : hostAt;
  if (at < 0 && isPage) {
    return rest;
  }
  const length = url.slice(at + 1).search(/[/?#;]|,$/);
  const stop = length < 0 ? url.length : at + 1 + length;
  return stop > 0 ? REDACTED + rest.slice(stop) : rest;
}

// Redacts the address of every URL in the value; scheme and path stay.
function redactUrls(value: string): string {
  // The odd parts are the schemes, the part after each is the rest of its URL.
  const parts = value.split(/(?<![a-z0-9+.:-])([a-z0-9+.:-]+:\/\/)/i);
  return parts
    .map((part, i) => (i % 2 === 1 || i === 0 ? part : redactAddress(part, /^(?:http|ws)s?:/i.test(parts[i - 1]))))
    .join('');
}

// Where the value of a name=value parameter ends: at its closing quote, at the
// next parameter of a URL query, at the next semicolon of a connection string,
// or else at the next space.
function parameterEnd(text: string, nameAt: number, valueAt: number): number {
  const quote = /["']/.test(text.charAt(valueAt)) ? text.indexOf(text.charAt(valueAt), valueAt + 1) : -1;
  if (quote > 0) {
    return quote + 1;
  }
  const inQuery = /[?&]/.test(text.charAt(nameAt - 1));
  const stop = inQuery ? /[&#\s"']/ : text.includes(';') ? /;/ : /\s/;
  const length = text.slice(valueAt).search(stop);
  return length < 0 ? text.length : valueAt + length;
}

// Redacts the name=value parameters with a sensitive name, in a URL query or a
// connection string ("User Id" and "Data Source" are names of two words).
function redactParameters(value: string): string {
  let out = '';
  let done = 0;
  for (const match of value.matchAll(/(?<![\w.-])((?:(?:user|data) )?[\w.-]+)\s*=\s*/gi)) {
    const valueAt = match.index + match[0].length;
    if (match.index < done || !isSensitiveKey(match[1])) {
      continue;
    }
    const end = parameterEnd(value, match.index, valueAt);
    if (end > valueAt && !/^(?:true|false)$/i.test(value.slice(valueAt, end))) {
      out += value.slice(done, valueAt) + REDACTED;
      done = end;
    }
  }
  return out + value.slice(done);
}

function parseJsonObject(value: string): object | null {
  if (!/^\s*[{[]/.test(value)) {
    return null;
  }
  try {
    return JSON.parse(value) as object;
  } catch {
    return null;
  }
}

// What to show of a string while it is hidden. Returns it unchanged when
// nothing in it looks like a secret.
function maskText(key: string, value: string, secrets: ReadonlySet<string>): string {
  if (isSensitiveKey(key)) {
    return FULL_MASK;
  }
  const json = parseJsonObject(value);
  if (json) {
    const masked = JSON.stringify(maskEnvValue(key, json, secrets));
    return masked === JSON.stringify(json) ? value : masked;
  }
  if (KEY_MATERIAL.test(value)) {
    return FULL_MASK;
  }
  let text = redactParameters(redactUrls(value)).replace(FIXED_FORMATS, REDACTED);
  for (const secret of secrets) {
    text = text.replaceAll(secret, REDACTED);
  }
  return text === REDACTED ? FULL_MASK : text;
}

// Classify ONE key/value pair. Exported so surfaces that render pairs
// individually (the app Variables tab) share the exact heuristics used here.
// `secrets` are the ones found elsewhere on the page, see collectSecrets.
export function toCredentialField(key: string, raw: unknown, secrets = NO_SECRETS): CredentialField {
  const value = typeof raw === 'string' ? raw : JSON.stringify(raw) ?? '';
  const displayMasked = maskText(key, value, secrets);
  return {
    key,
    value,
    sensitive: isSensitiveKey(key) || displayMasked !== value,
    displayMasked,
  };
}

// The fields of a service's credentials: each of them is hidden.
export function toCredentialFields(creds: Record<string, unknown>): CredentialField[] {
  return Object.entries(creds).map(([key, raw]) => ({
    ...toCredentialField(key, raw),
    sensitive: true,
    displayMasked: FULL_MASK,
  }));
}

function mapLeaves(value: unknown, leaf: (value: unknown) => unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(v => mapLeaves(v, leaf));
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapLeaves(v, leaf)]));
  }
  return value == null ? value : leaf(value);
}

// Deep display-mask for structured env values (VCAP_SERVICES and friends), with
// the same heuristics as toCredentialField. Everything under a sensitive name
// is hidden; the names stay readable. Returns a masked copy; never mutates the
// input.
export function maskEnvValue(key: string, value: unknown, secrets = NO_SECRETS): unknown {
  if (value == null) {
    return value;
  }
  if (isSensitiveKey(key)) {
    return mapLeaves(value, () => FULL_MASK);
  }
  if (Array.isArray(value)) {
    return value.map(v => maskEnvValue(key, v, secrets));
  }
  if (typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, maskEnvValue(k, v, secrets)]),
    );
  }
  if (typeof value === 'string') {
    return maskText(key, value, secrets);
  }
  return secrets.has(String(value)) ? FULL_MASK : value;
}

// The values with the name of a secret, at any level, so that the same secret
// can be hidden where it has another name. `credentials` only says that secrets
// are among its fields: the name of a database is not one. Longest first, as
// one secret can hold another.
export function collectSecrets(value: unknown): ReadonlySet<string> {
  const found = new Set<string>();
  const collect = (v: unknown): void => {
    mapLeaves(v, leaf => {
      const text = String(leaf);
      if (text.length >= MIN_SECRET_LENGTH) {
        found.add(text);
      }
      return leaf;
    });
  };
  const walk = (node: unknown): void => {
    if (node === null || typeof node !== 'object') {
      return;
    }
    for (const [key, v] of Object.entries(node)) {
      if (isSecretKey(key) && !/^credentials?$/i.test(key)) {
        collect(v);
      } else {
        walk(v);
      }
    }
  };
  walk(value);
  return new Set([...found].sort((a, b) => b.length - a.length));
}

// MaskedCredentialsComponent — a read-only key/value table of credential
// fields, sensitive ones masked by default with a per-field Show/Hide toggle
// and a copy-to-clipboard control that always copies the real value. One
// component instance renders one credential set (a service key's credentials,
// or a user-provided instance's), so reveal state is keyed by field key alone.
@Component({
  selector: 'app-masked-credentials',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CopyToClipboardComponent],
  template: `
    <!-- Not w-full: columns size to content so the key/value/actions align in
         tidy columns packed to the left, with the copy controls in one aligned
         column right after the values. -->
    <table class="text-left text-sm">
      <tbody>
        @for (field of fields(); track field.key) {
          <tr class="border-b border-content-border last:border-0">
            <td class="py-1 pr-8 align-top font-medium text-content-muted whitespace-nowrap">{{ field.key }}</td>
            <td class="py-1 pr-4 align-top break-all font-mono">{{ displayValue(field) }}</td>
            <td class="py-1 align-top whitespace-nowrap text-right">
              @if (field.sensitive) {
                <button type="button" class="text-primary hover:underline text-xs"
                  [attr.aria-label]="(fieldShown(field.key) ? 'Hide' : 'Show') + ' value for ' + field.key"
                  (click)="toggleField(field.key)">
                  {{ fieldShown(field.key) ? 'Hide' : 'Show' }}
                </button>
              }
            </td>
            <!-- pl-10: the copy component renders its icon absolute-left of its
                 own (0-width) box, so reserve space here so it doesn't overlap
                 the Show column. -->
            <td class="py-1 pl-10 align-top">
              <app-copy-to-clipboard class="inline-block w-5" [text]="field.value"
                [tooltip]="'Copy ' + field.key"
                [showSuccessText]="false" [compact]="true"></app-copy-to-clipboard>
            </td>
          </tr>
        }
      </tbody>
    </table>
  `,
})
export class MaskedCredentialsComponent {
  readonly fields = input.required<CredentialField[]>();

  // Revealed sensitive field keys for this set.
  private shown = signal<ReadonlySet<string>>(new Set<string>());

  fieldShown = (key: string): boolean => this.shown().has(key);
  displayValue = (field: CredentialField): string =>
    field.sensitive && !this.fieldShown(field.key) ? field.displayMasked : field.value;

  toggleField(key: string): void {
    this.shown.update(prev => {
      const next = new Set(prev);
      if (next.has(key)) { next.delete(key); } else { next.add(key); }
      return next;
    });
  }
}
