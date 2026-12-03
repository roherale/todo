import { render, screen } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import type { Theme } from '@todo/shared';
import { THEME_KEY } from '../../core/theme.service';
import { harness, http, profile, settle } from '../../testing';
import { SettingsPage } from './settings.page';

async function setup(theme: Theme = 'light') {
  const h = harness({ profile: { theme } });
  await render(SettingsPage, { providers: h.providers });
  return { user: userEvent.setup() };
}

const radio = (name: string) => screen.getByRole('radio', { name }) as HTMLInputElement;
const attribute = () => document.documentElement.getAttribute('data-theme');
const saved = (theme: Theme) => ({ ...profile, theme });
const failure = { status: 500, statusText: 'Server Error' };

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
});

describe('SettingsPage', () => {
  it('UC-WEB-24: Appearance offers Light, Dark and System, showing the saved value, with no Save button', async () => {
    await setup('system');
    expect(screen.getByRole('radiogroup', { name: 'Appearance' })).toBeTruthy();
    expect(screen.getAllByRole('radio')).toHaveLength(3);
    expect(radio('System').checked).toBe(true);
    expect(radio('Light').checked).toBe(false);
    expect(screen.queryByRole('button', { name: /save/i })).toBeNull();
  });

  it('UC-WEB-24: a choice applies at once and sends one change with only the theme', async () => {
    const { user } = await setup();
    await user.click(radio('Dark'));
    // Nothing has been answered yet.
    expect(attribute()).toBe('dark');
    expect(localStorage.getItem(THEME_KEY)).toBe('dark');
    const req = http().expectOne((r) => r.method === 'PATCH' && r.url === '/api/v1/profile');
    expect(req.request.body).toEqual({ theme: 'dark' });
    req.flush(saved('dark'));
    await settle();
    expect(radio('Dark').checked).toBe(true);
    http().expectNone(() => true);
  });

  it('UC-WEB-24: choosing what is already selected sends nothing', async () => {
    const { user } = await setup('dark');
    await user.click(radio('Dark'));
    http().expectNone(() => true);
  });

  it('UC-WEB-24: a failed save shows an error and brings back the theme, the choice and the kept value', async () => {
    const { user } = await setup('system');
    await user.click(radio('Dark'));
    http().expectOne((r) => r.method === 'PATCH').flush({}, failure);
    await settle();
    expect(screen.getByRole('alert').textContent).toContain('Could not save');
    expect(radio('System').checked).toBe(true);
    expect(attribute()).toBe('system');
    expect(localStorage.getItem(THEME_KEY)).toBe('system');
  });

  it('UC-WEB-24: with quick changes the saves go one at a time and the last choice wins', async () => {
    const { user } = await setup();
    await user.click(radio('Dark'));
    await user.click(radio('System'));
    const first = http().expectOne((r) => r.method === 'PATCH');
    expect(first.request.body).toEqual({ theme: 'dark' });
    first.flush(saved('dark'));
    await settle();
    expect(radio('System').checked).toBe(true);
    expect(attribute()).toBe('system');
    const second = http().expectOne((r) => r.method === 'PATCH');
    expect(second.request.body).toEqual({ theme: 'system' });
    second.flush(saved('system'));
    await settle();
    expect(radio('System').checked).toBe(true);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('UC-WEB-24: an older save that fails does not undo a newer choice; a newer one that fails returns to what was saved', async () => {
    const { user } = await setup();
    await user.click(radio('Dark'));
    await user.click(radio('System'));
    http().expectOne((r) => r.method === 'PATCH').flush({}, failure);
    await settle();
    expect(attribute()).toBe('system');
    expect(screen.queryByRole('alert')).toBeNull();
    http().expectOne((r) => r.method === 'PATCH').flush({}, failure);
    await settle();
    expect(radio('Light').checked).toBe(true);
    expect(attribute()).toBeNull();
    expect(screen.getByRole('alert')).toBeTruthy();
  });
});
