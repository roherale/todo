import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { TASK_STATUSES, type Task, type TaskStatus } from '@todo/shared';
import { bearer, buildTestApp, createUser, setProfile } from './helpers.js';

const ctx = buildTestApp();
afterAll(async () => {
  await ctx.database.pool.end();
});

const as = (owner: string, extra: Record<string, string> = {}) => bearer(owner, extra);
const newOwner = (profile: { timezone?: string; pageSize?: number } = {}) => createUser(ctx.database, profile);

async function create(owner: string, body: object = { title: 'task' }, extra: Record<string, string> = {}) {
  return request(ctx.app).post('/api/v1/tasks').set(as(owner, extra)).send(body);
}
async function createTask(owner: string, body: object = { title: 'task' }, extra: Record<string, string> = {}): Promise<Task> {
  const res = await create(owner, body, extra);
  expect(res.status).toBe(201);
  return res.body as Task;
}
const patch = (owner: string, ref: string | number, body: object, extra: Record<string, string> = {}) =>
  request(ctx.app).patch(`/api/v1/tasks/${ref}`).set(as(owner, extra)).send(body);

describe('create', () => {
  it('UC-TASK-01: returns 201 with a UUIDv7 id, a number, and the caller as owner', async () => {
    const owner = await newOwner();
    const res = await create(owner, { title: 'Buy milk' });
    expect(res.status).toBe(201);
    expect(res.body.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(res.body.number).toBe(1);
    expect(res.body.ownerId).toBe(owner);
    expect(res.body.title).toBe('Buy milk');
  });

  it('UC-TASK-02: status defaults to new', async () => {
    const task = await createTask(await newOwner());
    expect(task.status).toBe('new');
  });

  it('UC-TASK-03: bad titles return 400', async () => {
    const owner = await newOwner();
    for (const title of [undefined, '', '   ', 'a'.repeat(201)]) {
      expect((await create(owner, { title })).status).toBe(400);
    }
    const trimmed = await createTask(owner, { title: '  padded  ' });
    expect(trimmed.title).toBe('padded');
  });

  it('UC-TASK-04: notes are optional, up to 10,000 characters', async () => {
    const owner = await newOwner();
    expect((await createTask(owner, { title: 'x', notes: 'n'.repeat(10_000) })).notes).toHaveLength(10_000);
    expect((await create(owner, { title: 'x', notes: 'n'.repeat(10_001) })).status).toBe(400);
    expect((await createTask(owner)).notes).toBeNull();
  });

  it('UC-TASK-05: numbers go 1, 2, 3 per user and each user has their own #1', async () => {
    const a = await newOwner();
    const b = await newOwner();
    const numbers = [(await createTask(a)).number, (await createTask(a)).number, (await createTask(a)).number];
    expect(numbers).toEqual([1, 2, 3]);
    expect((await createTask(b)).number).toBe(1);
  });

  it('UC-TASK-05: concurrent creates by one user get distinct consecutive numbers', async () => {
    const owner = await newOwner();
    const results = await Promise.all(Array.from({ length: 8 }, () => createTask(owner)));
    expect(results.map((t) => t.number).sort((x, y) => x - y)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('UC-TASK-06: read-only and unknown fields return 400', async () => {
    const owner = await newOwner();
    const fields = ['id', 'ownerId', 'number', 'deletedAt', 'completedAt', 'createdAt', 'updatedAt', 'bogus'];
    for (const field of fields) {
      const res = await create(owner, { title: 'x', [field]: field === 'number' ? 5 : 'v' });
      expect(res.status, field).toBe(400);
    }
  });
});

describe('overdue filter with status', () => {
  it('UC-TASK-16: with ?status= also given, the status filter alone decides, so completed tasks can be listed', async () => {
    const owner = await newOwner();
    const done = await createTask(owner, { title: 'done', dueAt: '2020-01-01T00:00:00Z', status: 'completed' });
    await createTask(owner, { title: 'open', dueAt: '2020-01-01T00:00:00Z' });
    await createTask(owner, { title: 'done later', dueAt: '2999-01-01T00:00:00Z', status: 'completed' });
    const res = await request(ctx.app)
      .get('/api/v1/tasks?status=completed&dueBefore=2021-01-01T00:00:00Z')
      .set(as(owner));
    expect(res.body.items.map((t: Task) => t.id)).toEqual([done.id]);
  });

  it('UC-TASK-16: ?status=queued&dueBefore=X returns only queued tasks due before X', async () => {
    const owner = await newOwner();
    const queued = await createTask(owner, { title: 'q', dueAt: '2020-01-01T00:00:00Z', status: 'queued' });
    await createTask(owner, { title: 'n', dueAt: '2020-01-01T00:00:00Z' });
    const res = await request(ctx.app).get('/api/v1/tasks?status=queued&dueBefore=2021-01-01T00:00:00Z').set(as(owner));
    expect(res.body.items.map((t: Task) => t.id)).toEqual([queued.id]);
  });
});

describe('all-day date source', () => {
  it('UC-TASK-18: D is the date written in the dueAt string, whatever its offset', async () => {
    const owner = await newOwner({ timezone: 'Asia/Tokyo' });
    const tz = {};
    const task = await createTask(owner, { title: 'x', dueAt: '2026-11-28T23:30:00-06:00', dueAllDay: true }, tz);
    expect(task.dueAt).toBe('2026-11-28T14:59:59.000Z');
  });

  it('UC-TASK-18: switching a timed task to all-day without a new dueAt uses its local date in the profile timezone', async () => {
    const owner = await newOwner({ timezone: 'Asia/Tokyo' });
    const tz = {};
    const task = await createTask(owner, { title: 'x', dueAt: '2026-11-28T20:00:00Z' }, tz);
    const res = await patch(owner, task.id, { dueAllDay: true }, tz);
    expect(res.body).toMatchObject({ dueAt: '2026-11-29T14:59:59.000Z', dueAllDay: true });
  });
});

describe('create edge cases', () => {
  it('UC-TASK-17: creating a task already completed sets completedAt, otherwise it stays empty', async () => {
    const owner = await newOwner();
    expect((await createTask(owner, { title: 'x', status: 'completed' })).completedAt).not.toBeNull();
    expect((await createTask(owner, { title: 'x', status: 'queued' })).completedAt).toBeNull();
  });

  it('UC-TASK-14: dueAllDay without a dueAt returns 400 on create', async () => {
    expect((await create((await newOwner()), { title: 'x', dueAllDay: true })).status).toBe(400);
  });
});

describe('read and update', () => {
  it('UC-TASK-07: GET finds a task by UUID or by number; unknown refs return 404', async () => {
    const owner = await newOwner();
    const task = await createTask(owner, { title: 'find me' });
    const byId = await request(ctx.app).get(`/api/v1/tasks/${task.id}`).set(as(owner));
    const byNumber = await request(ctx.app).get(`/api/v1/tasks/${task.number}`).set(as(owner));
    expect(byId.body).toEqual(task);
    expect(byNumber.body).toEqual(task);
    for (const ref of ['999', randomUUID(), 'not-a-ref']) {
      expect((await request(ctx.app).get(`/api/v1/tasks/${ref}`).set(as(owner))).status).toBe(404);
    }
  });

  it('UC-TASK-08: PATCH changes any combination of fields at once and updates updatedAt', async () => {
    const owner = await newOwner();
    const task = await createTask(owner, { title: 'before' });
    await new Promise((r) => setTimeout(r, 5));
    const res = await patch(owner, task.number, {
      title: 'after',
      notes: 'some notes',
      status: 'in_progress',
      dueAt: '2026-12-01T10:00:00Z',
      dueAllDay: false,
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ title: 'after', notes: 'some notes', status: 'in_progress', dueAt: '2026-12-01T10:00:00.000Z' });
    expect(res.body.updatedAt > task.updatedAt).toBe(true);
  });

  it('UC-TASK-08: completing can come with other field changes in the same request', async () => {
    const owner = await newOwner();
    const task = await createTask(owner);
    const res = await patch(owner, task.id, { status: 'completed', title: 'done title', notes: 'wrapped up' });
    expect(res.body).toMatchObject({ status: 'completed', title: 'done title', notes: 'wrapped up' });
  });

  it('UC-TASK-17: completedAt is set on completing, cleared when leaving completed, and untouched otherwise', async () => {
    const owner = await newOwner();
    const task = await createTask(owner);
    const done = (await patch(owner, task.id, { status: 'completed' })).body as Task;
    expect(done.completedAt).not.toBeNull();
    const renamed = (await patch(owner, task.id, { title: 'renamed' })).body as Task;
    expect(renamed.completedAt).toBe(done.completedAt);
    const reopened = (await patch(owner, task.id, { status: 'paused' })).body as Task;
    expect(reopened.completedAt).toBeNull();
    expect(reopened.title).toBe('renamed');
  });

  it('UC-TASK-17: clients cannot set completedAt, and a PATCH leaves fields it did not include alone', async () => {
    const owner = await newOwner();
    const task = await createTask(owner, { title: 'keep', notes: 'keep notes', dueAt: '2026-12-01T10:00:00Z' });
    expect((await patch(owner, task.id, { completedAt: '2026-12-01T10:00:00Z' })).status).toBe(400);
    const res = (await patch(owner, task.id, { status: 'queued' })).body as Task;
    expect(res).toMatchObject({ title: 'keep', notes: 'keep notes', dueAt: task.dueAt, dueAllDay: false });
  });

  const pairs = TASK_STATUSES.flatMap((from) => TASK_STATUSES.filter((to) => to !== from).map((to) => [from, to] as const));
  it.each(pairs)('UC-TASK-09: status can change from %s to %s', async (from: TaskStatus, to: TaskStatus) => {
    const owner = await newOwner();
    const task = await createTask(owner, { title: 'x', status: from });
    const res = await patch(owner, task.id, { status: to });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe(to);
  });

  it('UC-TASK-09: there are exactly 20 transitions, and an unknown status returns 400', async () => {
    expect(pairs).toHaveLength(20);
    const owner = await newOwner();
    const task = await createTask(owner);
    expect((await patch(owner, task.id, { status: 'done' })).status).toBe(400);
  });
});

describe('list', () => {
  it('UC-TASK-10: lists only non-trashed tasks, filtered by status and dueBefore', async () => {
    const owner = await newOwner();
    const queued = await createTask(owner, { title: 'q', status: 'queued', dueAt: '2026-01-01T00:00:00Z' });
    const later = await createTask(owner, { title: 'later', dueAt: '2027-01-01T00:00:00Z' });
    const gone = await createTask(owner, { title: 'gone' });
    await request(ctx.app).delete(`/api/v1/tasks/${gone.id}`).set(as(owner));

    const all = await request(ctx.app).get('/api/v1/tasks').set(as(owner));
    expect(all.body.items.map((t: Task) => t.id).sort()).toEqual([queued.id, later.id].sort());

    const byStatus = await request(ctx.app).get('/api/v1/tasks?status=queued').set(as(owner));
    expect(byStatus.body.items.map((t: Task) => t.id)).toEqual([queued.id]);

    const before = await request(ctx.app).get('/api/v1/tasks?dueBefore=2026-06-01T00:00:00Z').set(as(owner));
    expect(before.body.items.map((t: Task) => t.id)).toEqual([queued.id]);
  });

  it('UC-TASK-11: newest first', async () => {
    const owner = await newOwner();
    const first = await createTask(owner, { title: '1' });
    const second = await createTask(owner, { title: '2' });
    const third = await createTask(owner, { title: '3' });
    const res = await request(ctx.app).get('/api/v1/tasks').set(as(owner));
    expect(res.body.items.map((t: Task) => t.id)).toEqual([third.id, second.id, first.id]);
  });

  it('UC-TASK-12: an invalid limit returns 400', async () => {
    const owner = await newOwner();
    for (const limit of ['0', '5', '30', '101', 'x']) {
      expect((await request(ctx.app).get(`/api/v1/tasks?limit=${limit}`).set(as(owner))).status, limit).toBe(400);
    }
  });

  it('UC-TASK-12: limit defaults to the profile page size, or 10', async () => {
    const owner = await newOwner();
    for (let i = 0; i < 12; i++) await createTask(owner, { title: `t${i}` });
    const dflt = await request(ctx.app).get('/api/v1/tasks').set(as(owner));
    expect(dflt.body.items).toHaveLength(10);
    await setProfile(ctx.database, owner, { pageSize: 25 });
    const profile = await request(ctx.app).get('/api/v1/tasks').set(as(owner));
    expect(profile.body.items).toHaveLength(12);
    expect(profile.body.nextCursor).toBeNull();
  });

  it('UC-TASK-12: following nextCursor returns every task exactly once', async () => {
    const owner = await newOwner();
    const created: string[] = [];
    for (let i = 0; i < 27; i++) created.push((await createTask(owner, { title: `t${i}` })).id);
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let guard = 0; guard < 10; guard++) {
      const url: string = `/api/v1/tasks?limit=10${cursor ? `&cursor=${cursor}` : ''}`;
      const res = await request(ctx.app).get(url).set(as(owner));
      seen.push(...res.body.items.map((t: Task) => t.id));
      cursor = res.body.nextCursor;
      if (!cursor) break;
    }
    expect(seen).toEqual([...created].reverse());
  });

  it('UC-TASK-12: a malformed cursor returns 400', async () => {
    const res = await request(ctx.app).get('/api/v1/tasks?cursor=garbage').set(as(await newOwner()));
    expect(res.status).toBe(400);
  });
});

describe('due dates', () => {
  it('UC-TASK-13: a dueAt without an offset returns 400, with an offset it is stored', async () => {
    const owner = await newOwner();
    expect((await create(owner, { title: 'x', dueAt: '2026-11-28T15:00:00' })).status).toBe(400);
    const task = await createTask(owner, { title: 'x', dueAt: '2026-11-28T15:00:00-06:00' });
    expect(task.dueAt).toBe('2026-11-28T21:00:00.000Z');
  });

  it('UC-TASK-14: an all-day due is stored as 23:59:59 on that date in the profile timezone', async () => {
    const owner = await newOwner({ timezone: 'America/Mexico_City' });
    const task = await createTask(owner, { title: 'x', dueAt: '2026-11-28T00:00:00-06:00', dueAllDay: true });
    expect(task.dueAt).toBe('2026-11-29T05:59:59.000Z');
    expect(task.dueAllDay).toBe(true);
  });

  it('UC-TASK-14: turning on dueAllDay for an existing due time keeps its local date', async () => {
    const owner = await newOwner({ timezone: 'America/Mexico_City' });
    const tz = {};
    const task = await createTask(owner, { title: 'x', dueAt: '2026-11-28T15:00:00-06:00' }, tz);
    const res = await patch(owner, task.id, { dueAllDay: true }, tz);
    expect(res.body).toMatchObject({ dueAt: '2026-11-29T05:59:59.000Z', dueAllDay: true });
    expect((await patch(owner, (await createTask(owner)).id, { dueAllDay: true })).status).toBe(400);
  });

  it('UC-TASK-15: dueAt null clears the due date and dueAllDay', async () => {
    const owner = await newOwner();
    const task = await createTask(owner, { title: 'x', dueAt: '2026-11-28T00:00:00Z', dueAllDay: true });
    const res = await patch(owner, task.id, { dueAt: null });
    expect(res.body).toMatchObject({ dueAt: null, dueAllDay: false });
  });

  it('UC-TASK-16: overdue means dueAt in the past and not completed; dueBefore uses that comparison', async () => {
    const owner = await newOwner();
    const open = await createTask(owner, { title: 'open', dueAt: '2020-01-01T00:00:00Z' });
    await createTask(owner, { title: 'done', dueAt: '2020-01-01T00:00:00Z', status: 'completed' });
    await createTask(owner, { title: 'future', dueAt: '2999-01-01T00:00:00Z' });
    const res = await request(ctx.app).get(`/api/v1/tasks?dueBefore=${new Date().toISOString()}`).set(as(owner));
    expect(res.body.items.map((t: Task) => t.id)).toEqual([open.id]);
  });
});

describe('logging', () => {
  it('UC-OPS-03: a full create, update and trash flow logs no titles, notes or auth headers', async () => {
    const owner = await newOwner();
    const headers = { ...as(owner), authorization: 'Bearer flow-secret-token', cookie: '__Host-s=flow-cookie-secret' };
    const created = await request(ctx.app).post('/api/v1/tasks').set(headers).send({ title: 'flow-title-xyz', notes: 'flow-notes-xyz' });
    await request(ctx.app).patch(`/api/v1/tasks/${created.body.id}`).set(headers).send({ title: 'flow-title-2-xyz' });
    await request(ctx.app).delete(`/api/v1/tasks/${created.body.id}`).set(headers);
    const logs = ctx.logs.lines.join('');
    expect(logs).toContain('/api/v1/tasks');
    for (const secret of ['flow-title-xyz', 'flow-title-2-xyz', 'flow-notes-xyz', 'flow-secret-token', 'flow-cookie-secret', owner]) {
      expect(logs).not.toContain(secret);
    }
  });
});

describe('several statuses at once', () => {
  const listIds = async (owner: string, query: string) => {
    const res = await request(ctx.app).get(`/api/v1/tasks${query}`).set(as(owner));
    expect(res.status, query).toBe(200);
    return (res.body.items as Task[]).map((t) => t.id);
  };

  async function oneOfEach(owner: string): Promise<Record<TaskStatus, Task>> {
    const made = {} as Record<TaskStatus, Task>;
    for (const status of TASK_STATUSES) made[status] = await createTask(owner, { title: status, status });
    return made;
  }

  it('UC-TASK-10: a repeated ?status= returns tasks with any of the given statuses', async () => {
    const owner = await newOwner();
    const t = await oneOfEach(owner);
    expect((await listIds(owner, '?status=new&status=queued')).sort()).toEqual([t.new.id, t.queued.id].sort());
    expect((await listIds(owner, '?status=paused&status=completed&status=in_progress')).sort()).toEqual(
      [t.paused.id, t.completed.id, t.in_progress.id].sort(),
    );
  });

  it('UC-TASK-10: with no ?status= every status is returned, and one status still works', async () => {
    const owner = await newOwner();
    const t = await oneOfEach(owner);
    expect((await listIds(owner, '')).sort()).toEqual(Object.values(t).map((x) => x.id).sort());
    expect(await listIds(owner, '?status=paused')).toEqual([t.paused.id]);
  });

  it('UC-TASK-10: giving the same status twice is the same as giving it once', async () => {
    const owner = await newOwner();
    const t = await oneOfEach(owner);
    expect(await listIds(owner, '?status=queued&status=queued')).toEqual([t.queued.id]);
    expect(await listIds(owner, '?status=queued&status=new&status=queued')).toEqual(await listIds(owner, '?status=new&status=queued'));
  });

  it('UC-TASK-10: an unknown or empty status value returns 400, even next to valid ones', async () => {
    const owner = await newOwner();
    for (const query of ['?status=done', '?status=', '?status=new&status=done', '?status=new&status=', '?status=new,queued']) {
      const res = await request(ctx.app).get(`/api/v1/tasks${query}`).set(as(owner));
      expect(res.status, query).toBe(400);
    }
  });

  it('UC-TASK-16: with no status, dueBefore leaves completed tasks out', async () => {
    const owner = await newOwner();
    const due = '2020-01-01T00:00:00Z';
    const open = await createTask(owner, { title: 'open', dueAt: due });
    await createTask(owner, { title: 'done', dueAt: due, status: 'completed' });
    expect(await listIds(owner, '?dueBefore=2021-01-01T00:00:00Z')).toEqual([open.id]);
  });

  it('UC-TASK-16: with several statuses and dueBefore, completed appears only when it is one of the statuses', async () => {
    const owner = await newOwner();
    const due = '2020-01-01T00:00:00Z';
    const newTask = await createTask(owner, { title: 'n', dueAt: due, status: 'new' });
    const queued = await createTask(owner, { title: 'q', dueAt: due, status: 'queued' });
    const done = await createTask(owner, { title: 'c', dueAt: due, status: 'completed' });
    await createTask(owner, { title: 'late', dueAt: '2999-01-01T00:00:00Z', status: 'new' });
    await createTask(owner, { title: 'paused', dueAt: due, status: 'paused' });
    const before = 'dueBefore=2021-01-01T00:00:00Z';
    expect((await listIds(owner, `?status=new&status=queued&${before}`)).sort()).toEqual([newTask.id, queued.id].sort());
    expect((await listIds(owner, `?status=new&status=completed&${before}`)).sort()).toEqual([newTask.id, done.id].sort());
    expect(await listIds(owner, `?status=completed&${before}`)).toEqual([done.id]);
  });

  it('UC-TASK-19: following nextCursor with several statuses returns every match once, in order, with full pages', async () => {
    const owner = await newOwner();
    const made: Task[] = [];
    for (let i = 0; i < 37; i++) made.push(await createTask(owner, { title: `t${i}`, status: TASK_STATUSES[i % 5]! }));
    const wanted = made.filter((t) => t.status === 'new' || t.status === 'paused').map((t) => t.id).reverse();
    const seen: string[] = [];
    const sizes: number[] = [];
    let cursor: string | null = null;
    do {
      const query = `?status=new&status=paused&limit=10${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
      const res = await request(ctx.app).get(`/api/v1/tasks${query}`).set(as(owner));
      expect(res.status).toBe(200);
      seen.push(...(res.body.items as Task[]).map((t) => t.id));
      sizes.push(res.body.items.length);
      cursor = res.body.nextCursor as string | null;
    } while (cursor);
    expect(seen).toEqual(wanted);
    expect(wanted.length).toBeGreaterThan(10);
    expect(sizes.slice(0, -1).every((n) => n === 10)).toBe(true);
  });

  it('UC-TASK-19: statuses, dueBefore and a cursor work together', async () => {
    const owner = await newOwner();
    const due = '2020-01-01T00:00:00Z';
    const made: Task[] = [];
    for (let i = 0; i < 24; i++) {
      made.push(await createTask(owner, { title: `t${i}`, status: i % 2 ? 'queued' : 'new', dueAt: i % 3 ? due : '2999-01-01T00:00:00Z' }));
    }
    const wanted = made.filter((t) => t.dueAt?.startsWith('2020')).map((t) => t.id).reverse();
    const first = await request(ctx.app).get('/api/v1/tasks?status=new&status=queued&dueBefore=2021-01-01T00:00:00Z&limit=10').set(as(owner));
    expect(first.body.items).toHaveLength(10);
    const second = await request(ctx.app)
      .get(`/api/v1/tasks?status=new&status=queued&dueBefore=2021-01-01T00:00:00Z&limit=10&cursor=${encodeURIComponent(first.body.nextCursor)}`)
      .set(as(owner));
    expect([...first.body.items, ...second.body.items].map((t: Task) => t.id)).toEqual(wanted);
    expect(second.body.nextCursor).toBeNull();
  });

  it('UC-TASK-19: a cursor sent with different filters gives a correct list for the new filters', async () => {
    const owner = await newOwner();
    const made: Task[] = [];
    for (let i = 0; i < 24; i++) made.push(await createTask(owner, { title: `t${i}`, status: i % 2 ? 'completed' : 'new' }));
    const first = await request(ctx.app).get('/api/v1/tasks?status=new&limit=10').set(as(owner));
    const cursor = first.body.nextCursor as string;
    const res = await request(ctx.app).get(`/api/v1/tasks?status=completed&cursor=${encodeURIComponent(cursor)}`).set(as(owner));
    expect(res.status).toBe(200);
    const lastSeen = first.body.items.at(-1).id as string;
    for (const t of res.body.items as Task[]) {
      expect(t.status).toBe('completed');
      expect(t.id < lastSeen).toBe(true);
    }
  });
});

describe('several statuses: edges', () => {
  const ids = async (owner: string, query: string) => {
    const res = await request(ctx.app).get(`/api/v1/tasks${query}`).set(as(owner));
    expect(res.status, query).toBe(200);
    return (res.body.items as Task[]).map((t) => t.id);
  };

  it('UC-TASK-10: all five statuses, and everything except completed, return the right tasks', async () => {
    const owner = await newOwner();
    const made: Record<string, Task> = {};
    for (const status of TASK_STATUSES) made[status] = await createTask(owner, { title: status, status });
    const everything = Object.values(made).map((t) => t.id).sort();
    expect((await ids(owner, `?${TASK_STATUSES.map((x) => `status=${x}`).join('&')}`)).sort()).toEqual(everything);
    const notDone = TASK_STATUSES.filter((x) => x !== 'completed');
    expect((await ids(owner, `?${notDone.map((x) => `status=${x}`).join('&')}`)).sort()).toEqual(
      notDone.map((x) => made[x]!.id).sort(),
    );
  });

  it('UC-TASK-10: tasks in the trash are never listed, whatever the statuses', async () => {
    const owner = await newOwner();
    const live = await createTask(owner, { title: 'live', status: 'queued' });
    const gone = await createTask(owner, { title: 'gone', status: 'queued' });
    await request(ctx.app).delete(`/api/v1/tasks/${gone.id}`).set(as(owner));
    expect(await ids(owner, '?status=queued&status=new')).toEqual([live.id]);
  });

  it('UC-TASK-16: dueBefore is strict (a task due exactly at X is not returned) and a task with no due date is never returned', async () => {
    const owner = await newOwner();
    const x = '2020-06-01T00:00:00Z';
    const before = await createTask(owner, { title: 'before', dueAt: '2020-05-31T23:59:59Z', status: 'queued' });
    await createTask(owner, { title: 'exact', dueAt: x, status: 'queued' });
    await createTask(owner, { title: 'none', status: 'queued' });
    expect(await ids(owner, `?dueBefore=${x}`)).toEqual([before.id]);
    expect(await ids(owner, `?status=queued&status=new&dueBefore=${x}`)).toEqual([before.id]);
  });

  it('UC-TASK-19: exactly one page of matches has no nextCursor, and one more match gives one', async () => {
    const owner = await newOwner();
    for (let i = 0; i < 10; i++) await createTask(owner, { title: `m${i}`, status: i % 2 ? 'new' : 'queued' });
    for (let i = 0; i < 5; i++) await createTask(owner, { title: `o${i}`, status: 'paused' });
    const exact = await request(ctx.app).get('/api/v1/tasks?status=new&status=queued&limit=10').set(as(owner));
    expect(exact.body.items).toHaveLength(10);
    expect(exact.body.nextCursor).toBeNull();
    await createTask(owner, { title: 'eleventh', status: 'queued' });
    const more = await request(ctx.app).get('/api/v1/tasks?status=new&status=queued&limit=10').set(as(owner));
    expect(more.body.items).toHaveLength(10);
    expect(more.body.nextCursor).not.toBeNull();
  });

  it('UC-TASK-19: paging through 25 or more matches mixed with other tasks gives the same list as one big page', async () => {
    const owner = await newOwner();
    for (let i = 0; i < 60; i++) await createTask(owner, { title: `t${i}`, status: TASK_STATUSES[i % 5]! });
    const unpaged = await ids(owner, '?status=queued&status=in_progress&status=completed&limit=100');
    expect(unpaged).toHaveLength(36);
    const paged: string[] = [];
    let cursor: string | null = null;
    do {
      const res = await request(ctx.app)
        .get(`/api/v1/tasks?status=queued&status=in_progress&status=completed&limit=10${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)
        .set(as(owner));
      paged.push(...(res.body.items as Task[]).map((t) => t.id));
      cursor = res.body.nextCursor as string | null;
    } while (cursor);
    expect(paged).toEqual(unpaged);
  });
});
