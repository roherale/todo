import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Task } from '@todo/shared';
import { bearer, buildTestApp, createUser } from './helpers.js';

// Additional isolation tests: they cover cases the original isolation tests cannot fail on
// (colliding task numbers on writes, filters that never match, trash cursors, ownerId on PATCH).

const ctx = buildTestApp();
afterAll(async () => {
  await ctx.database.pool.end();
});

let A: string;
let B: string;
const as = (owner: string) => bearer(owner);
const app = () => request(ctx.app);

async function createTask(owner: string, body: Record<string, unknown>): Promise<Task> {
  const res = await app().post('/api/v1/tasks').set(as(owner)).send(body);
  expect(res.status).toBe(201);
  return res.body as Task;
}
const read = async (owner: string, ref: string | number): Promise<Task> =>
  (await app().get(`/api/v1/tasks/${ref}`).set(as(owner))).body as Task;

beforeAll(async () => {
  A = await createUser(ctx.database);
  B = await createUser(ctx.database);
});

describe('colliding task numbers', () => {
  it('UC-ISO-01: with number 1 on both sides, B\'s PATCH, trash, restore and purge by number touch only B\'s task', async () => {
    const aOne = await createTask(A, { title: 'a-one', notes: 'a-notes' });
    const aTwo = await createTask(A, { title: 'a-two' });
    await app().delete(`/api/v1/tasks/${aOne.id}`).set(as(A)); // A's #1 is in the trash
    const aOneTrashed = await read(A, aOne.id);
    const bOne = await createTask(B, { title: 'b-one' });
    expect(aOne.number).toBe(1);
    expect(bOne.number).toBe(1);

    // B's #1 is live: restore and purge by number must be refused, not applied to A's trashed #1.
    expect((await app().post('/api/v1/tasks/1/restore').set(as(B))).status).toBe(409);
    expect((await app().delete('/api/v1/tasks/1?permanent=true').set(as(B))).status).toBe(409);
    expect(await read(A, aOne.id)).toEqual(aOneTrashed);

    // PATCH by number changes B's task only.
    const patched = await app().patch('/api/v1/tasks/1').set(as(B)).send({ title: 'b-renamed' });
    expect(patched.status).toBe(200);
    expect((patched.body as Task).id).toBe(bOne.id);
    expect(await read(A, aOne.id)).toEqual(aOneTrashed);
    expect(await read(B, bOne.id)).toMatchObject({ title: 'b-renamed' });

    // Trash by number trashes B's task only.
    expect((await app().delete('/api/v1/tasks/1').set(as(B))).status).toBe(204);
    expect((await read(B, bOne.id)).deletedAt).not.toBeNull();
    expect(await read(A, aOne.id)).toEqual(aOneTrashed);
    expect(await read(A, aTwo.id)).toEqual(aTwo);

    // Restore and purge by number now act on B's trashed #1 and still leave A alone.
    expect((await app().post('/api/v1/tasks/1/restore').set(as(B))).status).toBe(200);
    expect((await read(B, bOne.id)).deletedAt).toBeNull();
    expect((await app().delete('/api/v1/tasks/1').set(as(B))).status).toBe(204);
    expect((await app().delete('/api/v1/tasks/1?permanent=true').set(as(B))).status).toBe(204);
    expect((await app().get(`/api/v1/tasks/${bOne.id}`).set(as(B))).status).toBe(404);
    expect(await read(A, aOne.id)).toEqual(aOneTrashed);
    expect(await read(A, aTwo.id)).toEqual(aTwo);
  });
});

