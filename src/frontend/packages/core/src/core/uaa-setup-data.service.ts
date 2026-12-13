import { HttpClient, HttpErrorResponse, HttpHeaders, HttpParams } from '@angular/common/http';
import { Injectable, Signal, inject, signal } from '@angular/core';
import { firstValueFrom, timeout, TimeoutError } from 'rxjs';

import { extractHttpErrorMessage } from '@stratosui/store';

export interface UaaSetupData {
  console_client: string;
  password: string;
  skip_ssl_validation: boolean;
  uaa_endpoint: string;
  username: string;
  console_client_secret?: string;
  use_sso: boolean;
  console_admin_scope?: string;
}

export interface LocalAdminSetupData {
  local_admin_password: string;
}

export interface UaaSetupPayload {
  scope: string[];
  exp: number;
  user_id: string;
  user_name: string;
}

export interface UaaSetupState {
  payload: UaaSetupPayload | null;
  setup: boolean;
  error: boolean;
  message: string;
  settingUp: boolean;
}

const EMPTY_STATE: UaaSetupState = {
  payload: null,
  setup: false,
  error: false,
  message: '',
  settingUp: false,
};

const GET_SCOPES_URL = '/pp/v1/setup/check';
const SAVE_CONFIG_URL = '/pp/v1/setup/save';
// Open before setup; says only whether a setup token is required.
const VERSION_URL = '/pp/v1/version';
const SETUP_TOKEN_HEADER = 'X-Stratos-Setup-Token';

// Without a limit a request that never answers keeps the wizard busy
// forever. The check calls the UAA token endpoint with the backend's
// mutating HTTP client (120 s by default), so wait a little longer than
// that and let the backend's own error arrive first. The save only writes
// the config (and logs a local admin in), so it gets a shorter limit.
export const CHECK_SCOPES_TIMEOUT_MS = 130000;
export const SAVE_CONFIG_TIMEOUT_MS = 60000;

/**
 * Signal-native UAA setup state. Replaces the @stratosui/store
 * `uaaSetup` slice (effects + reducer + actions) with HttpClient calls
 * and signals.
 *
 * `checkScopes` posts the credentials to /pp/v1/setup/check and stores
 * the returned scope payload. `saveConfig` posts to /pp/v1/setup/save
 * with the chosen admin scope. Both transition through `settingUp:true`
 * during the request and resolve to either `setup:true` (success) or
 * `error:true` (failure with `message`).
 */
@Injectable({ providedIn: 'root' })
export class UaaSetupDataService {
  private http = inject(HttpClient);

  private readonly _state = signal<UaaSetupState>(EMPTY_STATE);

  readonly state: Signal<UaaSetupState> = this._state.asReadonly();

  private readonly _tokenRequired = signal(false);
  private readonly _setupToken = signal('');

  /** Whether Jetstream wants a setup token (found in its server log) before it will set up. */
  readonly tokenRequired: Signal<boolean> = this._tokenRequired.asReadonly();

  /** The token the operator typed; sent as a header on the setup requests. */
  readonly setupToken: Signal<string> = this._setupToken.asReadonly();

  setSetupToken(token: string): void {
    this._setupToken.set(token);
  }

  /** Asks Jetstream whether setup needs a token. Left false when it cannot say. */
  async loadTokenRequirement(): Promise<void> {
    try {
      const v = await firstValueFrom(
        this.http.get<{ setup_token_required?: boolean }>(VERSION_URL).pipe(timeout(10000)),
      );
      this._tokenRequired.set(v?.setup_token_required === true);
    } catch {
      // The setup requests themselves say so if a token is needed.
    }
  }

  async checkScopes(setupData: UaaSetupData | LocalAdminSetupData): Promise<void> {
    await this.post(GET_SCOPES_URL, setupData, 'Failed to check the UAA credentials.', CHECK_SCOPES_TIMEOUT_MS);
  }

  async saveConfig(setupData: UaaSetupData | LocalAdminSetupData): Promise<void> {
    await this.post(SAVE_CONFIG_URL, setupData, 'Failed to setup Administrator scope.', SAVE_CONFIG_TIMEOUT_MS);
  }

  private async post(
    url: string,
    setupData: UaaSetupData | LocalAdminSetupData,
    failurePrefix: string,
    timeoutMs: number,
  ): Promise<void> {
    this._state.set({
      ...this._state(),
      settingUp: true,
      setup: false,
      message: 'Setting up UAA',
      error: false,
    });

    const params = this.buildParams(setupData);
    let headers = new HttpHeaders({ 'Content-Type': 'application/x-www-form-urlencoded' });
    if (this._setupToken()) {
      headers = headers.set(SETUP_TOKEN_HEADER, this._setupToken());
    }
    try {
      const data = await firstValueFrom(
        this.http.post<Partial<UaaSetupPayload> | UaaSetupPayload | unknown>(url, params, {
          headers,
        }).pipe(timeout(timeoutMs))
      );
      const merged: UaaSetupPayload = {
        ...(this._state().payload ?? ({} as UaaSetupPayload)),
        ...(data as Partial<UaaSetupPayload>),
      };
      this._state.set({
        payload: merged,
        setup: true,
        error: false,
        message: '',
        settingUp: false,
      });
    } catch (err) {
      if (err instanceof HttpErrorResponse && err.status === 401) {
        // A refusal for the token: make sure the field is there to fix it.
        this._tokenRequired.set(true);
      }
      this._state.set({
        ...this._state(),
        settingUp: false,
        setup: false,
        error: true,
        message: err instanceof TimeoutError
          ? `${failurePrefix} The server did not answer within ${timeoutMs / 1000} seconds.`
          : `${failurePrefix} ${this.fetchError(err)}`,
      });
    }
  }

  private buildParams(setupData: UaaSetupData | LocalAdminSetupData): HttpParams {
    let params = new HttpParams();
    if ((setupData as UaaSetupData).console_client) {
      const uaa = setupData as UaaSetupData;
      params = params
        .set('console_client', uaa.console_client)
        .set('username', uaa.username)
        .set('password', uaa.password)
        .set('skip_ssl_validation', uaa.skip_ssl_validation?.toString() ?? 'false')
        .set('uaa_endpoint', uaa.uaa_endpoint)
        .set('use_sso', uaa.use_sso?.toString() ?? 'false');
      if (uaa.console_client_secret) {
        params = params.append('console_client_secret', uaa.console_client_secret);
      }
      if (uaa.console_admin_scope) {
        params = params.set('console_admin_scope', uaa.console_admin_scope);
      }
    } else {
      const local = setupData as LocalAdminSetupData;
      params = params.set('local_admin_password', local.local_admin_password);
    }
    return params;
  }

  private fetchError(err: unknown): string {
    if (err instanceof HttpErrorResponse) {
      const body = err.error;
      if (body && typeof body === 'object' && body.error) {
        return body.error;
      }
      if (typeof body === 'string') {
        try {
          const parsed = JSON.parse(body);
          return typeof parsed === 'string' ? parsed : (parsed?.error ?? '');
        } catch {
          // Not JSON: plain text, or an HTML error page read as its message.
          return extractHttpErrorMessage(err);
        }
      }
    }
    return '';
  }
}
