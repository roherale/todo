import { render, screen, waitFor } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { App } from './app';
import { harness, pressKey } from './testing';
import { http } from './testing';

async function setup() {
  await render(App, { providers: harness().providers });
  return { user: userEvent.setup() };
}

const avatar = () => screen.getByRole('button', { name: 'Account menu' });

describe('top bar', () => {
  it('UC-WEB-23: the avatar button opens a menu with Profile, Settings and Sign out', async () => {
    const { user } = await setup();
    await user.click(avatar());
    const items = await screen.findAllByRole('menuitem');
    expect(items.map((i) => i.textContent?.trim())).toEqual(['Profile', 'Settings', 'Sign out']);
    expect(items.map((i) => i.getAttribute('href'))).toEqual(['/profile', '/settings', null]);
  });

  it('UC-WEB-23: the menu opens from the keyboard, and Escape closes it and returns focus to the avatar', async () => {
    const { user } = await setup();
    avatar().focus();
    await user.keyboard('{Enter}');
    const menu = await screen.findByRole('menu');
    await pressKey(menu, 'Escape');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(document.activeElement).toBe(avatar());
  });

  it('UC-WEB-23: Tasks and Trash stay in the bar, with no Sign out button', async () => {
    await setup();
    expect(screen.getByRole('link', { name: 'Tasks' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Trash' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
  });
});

describe('account menu', () => {
  const item = (name: string) => screen.getByRole('menuitem', { name });

  it('UC-WEB-23: Profile, Settings and Sign out are all menu items of one kind, and Sign out is an action, not a link', async () => {
    const { user } = await setup();
    await user.click(avatar());
    await screen.findByRole('menu');
    for (const name of ['Profile', 'Settings', 'Sign out']) expect(item(name).classList.contains('mat-mdc-menu-item')).toBe(true);
    expect(item('Sign out').tagName).toBe('BUTTON');
  });

  it('UC-WEB-23: Sign out in the menu, chosen with the keyboard, ends the session and resets a kept dark theme', async () => {
    localStorage.setItem('todo.theme', 'dark');
    const h = harness();
    await render(App, { providers: h.providers });
    const user = userEvent.setup();
    avatar().focus();
    await user.keyboard('{Enter}');
    await screen.findByRole('menu');
    item('Sign out').focus();
    await user.keyboard('{Enter}');
    http().expectOne((r) => r.method === 'POST' && r.url === '/auth/logout').flush({ logoutUrl: 'https://auth.example.test/logout' });
    await waitFor(() => expect(h.assigned).toEqual(['https://auth.example.test/logout']));
    expect(localStorage.getItem('todo.theme')).toBe('light');
    localStorage.clear();
  });
});
