import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { TASK_STATUSES, type Task, type TaskStatus } from '@todo/shared';
import { createTasksModule } from '../src/modules/tasks/index.js';
import { createTasksRepository } from '../src/modules/tasks/tasks.repository.js';
import { bearer, buildTestApp, COOKIE_NAME, createUser, createWebSession, emailOf, signer, testConfig, workosIdOf, WEB_HEADERS } from './helpers.js';

// POST /api/v1/tasks/bulk/status: the body, who may send it, all-or-nothing, the per-task rules, isolation,
// and the repository method on its own (owner condition, only differing tasks) and its row lock.

const ctx = buildTestApp(undefined, testConfig({ CLI_CLIENT_ID: 'cli-client' }));
afterAll(async () => {
  await ctx.database.pool.end();
});

const app = () => request(ctx.app);
const repo = createTasksRepository(ctx.database.db);

const newOwner = () => createUser(ctx.database);
async function webHeaders(owner: string): Promise<Record<string, string>> {
  return { cookie: `${COOKIE_NAME}=${await createWebSession(ctx.database, owner)}`, ...WEB_HEADERS };
}
async function createTask(owner: string, body: object = { title: 'task' }): Promise<Task> {
  const res = await app().post('/api/v1/tasks').set(bearer(owner)).send(body);
  expect(res.status).toBe(201);
  return res.body as Task;
}
const read = async (owner: string, id: string) => (await app().get(`/api/v1/tasks/${id}`).set(bearer(owner))).body as Task;
const setStatus = (headers: Record<string, string>, body?: unknown) => {
  const req = app().post('/api/v1/tasks/bulk/status').set(headers);
  return body === undefined ? req : req.send(body as object);
};
const trashOne = (owner: string, id: string) => app().delete(`/api/v1/tasks/${id}`).set(bearer(owner));
const withoutRequestId = (body: Record<string, unknown>) => ({ ...body, requestId: undefined });
const readAll = (owner: string, tasks: Task[]) => Promise.all(tasks.map((t) => read(owner, t.id)));

describe('bulk status change: the body', () => {
  it('UC-TASK-20: every bad body returns 400 and changes nothing', async () => {
    const owner = await newOwner();
    const task = await createTask(owner, { title: 'live', status: 'queued' });
    const web = await webHeaders(owner);
    const id = task.id;
    const bad: [string, unknown][] = [
      ['empty list', { refs: [], status: 'paused' }],
      ['101 refs', { refs: Array.from({ length: 101 }, () => randomUUID()), status: 'paused' }],
      ['missing refs', { status: 'paused' }],
      ['missing status', { refs: [id] }],
      ['empty body', {}],
      ['unknown status', { refs: [id], status: 'done' }],
      ['status in capitals', { refs: [id], status: 'Paused' }],
      ['status is null', { refs: [id], status: null }],
      ['status is a number', { refs: [id], status: 1 }],
      ['status is a list', { refs: [id], status: ['paused'] }],
      ['empty status', { refs: [id], status: '' }],
      ['refs is a string', { refs: id, status: 'paused' }],
      ['a number as a string', { refs: ['1'], status: 'paused' }],
      ['numeric refs', { refs: [1], status: 'paused' }],
      ['not a UUID', { refs: ['nope'], status: 'paused' }],
      ['a null in the list', { refs: [id, null], status: 'paused' }],
      ['an extra field', { refs: [id], status: 'paused', title: 'x' }],
      ['completedAt in the body', { refs: [id], status: 'completed', completedAt: '2030-01-01T00:00:00Z' }],
      ['the body is an array', [id]],
      ['the body is a string', 'text'],
      ['the body is null', null],
    ];
    for (const [name, body] of bad) {
      const res = await setStatus({ ...web, 'content-type': 'application/json' }, JSON.stringify(body));
      expect(res.status, name).toBe(400);
    }
    expect((await setStatus(web)).status, 'no body').toBe(400);
    expect(await read(owner, id)).toEqual(task);
  });

  it('UC-TASK-20: a body that is not valid JSON returns 400 and a far too large one returns 413, and nothing changes', async () => {
    const owner = await newOwner();
    const task = await createTask(owner);
    const web = await webHeaders(owner);
    const json = { ...web, 'content-type': 'application/json' };
    expect((await app().post('/api/v1/tasks/bulk/status').set(json).send('{"refs": [')).status).toBe(400);
    const huge = JSON.stringify({ refs: ['x'.repeat(200_000)], status: 'paused' });
    expect((await app().post('/api/v1/tasks/bulk/status').set(json).send(huge)).status).toBe(413);
    expect(await read(owner, task.id)).toEqual(task);
  });

  it('UC-TASK-20: a bad body is refused with 400 before any lookup, even when it names other people\'s tasks', async () => {
    const owner = await newOwner();
    const other = await newOwner();
    const theirs = await createTask(other, { title: 'theirs' });
    const web = await webHeaders(owner);
    expect((await setStatus(web, { refs: [theirs.id], status: 'nope' })).status).toBe(400);
    expect((await setStatus(web, { refs: [theirs.id] })).status).toBe(400);
    expect((await setStatus(web, { refs: [theirs.id, 'nope'], status: 'paused' })).status).toBe(400);
    expect((await setStatus(web, { refs: Array.from({ length: 101 }, () => theirs.id), status: 'paused' })).status).toBe(400);
    expect(await read(other, theirs.id)).toEqual(theirs);
  });

  it('UC-TASK-20: exactly 1 and exactly 100 tasks succeed, and the answer counts them', async () => {
    const owner = await newOwner();
    const web = await webHeaders(owner);
    const made: Task[] = [];
    for (let i = 0; i < 100; i++) made.push(await createTask(owner, { title: `t${i}` }));
    const one = await setStatus(web, { refs: [made[0]!.id], status: 'queued' });
    expect([one.status, one.body]).toEqual([200, { updated: 1 }]);
    const all = await setStatus(web, { refs: made.map((t) => t.id), status: 'paused' });
    expect([all.status, all.body]).toEqual([200, { updated: 100 }]);
    for (const t of await readAll(owner, made)) expect(t.status).toBe('paused');
  });
});

