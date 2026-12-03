/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { HttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { harness, http, profile } from '../testing';
import { ProfileStore } from './profile.store';
import { SessionService } from './session.service';
import { THEME_KEY, ThemeService } from './theme.service';

const attribute = () => document.documentElement.getAttribute('data-theme');
const kept = () => localStorage.getItem(THEME_KEY);

function setup(options: Parameters<typeof harness>[0] = {}) {
  const h = harness(options);
  TestBed.configureTestingModule({ providers: h.providers });
  vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
  return { h, themes: TestBed.inject(ThemeService), store: TestBed.inject(ProfileStore), session: TestBed.inject(SessionService) };
}

/** Runs the script the page loads before the app, from a browser that kept `value`. */
function firstPaint(value: string | null): string | null {
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
  if (value !== null) localStorage.setItem(THEME_KEY, value);
  new Function(readFileSync('public/theme.js', 'utf8'))();
  return attribute();
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
});
afterEach(() => vi.restoreAllMocks());

describe('theme kept in the browser', () => {
  it('UC-WEB-26: the page opens in the kept theme before the app starts, and in light with nothing or junk kept', () => {
    expect(firstPaint('dark')).toBe('dark');
    expect(firstPaint('system')).toBe('system');
    expect(firstPaint('light')).toBeNull();
    expect(firstPaint(null)).toBeNull();
    expect(firstPaint('purple')).toBeNull();
  });

  it('UC-WEB-26: blocked storage leaves the page light and breaks nothing', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(() => new Function(readFileSync('public/theme.js', 'utf8'))()).not.toThrow();
    expect(attribute()).toBeNull();
  });

  it('UC-WEB-26: the page loads that script from its own origin, with nothing inline', () => {
    const page = readFileSync('src/index.html', 'utf8');
    expect(page).toContain('<script src="theme.js"></script>');
    expect(page.match(/<script/g)).toHaveLength(1);
  });

  it('UC-WEB-25: only System leaves light or dark to the device; with no choice the page is light', () => {
    const styles = readFileSync('src/styles.scss', 'utf8');
    expect(styles).toContain('html { color-scheme: light; }');
    expect(styles).toContain("html[data-theme='dark'] { color-scheme: dark; }");
    expect(styles).toContain("html[data-theme='system'] { color-scheme: light dark; }");
    expect(styles).not.toContain('prefers-color-scheme');
  });

  it("UC-WEB-26: the profile's theme replaces the kept one as soon as it arrives, for the next user too", () => {
    const { store } = setup({ profile: null });
    localStorage.setItem(THEME_KEY, 'light');
    store.load().subscribe();
    http().expectOne('/api/v1/profile').flush({ ...profile, theme: 'dark' });
    expect(attribute()).toBe('dark');
    expect(kept()).toBe('dark');

    store.load().subscribe();
    http().expectOne('/api/v1/profile').flush({ ...profile, id: 'u2', theme: 'system' });
    expect(attribute()).toBe('system');
    expect(kept()).toBe('system');
  });

  for (const [before, after] of [['dark', 'light'], ['system', 'system'], ['light', 'light']] as const) {
    it(`UC-WEB-26: Sign out (also used by idle sign-out) turns a kept ${before} into ${after}`, async () => {
      const { themes, session } = setup();
      themes.use(before);
      const done = session.signOut();
      http().expectOne('/auth/logout').flush({ logoutUrl: null });
      await done;
      expect(kept()).toBe(after);
      expect(attribute()).toBe(after === 'light' ? null : after);
    });
  }

  it('UC-WEB-26: the theme is reset before the browser leaves for the sign-out address', async () => {
    const { h, themes, session } = setup();
    themes.use('dark');
    let keptWhenLeaving: string | null = null;
    h.assigned.push = () => {
      keptWhenLeaving = kept();
      return 1;
    };
    const done = session.signOut();
    http().expectOne('/auth/logout').flush({ logoutUrl: 'https://auth.example.test/logout' });
    await done;
    expect(keptWhenLeaving).toBe('light');
  });

  it('UC-WEB-26: a sign-out request that fails resets nothing', async () => {
    const { themes, session } = setup();
    themes.use('dark');
    const done = session.signOut();
    http().expectOne('/auth/logout').flush({}, { status: 500, statusText: 'Server Error' });
    await expect(done).rejects.toBeTruthy();
    expect(kept()).toBe('dark');
    expect(attribute()).toBe('dark');
  });

  it('UC-WEB-26: Sign out everywhere resets a kept dark theme', async () => {
    const { themes, session } = setup();
    themes.use('dark');
    const done = session.endAll();
    http().expectOne('/api/v1/sessions/end-all').flush(null);
    await done;
    expect(kept()).toBe('light');
  });

  it('UC-WEB-26: a session found expired resets a kept dark theme', () => {
    const { h, themes } = setup();
    themes.use('dark');
    TestBed.inject(HttpClient).get('/api/v1/tasks').subscribe({ error: () => undefined });
    http().expectOne('/api/v1/tasks').flush({}, { status: 401, statusText: 'Unauthorized' });
    expect(h.assigned).toEqual(['/auth/login']);
    expect(kept()).toBe('light');
    expect(attribute()).toBeNull();
  });

  it('UC-WEB-26: a theme save that fails after sign-out does not bring the old theme back', () => {
    const { themes, store } = setup({ profile: { theme: 'dark' } });
    themes.use('dark');
    store.chooseTheme('system');
    const save = http().expectOne('/api/v1/profile');
    themes.use('dark');
    themes.signedOut();
    save.flush({}, { status: 500, statusText: 'Server Error' });
    expect(kept()).toBe('light');
    expect(store.themeError()).toBe('');
  });

  it('UC-WEB-26: a save still waiting at sign-out is never sent', () => {
    const { themes, store } = setup();
    store.chooseTheme('dark');
    store.chooseTheme('system');
    const first = http().expectOne((r) => r.method === 'PATCH');
    themes.signedOut();
    first.flush({ ...profile, theme: 'dark' });
    http().expectNone((r) => r.method === 'PATCH');
  });

  it('UC-WEB-26: with storage blocked, signing out still turns a dark page light', () => {
    const { themes } = setup();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    themes.use('dark');
    expect(attribute()).toBe('dark');
    themes.signedOut();
    expect(attribute()).toBeNull();
  });

  it('UC-WEB-24: asking the store for the theme already in use sends nothing', () => {
    const { store } = setup({ profile: { theme: 'dark' } });
    store.chooseTheme('dark');
    http().expectNone(() => true);
  });
});