describe('lists and cursors', () => {
  it('UC-ISO-02: a dueBefore filter that A\'s tasks match still returns none of them to B', async () => {
    const due = '2030-01-01T10:00:00Z';
    const aDue = await createTask(A, { title: 'a-due', dueAt: due });
    const bDue = await createTask(B, { title: 'b-due', dueAt: due });
    const aList = (await app().get('/api/v1/tasks?dueBefore=2031-01-01T00:00:00Z').set(as(A))).body.items as Task[];
    expect(aList.map((t) => t.id)).toContain(aDue.id); // the filter does match A's task
    const bList = (await app().get('/api/v1/tasks?dueBefore=2031-01-01T00:00:00Z').set(as(B))).body.items as Task[];
    expect(bList.map((t) => t.id)).toContain(bDue.id);
    expect(bList.every((t) => t.ownerId === B)).toBe(true);
    expect(bList.map((t) => t.id)).not.toContain(aDue.id);
  });

  it('UC-ISO-02: B\'s trash list never includes A\'s trashed tasks, even with a limit and status filter', async () => {
    const aTrashed: Task[] = [];
    for (let i = 0; i < 12; i++) {
      const t = await createTask(A, { title: `a-trash-${i}` });
      await app().delete(`/api/v1/tasks/${t.id}`).set(as(A));
      aTrashed.push(t);
    }
    const bTrashed = await createTask(B, { title: 'b-trash' });
    await app().delete(`/api/v1/tasks/${bTrashed.id}`).set(as(B));
    const aIds = new Set(aTrashed.map((t) => t.id));
    for (const url of ['/api/v1/trash?limit=10', '/api/v1/trash?limit=100&status=new']) {
      const res = await app().get(url).set(as(B));
      expect(res.status, url).toBe(200);
      const items = res.body.items as Task[];
      expect(items.map((t) => t.id), url).toContain(bTrashed.id);
      for (const t of items) expect(aIds.has(t.id), url).toBe(false);
    }
  });

  it('UC-ISO-05: a cursor from A\'s trash list, used by B on the trash list, returns none of A\'s tasks', async () => {
    for (let i = 0; i < 11; i++) {
      const t = await createTask(A, { title: `a-cursor-${i}` });
      await app().delete(`/api/v1/tasks/${t.id}`).set(as(A));
    }
    const page = await app().get('/api/v1/trash?limit=10').set(as(A));
    expect(page.status).toBe(200);
    const cursor = page.body.nextCursor as string;
    expect(cursor).toBeTruthy();
    const aIds = new Set((page.body.items as Task[]).map((t) => t.id));
    const res = await app().get(`/api/v1/trash?cursor=${cursor}&limit=100`).set(as(B));
    expect([200, 400]).toContain(res.status);
    if (res.status === 200) {
      const items = res.body.items as Task[];
      expect(items.every((t) => t.ownerId === B)).toBe(true);
      for (const t of items) expect(aIds.has(t.id)).toBe(false);
    }
  });
});

describe('ownerId in a body', () => {
  it('UC-ISO-07: a PATCH carrying ownerId is refused and the task stays B\'s and invisible to A', async () => {
    const mine = await createTask(B, { title: 'stays-with-b' });
    const res = await app().patch(`/api/v1/tasks/${mine.id}`).set(as(B)).send({ ownerId: A, title: 'moved?' });
    expect(res.status).toBe(400);
    const after = await read(B, mine.id);
    expect(after.ownerId).toBe(B);
    expect(after.title).toBe('stays-with-b');
    expect((await app().get(`/api/v1/tasks/${mine.id}`).set(as(A))).status).toBe(404);
    const aList = (await app().get('/api/v1/tasks?limit=100').set(as(A))).body.items as Task[];
    expect(aList.map((t) => t.id)).not.toContain(mine.id);
  });

  it('UC-ISO-07: a POST carrying ownerId creates nothing for either user', async () => {
    const before = (await app().get('/api/v1/tasks?limit=100').set(as(A))).body.items as Task[];
    const res = await app().post('/api/v1/tasks').set(as(B)).send({ title: 'sneaky', ownerId: A });
    expect(res.status).toBe(400);
    const after = (await app().get('/api/v1/tasks?limit=100').set(as(A))).body.items as Task[];
    expect(after.map((t) => t.id)).toEqual(before.map((t) => t.id));
    const bList = (await app().get('/api/v1/tasks?limit=100').set(as(B))).body.items as Task[];
    expect(bList.map((t) => t.title)).not.toContain('sneaky');
  });
});
