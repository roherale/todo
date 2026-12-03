import { Component, inject } from '@angular/core';
import { MatRadioModule } from '@angular/material/radio';
import type { Theme } from '@todo/shared';
import { ProfileStore } from '../../core/profile.store';

@Component({
  selector: 'app-settings-page',
  imports: [MatRadioModule],
  templateUrl: './settings.page.html',
  styleUrl: './settings.page.scss',
})
export class SettingsPage {
  private readonly store = inject(ProfileStore);

  protected readonly options: { value: Theme; label: string }[] = [
    { value: 'light', label: 'Light' },
    { value: 'dark', label: 'Dark' },
    { value: 'system', label: 'System' },
  ];
  protected readonly theme = this.store.theme;
  protected readonly error = this.store.themeError;

  constructor() {
    // An error from an earlier visit is not news any more.
    this.store.themeError.set('');
  }

  protected choose(theme: Theme): void {
    this.store.chooseTheme(theme);
  }
}
