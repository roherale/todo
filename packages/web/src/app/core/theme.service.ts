import { DOCUMENT, Injectable, inject } from '@angular/core';
import type { Theme } from '@todo/shared';

/** The same key public/theme.js reads before the app starts. */
export const THEME_KEY = 'todo.theme';

/** What this browser shows and keeps. The saved choice lives in the profile (see ProfileStore). */
@Injectable({ providedIn: 'root' })
export class ThemeService {
  private readonly root = inject(DOCUMENT).documentElement;
  /** Goes up on every sign-out, so a save that finishes afterwards cannot bring a theme back. */
  signOuts = 0;

  /** Shows the theme now and keeps it for the next page load. Light is the page without the attribute. */
  use(theme: Theme): void {
    if (theme === 'light') this.root.removeAttribute('data-theme');
    else this.root.setAttribute('data-theme', theme);
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      // Storage is blocked: the theme still applies to this page.
    }
  }

  /** On every way of signing out: a dark theme becomes light; system and light stay. */
  signedOut(): void {
    this.signOuts += 1;
    if (this.root.getAttribute('data-theme') === 'dark' || this.kept() === 'dark') this.use('light');
  }

  private kept(): string | null {
    try {
      return localStorage.getItem(THEME_KEY);
    } catch {
      return null;
    }
  }
}