describe('bulk status change: who may send it', () => {
  type Attempt = { status: number; unchanged: boolean };
  async function attempt(headersFor: (owner: string) => Promise<Record<string, string>>): Promise<Attempt> {
    const owner = await newOwner();
    const task = await createTask(owner, { title: 'live', status: 'queued' });
    const res = await setStatus(await headersFor(owner), { refs: [task.id], status: 'completed' });
    return { status: res.status, unchanged: JSON.stringify(await read(owner, task.id)) === JSON.stringify(task) };
  }

  it('UC-TASK-23: a request with no sign-in returns 401', async () => {
    expect(await attempt(async () => ({}))).toEqual({ status: 401, unchanged: true });
  });

  it('UC-TASK-21: a cookie request without the X-Requested-With header returns 403 and changes nothing', async () => {
    const result = await attempt(async (owner) => ({
      cookie: `${COOKIE_NAME}=${await createWebSession(ctx.database, owner)}`,
      origin: WEB_HEADERS.origin,
    }));
    expect(result).toEqual({ status: 403, unchanged: true });
  });

  it('UC-TASK-21: a cookie request from another origin returns 403 and changes nothing', async () => {
    const result = await attempt(async (owner) => ({ ...(await webHeaders(owner)), origin: 'https://evil.example' }));
    expect(result).toEqual({ status: 403, unchanged: true });
  });

  it('UC-TASK-23: a command line tool token and an MCP token get 403 and nothing changes', async () => {
    for (const clientId of ['cli-client', 'some-mcp-client']) {
      const result = await attempt(async (owner) => ({
        authorization: `Bearer ${signer.signToken({ sub: workosIdOf(owner), email: emailOf(owner), clientId })}`,
      }));
      expect(result, clientId).toEqual({ status: 403, unchanged: true });
    }
  });

  it('UC-TASK-23: a Bearer token with a bad body gets 403 first, not 400', async () => {
    const owner = await newOwner();
    const token = signer.signToken({ sub: workosIdOf(owner), email: emailOf(owner), clientId: 'cli-client' });
    for (const body of [{ refs: [], status: 'paused' }, { refs: ['nope'] }, {}]) {
      expect((await setStatus({ authorization: `Bearer ${token}` }, body)).status).toBe(403);
    }
    expect((await setStatus(bearer(owner), { refs: [], status: 'paused' })).status).toBe(403);
  });

  it('UC-TASK-23: with an invalid body, no sign-in answers 401 and a command line or MCP token answers 403, and nothing changes', async () => {
    const owner = await newOwner();
    const task = await createTask(owner, { title: 'live', status: 'queued' });
    const invalid = [{}, { refs: [task.id], status: 'done' }, { refs: [task.id], status: 'paused', extra: 1 }];
    const tokens = ['cli-client', 'some-mcp-client'].map(
      (clientId) => `Bearer ${signer.signToken({ sub: workosIdOf(owner), email: emailOf(owner), clientId })}`,
    );
    for (const body of invalid) {
      expect((await setStatus({}, body)).status, JSON.stringify(body)).toBe(401);
      for (const authorization of tokens) {
        expect((await setStatus({ authorization }, body)).status, `${authorization.slice(-6)} ${JSON.stringify(body)}`).toBe(403);
      }
    }
    expect(await read(owner, task.id)).toEqual(task);
  });

  it('UC-TASK-23: a web session may use the endpoint', async () => {
    const owner = await newOwner();
    const task = await createTask(owner);
    const res = await setStatus(await webHeaders(owner), { refs: [task.id], status: 'paused' });
    expect([res.status, res.body]).toEqual([200, { updated: 1 }]);
    expect((await read(owner, task.id)).status).toBe('paused');
  });
});

