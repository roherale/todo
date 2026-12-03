import { readdirSync, readFileSync } from 'node:fs';
import pg from 'pg';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import {
  bearer,
  buildTestApp,
  COOKIE_NAME,
  createUser,
  createWebSession,
  emailOf,
  signer,
  testConfig,
  TEST_DATABASE_URL,
  workosIdOf,
  WEB_HEADERS,
} from './helpers.js';

const ctx = buildTestApp(undefined, testConfig({ CLI_CLIENT_ID: 'cli-client', ALLOWED_SIGNUP_EMAILS: 'theme-new@example.test' }));
const admin = new pg.Pool({ connectionString: TEST_DATABASE_URL });
const created: string[] = [];
afterAll(async () => {
  for (const name of created) await admin.query(`drop database if exists "${name}" with (force)`);
  await admin.end();
  await ctx.database.pool.end();
});

const app = () => request(ctx.app);
async function webUser() {
  const id = await createUser(ctx.database);
  const web = { cookie: `${COOKIE_NAME}=${await createWebSession(ctx.database, id)}`, ...WEB_HEADERS };
  return { id, web };
}
const profileOf = async (id: string) => (await app().get('/api/v1/profile').set(bearer(id))).body;

describe('the theme in the profile', () => {
  it('UC-PROFILE-13: a new user gets light, at sign-up and when read back', async () => {
    const sub = `theme|${Date.now()}`;
    const authorization = `Bearer ${signer.signToken({ sub, email: 'theme-new@example.test' })}`;
    const created = await app().post('/api/v1/profile').set({ authorization }).send({ displayName: 'Ana', timezone: 'UTC' });
    expect([created.status, created.body.theme]).toEqual([201, 'light']);
    expect((await app().get('/api/v1/profile').set({ authorization })).body.theme).toBe('light');
  });

  it('UC-PROFILE-13: PATCH accepts light, dark and system, returns the updated profile, and keeps the choice', async () => {
    const { id, web } = await webUser();
    for (const theme of ['dark', 'system', 'light', 'dark']) {
      const before = await profileOf(id);
      await new Promise((r) => setTimeout(r, 5));
      const res = await app().patch('/api/v1/profile').set(web).send({ theme });
      expect([res.status, res.body.theme]).toEqual([200, theme]);
      expect(res.body.updatedAt > before.updatedAt).toBe(true);
      expect(await profileOf(id)).toEqual(res.body);
    }
  });

  it('UC-PROFILE-13: a change to something else keeps the saved theme, and choosing a theme changes no other user', async () => {
    const a = await webUser();
    const b = await webUser();
    await app().patch('/api/v1/profile').set(a.web).send({ theme: 'dark' });
    await app().patch('/api/v1/profile').set(a.web).send({ pageSize: 25 });
    expect(await profileOf(a.id)).toMatchObject({ theme: 'dark', pageSize: 25 });
    expect((await profileOf(b.id)).theme).toBe('light');
  });

  it('UC-PROFILE-13: any other value, null or a non-string returns 400 and nothing changes', async () => {
    const { id, web } = await webUser();
    await app().patch('/api/v1/profile').set(web).send({ theme: 'dark' });
    const before = await profileOf(id);
    for (const theme of ['Light', 'DARK', 'auto', '', ' dark', null, 1, true, ['dark'], {}]) {
      const res = await app().patch('/api/v1/profile').set(web).send({ displayName: 'Should not apply', theme });
      expect(res.status, JSON.stringify(theme)).toBe(400);
    }
    expect(await profileOf(id)).toEqual(before);
  });

  it('UC-PROFILE-13: a command line tool token and an MCP token cannot change it', async () => {
    const id = await createUser(ctx.database);
    const before = await profileOf(id);
    for (const clientId of ['cli-client', 'some-mcp-client']) {
      const authorization = `Bearer ${signer.signToken({ sub: workosIdOf(id), email: emailOf(id), clientId })}`;
      expect((await app().patch('/api/v1/profile').set({ authorization }).send({ theme: 'dark' })).status, clientId).toBe(403);
    }
    expect(await profileOf(id)).toEqual(before);
  });

  it('UC-PROFILE-13: a user that existed before the field was added reads light after the migration', async () => {
    const folder = new URL('../drizzle/', import.meta.url);
    const files = readdirSync(folder).filter((f) => f.endsWith('.sql')).sort();
    const at = files.findIndex((f) => f.includes('add_users_theme'));
    expect(at).toBeGreaterThan(0);

    const name = `theme_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    await admin.query(`create database "${name}"`);
    created.push(name);
    const url = new URL(TEST_DATABASE_URL);
    url.pathname = `/${name}`;
    const db = new pg.Pool({ connectionString: url.toString() });
    try {
      const apply = async (file: string) => {
        for (const statement of readFileSync(new URL(file, folder), 'utf8').split('--> statement-breakpoint')) await db.query(statement);
      };
      for (const file of files.slice(0, at)) await apply(file);
      await db.query(
        "insert into users (id, workos_user_id, email, display_name, timezone) values (gen_random_uuid(), 'old', 'old@example.test', 'Old', 'UTC')",
      );
      await apply(files[at]!);
      expect((await db.query('select theme from users')).rows).toEqual([{ theme: 'light' }]);
    } finally {
      await db.end();
    }
  });
});
