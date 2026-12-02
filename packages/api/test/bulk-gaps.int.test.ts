import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import type { Task } from '@todo/shared';
import { createTasksRepository } from '../src/modules/tasks/tasks.repository.js';
import { bearer, buildTestApp, COOKIE_NAME, createUser, createWebSession, WEB_HEADERS } from './helpers.js';

// Additional tests for the bulk actions: the repository methods on their own (owner condition,
// UC-ISO-08) and the row lock that makes a bulk request all-or-nothing (UC-TRASH-14).

const ctx = buildTestApp();
afterAll(async () => {
  await ctx.database.pool.end();
});

const app = () => request(ctx.app);
const repo = createTasksRepository(ctx.database.db);

async function createTask(owner: string, title: string): Promise<Task> {
  const res = await app().post('/api/v1/tasks').set(bearer(owner)).send({ title });
  expect(res.status).toBe(201);
  return res.body as Task;
}
const read = async (owner: string, id: string): Promise<Task> =>
  (await app().get(`/api/v1/tasks/${id}`).set(bearer(owner))).body as Task;

describe('bulk repository methods require the owner', () => {
  it('UC-ISO-08: findMany, trashMany, restoreMany and purgeMany with the wrong owner find and change nothing', async () => {
    const victim = await createUser(ctx.database);
    const stranger = await createUser(ctx.database);
    const live = await createTask(victim, 'live');
    const trashed = await createTask(victim, 'trashed');
    await app().delete(`/api/v1/tasks/${trashed.id}`).set(bearer(victim));
    const before = [await read(victim, live.id), await read(victim, trashed.id)];
    const ids = [live.id, trashed.id];
    const at = new Date('2030-01-01T00:00:00Z');

    expect(await repo.findMany(stranger, ids, ctx.database.db)).toEqual([]);
    await repo.trashMany(stranger, ids, at, ctx.database.db);
    await repo.restoreMany(stranger, ids, at, ctx.database.db);
    await repo.purgeMany(stranger, ids, ctx.database.db);

    expect([await read(victim, live.id), await read(victim, trashed.id)]).toEqual(before);
    // The right owner still works, so the calls above were not no-ops for another reason.
    expect((await repo.findMany(victim, ids, ctx.database.db)).map((t) => t.id).sort()).toEqual([...ids].sort());
  });

  it('UC-ISO-08: with the right owner each bulk method changes only the named tasks', async () => {
    const owner = await createUser(ctx.database);
    const named = await createTask(owner, 'named');
    const other = await createTask(owner, 'not named');
    const at = new Date('2030-01-01T00:00:00Z');
    await repo.trashMany(owner, [named.id], at, ctx.database.db);
    expect((await read(owner, named.id)).deletedAt).toBe(at.toISOString());
    expect((await read(owner, other.id)).deletedAt).toBeNull();
    await repo.restoreMany(owner, [named.id], at, ctx.database.db);
    expect((await read(owner, named.id)).deletedAt).toBeNull();
    await repo.trashMany(owner, [named.id], at, ctx.database.db);
    await repo.purgeMany(owner, [named.id], ctx.database.db);
    expect((await app().get(`/api/v1/tasks/${named.id}`).set(bearer(owner))).status).toBe(404);
    expect((await read(owner, other.id)).id).toBe(other.id);
  });
});

describe('bulk requests lock the tasks they name', () => {
  it('UC-TRASH-14: a bulk request waits for another transaction that holds one of its tasks, then sees the result of that transaction', async () => {
    const owner = await createUser(ctx.database);
    const web = { cookie: `${COOKIE_NAME}=${await createWebSession(ctx.database, owner)}`, ...WEB_HEADERS };
    const a = await createTask(owner, 'a');
    const b = await createTask(owner, 'b');

    const holder = await ctx.database.pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM tasks WHERE id = $1 FOR UPDATE', [b.id]);
      let finished = false;
      const pending = app()
        .post('/api/v1/tasks/bulk/trash')
        .set(web)
        .send({ refs: [a.id, b.id] })
        .then((res) => {
          finished = true;
          return res;
        });
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(finished, 'the request must wait while another transaction holds a named task').toBe(false);
      expect((await read(owner, a.id)).deletedAt).toBeNull();

      await holder.query('DELETE FROM tasks WHERE id = $1', [b.id]);
      await holder.query('COMMIT');
      const res = await pending;
      // b was deleted by the other transaction, so the whole request is refused and a stays as it was.
      expect(res.status).toBe(404);
      expect((await read(owner, a.id)).deletedAt).toBeNull();
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined);
      holder.release();
    }
  });
});

describe('a request body that is not valid JSON or is too large', () => {
  it('UC-OPS-08: on task and profile endpoints a broken body is 400 and an oversized one is 413, with a generic body that does not echo the input, and nothing changes', async () => {
    const owner = await createUser(ctx.database);
    const task = await createTask(owner, 'untouched');
    const api = bearer(owner);
    const web = { cookie: `${COOKIE_NAME}=${await createWebSession(ctx.database, owner)}`, ...WEB_HEADERS };
    const json = { 'content-type': 'application/json' };
    const secret = 'secret-marker-4711';
    const huge = JSON.stringify({ title: 'x'.repeat(200_000), notes: secret });
    const profileBefore = (await app().get('/api/v1/profile').set(api)).body;

    const requests = [
      { name: 'POST /tasks', send: (body: string) => app().post('/api/v1/tasks').set({ ...api, ...json }).send(body) },
      { name: 'PATCH /tasks/:ref', send: (body: string) => app().patch(`/api/v1/tasks/${task.id}`).set({ ...api, ...json }).send(body) },
      { name: 'PATCH /profile', send: (body: string) => app().patch('/api/v1/profile').set({ ...web, ...json }).send(body) },
    ];
    for (const { name, send } of requests) {
      const broken = await send(`{"title": "${secret}", "status": `);
      expect([name, broken.status]).toEqual([name, 400]);
      const large = await send(huge);
      expect([name, large.status]).toEqual([name, 413]);
      for (const res of [broken, large]) {
        expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
        expect(JSON.stringify(res.body)).not.toContain(secret);
        expect(JSON.stringify(res.body)).not.toContain('xxxxxxxx');
      }
    }

    const list = await app().get('/api/v1/tasks').set(api);
    expect((list.body.items as Task[]).map((t) => t.title)).toEqual(['untouched']);
    expect(await read(owner, task.id)).toEqual(task);
    expect((await app().get('/api/v1/profile').set(api)).body).toEqual(profileBefore);
  });
});
