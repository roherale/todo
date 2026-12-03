import { render, screen, waitFor } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { App } from './app';
import { harness, pressKey } from './testing';

async function setup() {
  await render(App, { providers: harness().providers });
  return { user: userEvent.setup() };
}

const avatar = () => screen.getByRole('button', { name: 'Account menu' });

describe('top bar', () => {
  it('UC-WEB-23: the avatar button opens a menu with Profile and Settings', async () => {
    const { user } = await setup();
    await user.click(avatar());
    const items = await screen.findAllByRole('menuitem');
    expect(items.map((i) => i.textContent?.trim())).toEqual(['Profile', 'Settings']);
    expect(items.map((i) => i.getAttribute('href'))).toEqual(['/profile', '/settings']);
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

  it('UC-WEB-23: Tasks, Trash and Sign out stay in the bar', async () => {
    await setup();
    expect(screen.getByRole('link', { name: 'Tasks' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Trash' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
  });
});