describe('bulk status change: all or nothing, and the order of the answers', () => {
  it('UC-TASK-21: an unknown task last changes none of the others', async () => {
    const owner = await newOwner();
    const web = await webHeaders(owner);
    const own = await Promise.all([1, 2, 3, 4, 5].map((i) => createTask(owner, { title: `t${i}` })));
    const before = await readAll(owner, own);
    const res = await setStatus(web, { refs: [...own.map((t) => t.id), randomUUID()], status: 'completed' });
    expect(res.status).toBe(404);
    expect(await readAll(owner, own)).toEqual(before);
  });

  it('UC-TASK-21: a task in the trash last gives 409 and changes none of the others, nor the trashed one', async () => {
    const owner = await newOwner();
    const web = await webHeaders(owner);
    const live = await Promise.all([1, 2, 3, 4].map((i) => createTask(owner, { title: `t${i}`, status: 'queued' })));
    const trashed = await createTask(owner, { title: 'trashed', status: 'queued' });
    await trashOne(owner, trashed.id);
    const before = await readAll(owner, [...live, trashed]);
    for (const refs of [[...live, trashed], [trashed, ...live]]) {
      const res = await setStatus(web, { refs: refs.map((t) => t.id), status: 'completed' });
      expect(res.status).toBe(409);
    }
    expect(await readAll(owner, [...live, trashed])).toEqual(before);
  });

  it('UC-TASK-21: an unknown task gives 404 before any 409, whether it comes first or last', async () => {
    const owner = await newOwner();
    const web = await webHeaders(owner);
    const live = await createTask(owner, { title: 'live' });
    const trashed = await createTask(owner, { title: 'trashed' });
    await trashOne(owner, trashed.id);
    const before = await readAll(owner, [live, trashed]);
    for (const refs of [[randomUUID(), trashed.id], [trashed.id, randomUUID()], [live.id, trashed.id, randomUUID()]]) {
      expect((await setStatus(web, { refs, status: 'paused' })).status).toBe(404);
    }
    expect(await readAll(owner, [live, trashed])).toEqual(before);
  });

  it('UC-TASK-21: another user\'s task, in or out of the trash, answers exactly like an unknown one, and own tasks stay as they were', async () => {
    const owner = await newOwner();
    const other = await newOwner();
    const web = await webHeaders(owner);
    const theirLive = await createTask(other, { title: 'their live' });
    const theirTrashed = await createTask(other, { title: 'their trashed' });
    await trashOne(other, theirTrashed.id);
    const mine = await createTask(owner, { title: 'mine' });
    const before = await read(owner, mine.id);
    const unknown = await setStatus(web, { refs: [mine.id, randomUUID()], status: 'paused' });
    expect(unknown.status).toBe(404);
    for (const foreign of [theirLive.id, theirTrashed.id]) {
      for (const refs of [[mine.id, foreign], [foreign, mine.id]]) {
        const res = await setStatus(web, { refs, status: 'paused' });
        expect(res.status).toBe(404);
        expect(withoutRequestId(res.body)).toEqual(withoutRequestId(unknown.body));
      }
    }
    expect(await read(owner, mine.id)).toEqual(before);
  });

  it('UC-TASK-21: a ref listed more than once, or written in capital letters, counts once', async () => {
    const owner = await newOwner();
    const web = await webHeaders(owner);
    const a = await createTask(owner, { title: 'a' });
    const b = await createTask(owner, { title: 'b' });
    const res = await setStatus(web, { refs: [a.id, a.id, a.id.toUpperCase(), b.id], status: 'in_progress' });
    expect([res.status, res.body]).toEqual([200, { updated: 2 }]);
    expect((await read(owner, a.id)).status).toBe('in_progress');
    expect((await read(owner, b.id)).status).toBe('in_progress');
    // 100 refs as sent still counts against the limit even when they are all the same task.
    const same = await setStatus(web, { refs: Array.from({ length: 100 }, () => a.id), status: 'paused' });
    expect([same.status, same.body]).toEqual([200, { updated: 1 }]);
    expect((await setStatus(web, { refs: Array.from({ length: 101 }, () => a.id), status: 'paused' })).status).toBe(400);
  });
});

