import { render, screen, waitFor, within } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { Router } from '@angular/router';
import { TestBed } from '@angular/core/testing';
import { THEME_KEY } from '../../core/theme.service';
import { harness, http, profile, typeInto } from '../../testing';
import { ProfilePage } from './profile.page';

describe('theme on Delete account', () => {
  it('UC-WEB-26: deleting the account resets a kept dark theme', async () => {
    localStorage.setItem(THEME_KEY, 'dark');
    await render(ProfilePage, { providers: harness().providers });
    vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Delete account' }));
    const dialog = await screen.findByRole('dialog');
    await typeInto(within(dialog).getByRole('textbox') as HTMLInputElement, profile.email);
    await user.click(within(dialog).getByRole('button', { name: 'Delete account' }));
    const req = await waitFor(() => http().expectOne((r) => r.method === 'DELETE'));
    expect(localStorage.getItem(THEME_KEY)).toBe('dark');
    req.flush(null);
    await waitFor(() => expect(localStorage.getItem(THEME_KEY)).toBe('light'));
  });
});
