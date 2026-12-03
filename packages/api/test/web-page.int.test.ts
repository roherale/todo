import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { cspAllows, loadedAssets, tagsOf } from '../../../scripts/ci/check-web-build.js';
import { buildTestApp, testConfig } from './helpers.js';

const webDir = fileURLToPath(new URL('../../web/dist/web/browser', import.meta.url));
const ctx = buildTestApp(undefined, testConfig({ WEB_DIST_DIR: webDir }));
afterAll(async () => {
  await ctx.database.pool.end();
});

describe('built web page served by the API', () => {
  it('UC-DEPLOY-15: the web build exists (it is built before the tests run, never skipped)', () => {
    expect(existsSync(`${webDir}/index.html`), `no build output in ${webDir}; run the web build first`).toBe(true);
  });

  it('UC-DEPLOY-15: under the header of the real response, every script and stylesheet is allowed, same-origin and served with the right type', async () => {
    const page = await request(ctx.app).get('/');
    expect(page.status).toBe(200);
    expect(page.headers['content-type']).toMatch(/text\/html/);
    const csp = page.headers['content-security-policy'];
    expect(typeof csp, 'the page is served without a security header').toBe('string');
    const html = page.text;
    const { scripts, styles } = loadedAssets(html);
    expect(scripts.length, 'the page loads no script').toBeGreaterThan(0);
    expect(styles.length, 'the page loads no stylesheet').toBeGreaterThan(0);

    // What the page needs from the header.
    const tags = tagsOf(html);
    const inlineScripts = tags.filter((t) => t.name === 'script' && !t.attrs.has('src'));
    const inlineStyles = tags.filter((t) => t.name === 'style');
    const handlers = tags.flatMap((t) => [...t.attrs.keys()].filter((k) => /^on[a-z]/.test(k)));
    expect(cspAllows(csp as string, 'script-src', 'same-origin')).toBe(true);
    expect(cspAllows(csp as string, 'style-src', 'same-origin')).toBe(true);
    if (inlineScripts.length > 0 || handlers.length > 0) expect(cspAllows(csp as string, 'script-src', 'inline'), 'the page runs inline code the header blocks').toBe(true);
    if (inlineStyles.length > 0) expect(cspAllows(csp as string, 'style-src', 'inline'), 'the page has inline styles the header blocks').toBe(true);

    // A stylesheet that only a script can switch on stays off when the header blocks that script.
    for (const link of tags.filter((t) => t.name === 'link' && (t.attrs.get('rel') ?? '').toLowerCase().split(/\s+/).includes('stylesheet'))) {
      const media = (link.attrs.get('media') ?? '').trim().toLowerCase();
      if (!['', 'all', 'screen'].includes(media)) expect(cspAllows(csp as string, 'script-src', 'inline'), `${link.attrs.get('href')} waits for a script the header blocks`).toBe(true);
    }

    for (const path of scripts) {
      const res = await request(ctx.app).get(path);
      expect(res.status, path).toBe(200);
      expect(res.headers['content-type'], path).toMatch(/javascript/);
    }
    for (const path of styles) {
      const res = await request(ctx.app).get(path);
      expect(res.status, path).toBe(200);
      expect(res.headers['content-type'], path).toMatch(/text\/css/);
    }
  });
});