describe('bulk status change: what it does to each task', () => {
  it('UC-TASK-22: for every pair of statuses, the task gets the new status, completedAt follows UC-TASK-17, and an unchanged task is untouched', async () => {
    const owner = await newOwner();
    const web = await webHeaders(owner);
    for (const target of TASK_STATUSES) {
      const before = new Map<TaskStatus, Task>();
      for (const from of TASK_STATUSES) before.set(from, await createTask(owner, { title: `${from} to ${target}`, status: from }));
      const res = await setStatus(web, { refs: [...before.values()].map((t) => t.id), status: target });
      expect([target, res.status, res.body]).toEqual([target, 200, { updated: 5 }]);

      const completedAts = new Set<string>();
      for (const from of TASK_STATUSES) {
        const was = before.get(from)!;
        const now = await read(owner, was.id);
        const label = `${from} -> ${target}`;
        expect(now.status, label).toBe(target);
        if (from === target) {
          expect(now, label).toEqual(was);
          if (target === 'completed') completedAts.add('already');
        } else {
          expect(Date.parse(now.updatedAt), label).toBeGreaterThan(Date.parse(was.updatedAt));
          if (target === 'completed') completedAts.add(now.completedAt!);
        }
        if (target === 'completed') expect(now.completedAt, label).not.toBeNull();
        else expect(now.completedAt, label).toBeNull();
        expect({ ...now, status: 0, completedAt: 0, updatedAt: 0 }, label).toEqual({ ...was, status: 0, completedAt: 0, updatedAt: 0 });
      }
      // Every task that became completed got the one same time; the one already completed kept its own.
      if (target === 'completed') expect(completedAts.size).toBe(2);
    }
  });

  it('UC-TASK-22: tasks that already have the status keep their updatedAt and completedAt, and still count', async () => {
    const owner = await newOwner();
    const web = await webHeaders(owner);
    const done = await createTask(owner, { title: 'done', status: 'completed' });
    const alsoDone = await createTask(owner, { title: 'also done', status: 'completed' });
    const res = await setStatus(web, { refs: [done.id, alsoDone.id], status: 'completed' });
    expect([res.status, res.body]).toEqual([200, { updated: 2 }]);
    expect(await readAll(owner, [done, alsoDone])).toEqual([done, alsoDone]);
  });

  it('UC-TASK-22: only the named tasks change, and nothing but status, completedAt and updatedAt', async () => {
    const owner = await newOwner();
    const web = await webHeaders(owner);
    const named = await createTask(owner, { title: 'named', notes: 'keep me', dueAt: '2031-05-06T10:00:00Z' });
    const other = await createTask(owner, { title: 'not named', status: 'queued' });
    const res = await setStatus(web, { refs: [named.id], status: 'completed' });
    expect(res.status).toBe(200);
    const now = await read(owner, named.id);
    expect(now).toMatchObject({ title: 'named', notes: 'keep me', dueAt: named.dueAt, dueAllDay: named.dueAllDay, number: named.number, deletedAt: null });
    expect(await read(owner, other.id)).toEqual(other);
  });
});

