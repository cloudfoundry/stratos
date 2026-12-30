import { ChangeDetectionStrategy, Component, input, signal } from '@angular/core';

import { CopyToClipboardComponent } from '@stratosui/core';

// One displayable credential entry. `sensitive` drives on-screen masking;
// `value` always holds the real value so copy works even while masked;
// `displayMasked` is what to show while hidden — a full bullet mask for plain
// secrets, or a URL with only its password redacted so the host/port/db stay
// readable.
export interface CredentialField {
  key: string;
  value: string;
  sensitive: boolean;
  displayMasked: string;
}

// Mask credential keys that look like secrets. We iterate every field (rather
// than hardcoding username/password/url) so the list survives broker key-name
// changes; only the display is masked, never the copied value.
const SENSITIVE_WORD = /pass|pwd|secret|token|private|key|cred|jwt|dsn/i;
// Too short to look for inside other words: PW as a word of its own, AUTH as
// the last one (BASIC_AUTH, but not AUTH_DOMAIN).
const SENSITIVE_SHORT_WORD = /(?:^|[^a-z])(?:pw(?:$|[^a-z])|auth$)/i;
// Ordinary words that hold one of the words above. The rest of the name still
// counts: KEYCLOAK_URL is shown, KEYCLOAK_CLIENT_SECRET is not. KEYSTORE by
// itself stays sensitive, as it can hold the store.
const HARMLESS_WORD = /(?:by|com)pass(?!w)|passive|keycloak|keyboard|keyword|keystore[._-]?(?:path|type)|credit(?![._-]?card)/gi;
// PEM private-key blocks (RSA/EC/OPENSSH/ENCRYPTED/PKCS#8) mask by VALUE so a
// key stored under an innocuous name ("SSL_PEM", "SERVER_CRT") never renders.
// Certificate blocks (-----BEGIN CERTIFICATE-----) are public material and
// deliberately stay visible.
const PEM_PRIVATE_KEY = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/;
// A value that is a URL, or a list of them, and nothing else.
const ONLY_URLS = /^[a-z][a-z0-9+.:-]*:\/\/\S*$/i;
const FULL_MASK = '••••••••';
const REDACTED = '<redacted>';

const isSensitiveKey = (key: string): boolean => {
  const name = key.replace(HARMLESS_WORD, ' ');
  return SENSITIVE_WORD.test(name) || SENSITIVE_SHORT_WORD.test(name);
};

// Redacts the credentials of one URL, given without its scheme. The password
// runs to the LAST @: one that was not percent-encoded may hold @ / ? or #,
// and hiding part of the host is better than showing part of the password.
// NOTE: a password of digits followed by a slash reads as a port and stays.
function redactUserInfo(rest: string, isHttp: boolean): string {
  const end = rest.search(/[\s"'<>`]/);
  const url = end < 0 ? rest : rest.slice(0, end);
  const authority = url.split(/[/?#]/, 1)[0];
  const hostAt = authority.lastIndexOf('@');
  const colon = authority.indexOf(':');
  const isPort = hostAt < 0 ? /^(?:\[|[^:]*:\d{0,5}$)/.test(authority) : colon > hostAt;
  if (colon >= 0 && !isPort) {
    const at = url.lastIndexOf('@');
    const password = url.slice(colon + 1, at);
    if (at > colon && password && password !== 'x-oauth-basic') {
      return rest.slice(0, colon + 1) + REDACTED + rest.slice(at);
    }
  }
  // Over HTTP, a user name without a password is an access token. Elsewhere
  // it is just the user (ssh://git@host).
  return isHttp && hostAt > 0 ? REDACTED + rest.slice(hostAt) : rest;
}

// Redacts the credentials of every URL in the value, leaving the scheme, user,
// host, port and path readable.
function redactUrls(value: string): string {
  const parts = value.split('://');
  return parts
    .map((part, i) => (i === 0 ? part : redactUserInfo(part, /https?$/i.test(parts[i - 1]))))
    .join('://');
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
// connection string.
function redactParameters(value: string): string {
  let out = '';
  let done = 0;
  for (const match of value.matchAll(/(?<![\w.-])([\w.-]+)\s*=\s*/g)) {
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
function maskText(key: string, value: string): string {
  if (PEM_PRIVATE_KEY.test(value)) {
    return FULL_MASK;
  }
  const redacted = redactUrls(value);
  if (isSensitiveKey(key)) {
    // The host of a secret URL stays readable; anything else is hidden whole.
    return redacted !== value && ONLY_URLS.test(value) ? redactParameters(redacted) : FULL_MASK;
  }
  const json = parseJsonObject(value);
  if (json) {
    const masked = JSON.stringify(maskEnvValue(key, json));
    return masked === JSON.stringify(json) ? value : masked;
  }
  return redactParameters(redacted);
}

// Classify ONE key/value pair. Exported so surfaces that render pairs
// individually (the app Variables tab) share the exact heuristics used here.
export function toCredentialField(key: string, raw: unknown): CredentialField {
  const value = typeof raw === 'string' ? raw : JSON.stringify(raw) ?? '';
  const displayMasked = maskText(key, value);
  return {
    key,
    value,
    sensitive: isSensitiveKey(key) || displayMasked !== value,
    displayMasked,
  };
}

export function toCredentialFields(creds: Record<string, unknown>): CredentialField[] {
  return Object.entries(creds).map(([key, raw]) => toCredentialField(key, raw));
}

// Deep display-mask for structured env values (VCAP_SERVICES and friends):
// walks objects/arrays and masks leaves with the same heuristics as
// toCredentialField. Leaf-based on purpose — hosts/ports inside a `credentials` block stay
// readable, matching the Service Keys view. Returns a masked copy; never
// mutates the input.
export function maskEnvValue(key: string, value: unknown): unknown {
  if (value == null) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(v => maskEnvValue(key, v));
  }
  if (typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, maskEnvValue(k, v)]),
    );
  }
  if (typeof value === 'string') {
    return maskText(key, value);
  }
  return isSensitiveKey(key) ? FULL_MASK : value;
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
