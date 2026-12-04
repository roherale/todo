import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { buildTestApp, testConfig } from './helpers.js';

const webDir = fileURLToPath(new URL('../../web/dist/web/browser', import.meta.url));
const ctx = buildTestApp(undefined, testConfig({ WEB_DIST_DIR: webDir }));
afterAll(async () => {
  await ctx.database.pool.end();
});

describe('licence texts served with the built web app', () => {
  it.each([
    ['icons-apache-2.0.txt', 'Apache License'],
    ['archivo-ofl.txt', 'SIL OPEN FONT LICENSE'],
    ['archivo-narrow-ofl.txt', 'SIL OPEN FONT LICENSE'],
  ])('UC-WEB-31: /licenses/%s is served as plain text without signing in', async (file, words) => {
    const res = await request(ctx.app).get(`/licenses/${file}`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/plain/);
    expect(res.text).toContain(words);
  });
});
