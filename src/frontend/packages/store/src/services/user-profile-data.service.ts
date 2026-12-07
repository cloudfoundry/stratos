import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable, catchError, map, of } from 'rxjs';

import { proxyAPIVersion } from '../jetstream';
import { ActionState, getDefaultActionState } from '../types/entity-pipeline.types';
import { UserProfileInfo, UserProfilePasswordUpdate } from '../types/user-profile.types';

/**
 * Writes to the current user's UAA profile, against
 * `/pp/${proxyAPIVersion}/users/...`. The read is an httpResource in
 * `UserProfileService` (core), which knows the session's user.
 *
 * The methods return a one-shot `ActionState` (busy/error/message), so the
 * facade's `filter(s => !s.busy)` pipelines work unchanged. A successful
 * update does NOT refresh the profile (the PUT returns empty entities);
 * callers re-fetch through `UserProfileService.fetchUserProfile()`.
 */
@Injectable({ providedIn: 'root' })
export class UserProfileDataService {
  private http = inject(HttpClient);

  /** Update the profile (legacy `UpdateUserProfileAction`). */
  updateProfile(profile: UserProfileInfo, currentPassword?: string): Observable<ActionState> {
    const headers: Record<string, string> = { 'If-Match': profile.meta.version.toString() };
    if (currentPassword) {
      headers['x-stratos-password'] = currentPassword;
    }
    return this.http.put(`/pp/${proxyAPIVersion}/users/${profile.id}`, profile, { headers }).pipe(
      map(() => getDefaultActionState()),
      catchError(() => of<ActionState>({ busy: false, error: true, message: 'Could not update User Profile Info' })),
    );
  }

  /** Update the user's password (legacy `UpdateUserPasswordAction`). */
  updatePassword(id: string, passwordChanges: UserProfilePasswordUpdate): Observable<ActionState> {
    const headers: Record<string, string> = {
      'x-stratos-password': passwordChanges.oldPassword,
      'x-stratos-password-new': passwordChanges.password,
    };
    return this.http.put(`/pp/${proxyAPIVersion}/users/${id}/password`, passwordChanges, { headers }).pipe(
      map(() => getDefaultActionState()),
      catchError(() => of<ActionState>({ busy: false, error: true, message: 'Could not update User Password' })),
    );
  }
}