describe('bulk status change: the time it records', () => {
  it('UC-TASK-22: every task that becomes completed gets the service clock\'s time, one value for the whole request, and leaving completed clears it', async () => {
    const fixed = new Date('2031-02-03T04:05:06.789Z');
    const service = createTasksModule({ db: ctx.database.db, now: () => fixed }).service;
    const ownerId = await newOwner();
    const owner = { id: ownerId, timezone: 'UTC' };
    const made = await Promise.all(TASK_STATUSES.map((status) => createTask(ownerId, { title: status, status })));
    const wasCompleted = made.find((t) => t.status === 'completed')!;

    expect(await service.setStatusMany(owner, made.map((t) => t.id), 'completed')).toEqual({ updated: 5 });
    for (const t of await readAll(ownerId, made)) {
      expect(t.status).toBe('completed');
      expect(t.completedAt).toBe(t.id === wasCompleted.id ? wasCompleted.completedAt : fixed.toISOString());
      if (t.id !== wasCompleted.id) expect(t.updatedAt).toBe(fixed.toISOString());
    }

    expect(await service.setStatusMany(owner, made.map((t) => t.id), 'queued')).toEqual({ updated: 5 });
    for (const t of await readAll(ownerId, made)) {
      expect([t.status, t.completedAt, t.updatedAt]).toEqual(['queued', null, fixed.toISOString()]);
    }
  });

  it('UC-TASK-22: a refusal records nothing, even with the clock in the future', async () => {
    const service = createTasksModule({ db: ctx.database.db, now: () => new Date('2040-01-01T00:00:00Z') }).service;
    const ownerId = await newOwner();
    const owner = { id: ownerId, timezone: 'UTC' };
    const live = await createTask(ownerId, { title: 'live' });
    const trashed = await createTask(ownerId, { title: 'trashed' });
    await trashOne(ownerId, trashed.id);
    await expect(service.setStatusMany(owner, [live.id, trashed.id], 'completed')).rejects.toMatchObject({ status: 409 });
    expect(await read(ownerId, live.id)).toEqual(live);
  });
});

describe('bulk status change: isolation', () => {
  it('UC-ISO-11: user B naming one of A\'s tasks gets 404 and nothing changes, not A\'s task and not B\'s own named tasks', async () => {
    const victim = await newOwner();
    const caller = await newOwner();
    const web = await webHeaders(caller);
    const theirs = [await createTask(victim, { title: 'live', status: 'new' }), await createTask(victim, { title: 'trashed', status: 'queued' })];
    await trashOne(victim, theirs[1]!.id);
    const mine = await createTask(caller, { title: 'mine', status: 'new' });
    const before = [...(await readAll(victim, theirs)), await read(caller, mine.id)];
    for (const status of TASK_STATUSES) {
      for (const t of theirs) {
        const res = await setStatus(web, { refs: [mine.id, t.id], status });
        expect([status, res.status]).toEqual([status, 404]);
      }
    }
    expect([...(await readAll(victim, theirs)), await read(caller, mine.id)]).toEqual(before);
  });
});

describe('bulk status change: the repository method', () => {
  it('UC-ISO-08: setStatusMany with the wrong owner changes nothing, and with the right owner only the named tasks that differ', async () => {
    const owner = await newOwner();
    const stranger = await newOwner();
    const named = await createTask(owner, { title: 'named', status: 'new' });
    const same = await createTask(owner, { title: 'same', status: 'completed' });
    const other = await createTask(owner, { title: 'other', status: 'new' });
    const at = new Date('2030-01-01T00:00:00Z');
    const ids = [named.id, same.id];

    await repo.setStatusMany(stranger, ids, 'completed', at, ctx.database.db);
    expect(await readAll(owner, [named, same, other])).toEqual([named, same, other]);

    await repo.setStatusMany(owner, ids, 'completed', at, ctx.database.db);
    expect(await read(owner, named.id)).toMatchObject({ status: 'completed', completedAt: at.toISOString(), updatedAt: at.toISOString() });
    expect(await read(owner, same.id)).toEqual(same);
    expect(await read(owner, other.id)).toEqual(other);

    await repo.setStatusMany(owner, ids, 'paused', at, ctx.database.db);
    expect(await read(owner, named.id)).toMatchObject({ status: 'paused', completedAt: null });
    expect(await read(owner, same.id)).toMatchObject({ status: 'paused', completedAt: null, updatedAt: at.toISOString() });
    expect(await read(owner, other.id)).toEqual(other);
  });

  it('UC-TASK-21: a status change waits for another transaction that holds one of its tasks, then sees the result of that transaction', async () => {
    const owner = await newOwner();
    const web = await webHeaders(owner);
    const a = await createTask(owner, { title: 'a' });
    const b = await createTask(owner, { title: 'b' });

    const holder = await ctx.database.pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM tasks WHERE id = $1 FOR UPDATE', [b.id]);
      let finished = false;
      const pending = setStatus(web, { refs: [a.id, b.id], status: 'completed' }).then((res) => {
        finished = true;
        return res;
      });
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(finished, 'the request must wait while another transaction holds a named task').toBe(false);
      expect((await read(owner, a.id)).status).toBe('new');

      // The other transaction trashes b before it lets go: the waiting request must then see it and refuse.
      await holder.query('UPDATE tasks SET deleted_at = now() WHERE id = $1', [b.id]);
      await holder.query('COMMIT');
      const res = await pending;
      expect(res.status).toBe(409);
      expect((await read(owner, a.id)).status).toBe('new');
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined);
      holder.release();
    }
  });
});
