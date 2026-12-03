import { HttpClient } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import type { Profile, Theme, UpdateProfileBody } from '@todo/shared';
import { Observable, Subject, catchError, concatMap, defer, map, of, tap } from 'rxjs';
import { ThemeService } from './theme.service';

/** The signed-in user's profile. The app never sees a token; the browser sends the session cookie. */
@Injectable({ providedIn: 'root' })
export class ProfileStore {
  private readonly http = inject(HttpClient);
  private readonly themes = inject(ThemeService);
  readonly profile = signal<Profile | null>(null);

  /** A choice still being saved; it is what the person sees until the server has answered. */
  private readonly choosing = signal<Theme | null>(null);
  readonly theme = computed<Theme>(() => this.choosing() ?? this.profile()?.theme ?? 'light');
  readonly themeError = signal('');

  private latestChoice = 0;
  private readonly choices = new Subject<{ theme: Theme; choice: number; signOuts: number }>();

  constructor() {
    // One save at a time and in the order chosen, so the last choice is also the last one saved.
    this.choices
      .pipe(
        concatMap(({ theme, choice, signOuts }) =>
          defer(() => (signOuts === this.themes.signOuts ? this.update({ theme }) : of(null))).pipe(
            map(() => ({ choice, signOuts, failed: false })),
            catchError(() => of({ choice, signOuts, failed: true })),
          ),
        ),
      )
      .subscribe(({ choice, signOuts, failed }) => {
        // An older save does not matter once something newer has been chosen.
        if (choice !== this.latestChoice) return;
        this.choosing.set(null);
        if (!failed || signOuts !== this.themes.signOuts) return;
        this.themeError.set('Could not save your theme.');
        this.themes.use(this.theme());
      });
  }

  load(): Observable<Profile> {
    return this.http.get<Profile>('/api/v1/profile').pipe(
      tap((p) => {
        this.profile.set(p);
        // The profile's theme wins over whatever this browser had kept.
        this.themes.use(p.theme);
      }),
    );
  }

  update(changes: UpdateProfileBody): Observable<Profile> {
    return this.http.patch<Profile>('/api/v1/profile', changes).pipe(tap((p) => this.profile.set(p)));
  }

  /** Applies a theme at once and saves it; if saving fails, the saved theme comes back. */
  chooseTheme(theme: Theme): void {
    if (theme === this.theme()) return;
    this.themeError.set('');
    this.choosing.set(theme);
    this.themes.use(theme);
    this.choices.next({ theme, choice: ++this.latestChoice, signOuts: this.themes.signOuts });
  }
}
