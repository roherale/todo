/// <reference types="node" />
import { existsSync, readFileSync } from 'node:fs';

// Layout cannot be measured here; these read the rules that the rendered checks then look at.
const read = (path: string) => readFileSync(path, 'utf8');

describe('bars that stay in view', () => {
  it('UC-WEB-30: the top bar is sticky and slims to 48px on a screen 500px tall or less', () => {
    const app = read('src/app/app.scss');
    expect(app).toMatch(/mat-toolbar \{ position: sticky; top: 0;/);
    expect(app).toMatch(/@media \(max-height: 500px\) \{\s*mat-toolbar \{ min-height: 48px;/);
  });

  it('UC-WEB-30: the selection bar sticks under the top bar, and is pinned to the bottom at 640px or less with room left under the list', () => {
    const bar = read('src/app/shared/bulk-bar.scss');
    expect(bar).toContain(':host { display: block; position: sticky; top: var(--todo-bar);');
    expect(bar).toMatch(/@media \(max-width: 640px\) \{[^@]*\.bar \{ position: fixed; left: 0; right: 0; bottom: 0;/);
    expect(read('src/styles.scss')).toContain('body:has(app-bulk-bar .bar) main { padding-bottom: 76px; }');
  });
});

describe('licence texts', () => {
  it('UC-WEB-31: the licence texts of the icon artwork and the fonts are among the files the app publishes', () => {
    expect(read('public/licenses/icons-apache-2.0.txt')).toContain('Apache License');
    for (const file of ['archivo-ofl.txt', 'archivo-narrow-ofl.txt']) {
      expect(read(`public/licenses/${file}`)).toContain('SIL OPEN FONT LICENSE Version 1.1');
    }
    expect(existsSync('public/licenses/README.txt')).toBe(true);
  });
});
