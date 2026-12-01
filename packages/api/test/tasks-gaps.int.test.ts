import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import type { Task } from '@todo/shared';
import { bearer, buildTestApp, createUser } from './helpers.js';

// Additional task tests for behaviour the original tests leave loose: what counts as a valid ref,
// the end of a page, and completedAt when the status does not change.

const ctx = buildTestApp();
afterAll(async () => {
  await ctx.database.pool.end();
});

const app = () => request(ctx.app);
const as = (owner: string) => bearer(owner);

async function createTask(owner: string, body: object): Promise<Task> {
  const res = await app().post('/api/v1/tasks').set(as(owner)).send(body);
  expect(res.status).toBe(201);
  return res.body as Task;
}

describe('refs', () => {
  it('UC-TASK-07: a UUID ref in capitals finds the task, and anything around a UUID or number is a 404', async () => {
    const owner = await createUser(ctx.database);
    const tasks: Task[] = [];
    for (let i = 0; i < 12; i++) tasks.push(await createTask(owner, { title: `t${i}` }));
    const target = tasks[4] as Task;
    expect(target.number).toBe(5);

    const upper = await app().get(`/api/v1/tasks/${target.id.toUpperCase()}`).set(as(owner));
    expect(upper.status).toBe(200);
    expect((upper.body as Task).id).toBe(target.id);

    for (const ref of [`x${target.id}`, `${target.id}x`, ` ${target.id}`, 'x5', '5x', '05', '0', '-5', '5.0', '1234567890']) {
      const res = await app().get(`/api/v1/tasks/${encodeURIComponent(ref)}`).set(as(owner));
      expect(res.status, ref).toBe(404);
    }
    expect((await app().get('/api/v1/tasks/5').set(as(owner))).status).toBe(200);
    expect((await app().get('/api/v1/tasks/12').set(as(owner))).status).toBe(200);
  });

  it('UC-TASK-07: a well-formed UUID that belongs to nobody returns 404', async () => {
    const owner = await createUser(ctx.database);
    expect((await app().get(`/api/v1/tasks/${randomUUID()}`).set(as(owner))).status).toBe(404);
  });
});

describe('pages', () => {
  it('UC-TASK-12: exactly one full page has no nextCursor, and one task more has one that leads to the last task', async () => {
    const owner = await createUser(ctx.database);
    for (let i = 0; i < 10; i++) await createTask(owner, { title: `t${i}` });
    const full = await app().get('/api/v1/tasks?limit=10').set(as(owner));
    expect(full.status).toBe(200);
    expect(full.body.items).toHaveLength(10);
    expect(full.body.nextCursor).toBeNull();

    const extra = await createTask(owner, { title: 'eleventh' });
    const first = await app().get('/api/v1/tasks?limit=10').set(as(owner));
    expect(first.body.items).toHaveLength(10);
    expect(first.body.nextCursor).toBeTruthy();
    const second = await app().get(`/api/v1/tasks?limit=10&cursor=${first.body.nextCursor as string}`).set(as(owner));
    expect(second.body.items).toHaveLength(1);
    expect(second.body.nextCursor).toBeNull();
    const seen = [...first.body.items, ...second.body.items].map((t: Task) => t.id);
    expect(new Set(seen).size).toBe(11);
    expect(seen).toContain(extra.id);
  });
});

describe('completedAt when the status does not change', () => {
  it('UC-TASK-17: sending the status a task already has leaves completedAt exactly as it was', async () => {
    const owner = await createUser(ctx.database);
    const done = await createTask(owner, { title: 'done already', status: 'completed' });
    expect(done.completedAt).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const same = await app().patch(`/api/v1/tasks/${done.id}`).set(as(owner)).send({ status: 'completed', title: 'renamed' });
    expect(same.status).toBe(200);
    expect(same.body.title).toBe('renamed');
    expect(same.body.completedAt).toBe(done.completedAt);

    const open = await createTask(owner, { title: 'still open' });
    const again = await app().patch(`/api/v1/tasks/${open.id}`).set(as(owner)).send({ status: 'new' });
    expect(again.status).toBe(200);
    expect(again.body.completedAt).toBeNull();
  });
});
