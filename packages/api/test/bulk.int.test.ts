import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { TASK_STATUSES, type Task, type TaskStatus } from '@todo/shared';
import { bearer, buildTestApp, COOKIE_NAME, createUser, createWebSession, emailOf, signer, testConfig, workosIdOf, WEB_HEADERS } from './helpers.js';

const ctx = buildTestApp(undefined, testConfig({ CLI_CLIENT_ID: 'cli-client' }));
afterAll(async () => {
  await ctx.database.pool.end();
});

const app = () => request(ctx.app);
const KINDS = ['trash', 'restore', 'purge'] as const;
type Kind = (typeof KINDS)[number];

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
const bulk = (kind: Kind, headers: Record<string, string>, body?: unknown) => {
  const req = app().post(`/api/v1/tasks/bulk/${kind}`).set(headers);
  return body === undefined ? req : req.send(body as object);
};
const trashOne = (owner: string, id: string) => app().delete(`/api/v1/tasks/${id}`).set(bearer(owner));
const withoutRequestId = (body: Record<string, unknown>) => ({ ...body, requestId: undefined });

/** A live task, a trashed task, and the state of both, for checking that nothing moved. */
async function fixture(owner: string) {
  const live = await createTask(owner, { title: 'live', status: 'queued' });
  const trashed = await createTask(owner, { title: 'trashed', status: 'paused' });
  await trashOne(owner, trashed.id);
  return { live, trashed, snapshot: async () => [await read(owner, live.id), await read(owner, trashed.id)] };
}

describe('bulk requests: the body', () => {
  it('UC-TRASH-13: every bad body returns 400 on all three endpoints and changes nothing', async () => {
    const owner = await newOwner();
    const { live, snapshot } = await fixture(owner);
    const before = await snapshot();
    const web = await webHeaders(owner);
    const bad: [string, unknown][] = [
      ['empty list', { refs: [] }],
      ['101 refs', { refs: Array.from({ length: 101 }, () => randomUUID()) }],
      ['missing refs', {}],
      ['refs is a string', { refs: live.id }],
      ['refs is an object', { refs: { a: live.id } }],
      ['numeric refs', { refs: [1, 2] }],
      ['a number as a string', { refs: ['1'] }],
      ['not a UUID', { refs: ['not-a-uuid'] }],
      ['a null in the list', { refs: [live.id, null] }],
      ['a number among UUIDs', { refs: [live.id, 2] }],
      ['an extra field', { refs: [live.id], extra: true }],
      ['the body is an array', [live.id]],
      ['the body is a string', 'text'],
      ['the body is null', null],
    ];
    for (const kind of KINDS) {
      for (const [name, body] of bad) {
        const res = await bulk(kind, { ...web, 'content-type': 'application/json' }, JSON.stringify(body));
        expect(res.status, `${kind}: ${name}`).toBe(400);
      }
      expect((await bulk(kind, web)).status, `${kind}: no body`).toBe(400);
    }
    expect(await snapshot()).toEqual(before);
  });

  it('UC-TRASH-13: a body that is not valid JSON returns 400, and one that is far too large returns 413, without an internal error', async () => {
    const owner = await newOwner();
    const web = await webHeaders(owner);
    for (const kind of KINDS) {
      const broken = await app().post(`/api/v1/tasks/bulk/${kind}`).set({ ...web, 'content-type': 'application/json' }).send('{"refs": [');
      expect([kind, broken.status]).toEqual([kind, 400]);
      const huge = await app().post(`/api/v1/tasks/bulk/${kind}`).set({ ...web, 'content-type': 'application/json' }).send(JSON.stringify({ refs: ['x'.repeat(200_000)] }));
      expect([kind, huge.status]).toEqual([kind, 413]);
    }
  });

  it('UC-TRASH-13: a bad body is refused with 400 before any lookup, even when it names other people\'s tasks', async () => {
    const owner = await newOwner();
    const other = await newOwner();
    const theirs = await createTask(other, { title: 'theirs' });
    const web = await webHeaders(owner);
    for (const kind of KINDS) {
      expect((await bulk(kind, web, { refs: [theirs.id], extra: 1 })).status, kind).toBe(400);
      expect((await bulk(kind, web, { refs: Array.from({ length: 101 }, () => theirs.id) })).status, kind).toBe(400);
      expect((await bulk(kind, web, { refs: [theirs.id, 'nope'] })).status, kind).toBe(400);
    }
    expect((await read(other, theirs.id)).deletedAt).toBeNull();
  });

  it('UC-TRASH-13: exactly 1 and exactly 100 tasks succeed, on all three endpoints', async () => {
    const owner = await newOwner();
    const web = await webHeaders(owner);
    const made: Task[] = [];
    for (let i = 0; i < 100; i++) made.push(await createTask(owner, { title: `t${i}` }));
    const ids = made.map((t) => t.id);

    for (const count of [1, 100]) {
      const refs = ids.slice(0, count);
      const trashed = await bulk('trash', web, { refs });
      expect([trashed.status, trashed.body]).toEqual([200, { trashed: count }]);
      const restored = await bulk('restore', web, { refs });
      expect([restored.status, restored.body]).toEqual([200, { restored: count }]);
      await bulk('trash', web, { refs });
      const purged = await bulk('purge', web, { refs });
      expect([purged.status, purged.body]).toEqual([200, { deleted: count }]);
      for (const id of refs) expect((await app().get(`/api/v1/tasks/${id}`).set(bearer(owner))).status).toBe(404);
      // Put the purged tasks back for the next round.
      if (count === 1) made[0] = await createTask(owner, { title: 'again' });
      ids[0] = made[0]!.id;
    }
  });
});

describe('bulk requests: who may send them', () => {
  type Attempt = { kind: Kind; status: number; unchanged: boolean };
  /** Sends each bulk request with the given headers, and reports the answer and whether the tasks are untouched. */
  async function attempts(headersFor: (owner: string) => Promise<Record<string, string>>): Promise<Attempt[]> {
    const out: Attempt[] = [];
    for (const kind of KINDS) {
      const owner = await newOwner();
      const { live, trashed, snapshot } = await fixture(owner);
      const before = await snapshot();
      const res = await bulk(kind, await headersFor(owner), { refs: [live.id, trashed.id] });
      out.push({ kind, status: res.status, unchanged: JSON.stringify(await snapshot()) === JSON.stringify(before) });
    }
    return out;
  }
  const expected = (status: number): Attempt[] => KINDS.map((kind) => ({ kind, status, unchanged: true }));

  it('UC-TRASH-14: a request with no sign-in returns 401', async () => {
    expect(await attempts(async () => ({}))).toEqual(expected(401));
  });

  it('UC-TRASH-14: a cookie request without the X-Requested-With header returns 403 and changes nothing', async () => {
    const result = await attempts(async (owner) => ({
      cookie: `${COOKIE_NAME}=${await createWebSession(ctx.database, owner)}`,
      origin: WEB_HEADERS.origin,
    }));
    expect(result).toEqual(expected(403));
  });

  it('UC-TRASH-14: a cookie request from another origin returns 403 and changes nothing', async () => {
    const result = await attempts(async (owner) => ({ ...(await webHeaders(owner)), origin: 'https://evil.example' }));
    expect(result).toEqual(expected(403));
  });

  it('UC-TRASH-20: a command line tool token and an MCP token get 403 on each endpoint and nothing changes', async () => {
    for (const clientId of ['cli-client', 'some-mcp-client']) {
      const result = await attempts(async (owner) => ({
        authorization: `Bearer ${signer.signToken({ sub: workosIdOf(owner), email: emailOf(owner), clientId })}`,
      }));
      expect(result, clientId).toEqual(expected(403));
    }
  });

  it('UC-TRASH-20: a web session may use the bulk endpoints', async () => {
    const owner = await newOwner();
    const { live } = await fixture(owner);
    const web = await webHeaders(owner);
    expect((await bulk('trash', web, { refs: [live.id] })).status).toBe(200);
    expect((await bulk('restore', web, { refs: [live.id] })).status).toBe(200);
  });
});

describe('bulk requests: all or nothing, and the order of the answers', () => {
  it('UC-TRASH-14: trash with an unknown task last changes none of the others', async () => {
    const owner = await newOwner();
    const web = await webHeaders(owner);
    const own = await Promise.all([1, 2, 3, 4, 5].map((i) => createTask(owner, { title: `t${i}` })));
    const res = await bulk('trash', web, { refs: [...own.map((t) => t.id), randomUUID()] });
    expect(res.status).toBe(404);
    for (const t of own) expect((await read(owner, t.id)).deletedAt).toBeNull();
  });

  it('UC-TRASH-14: restore with a task that is not in the trash last restores none of the others', async () => {
    const owner = await newOwner();
    const web = await webHeaders(owner);
    const gone = await Promise.all([1, 2, 3, 4].map((i) => createTask(owner, { title: `g${i}` })));
    for (const t of gone) await trashOne(owner, t.id);
    const live = await createTask(owner, { title: 'live' });
    const res = await bulk('restore', web, { refs: [...gone.map((t) => t.id), live.id] });
    expect(res.status).toBe(409);
    for (const t of gone) expect((await read(owner, t.id)).deletedAt).not.toBeNull();
  });

  it('UC-TRASH-14: purge with a task that is not in the trash last removes none of the others', async () => {
    const owner = await newOwner();
    const web = await webHeaders(owner);
    const gone = await Promise.all([1, 2, 3, 4].map((i) => createTask(owner, { title: `g${i}` })));
    for (const t of gone) await trashOne(owner, t.id);
    const live = await createTask(owner, { title: 'live' });
    const res = await bulk('purge', web, { refs: [...gone.map((t) => t.id), live.id] });
    expect(res.status).toBe(409);
    for (const t of gone) expect((await app().get(`/api/v1/tasks/${t.id}`).set(bearer(owner))).status).toBe(200);
    expect((await read(owner, live.id)).deletedAt).toBeNull();
  });

  it('UC-TRASH-15: an unknown task gives 404 before any 409, whether it comes first or last', async () => {
    const owner = await newOwner();
    const web = await webHeaders(owner);
    const { live, trashed, snapshot } = await fixture(owner);
    const before = await snapshot();
    for (const [kind, wrongState] of [['restore', live], ['purge', live]] as const) {
      for (const refs of [[randomUUID(), wrongState.id], [wrongState.id, randomUUID()]]) {
        expect((await bulk(kind, web, { refs })).status, `${kind} ${refs.length}`).toBe(404);
      }
    }
    expect((await bulk('trash', web, { refs: [trashed.id, randomUUID()] })).status).toBe(404);
    expect(await snapshot()).toEqual(before);
  });

  it('UC-TRASH-15: another user\'s task, in or out of the trash, answers exactly like an unknown one, and own tasks stay as they were', async () => {
    const owner = await newOwner();
    const other = await newOwner();
    const web = await webHeaders(owner);
    const theirLive = await createTask(other, { title: 'their live' });
    const theirTrashed = await createTask(other, { title: 'their trashed' });
    await trashOne(other, theirTrashed.id);
    const mineTrashed = await createTask(owner, { title: 'mine' });
    await trashOne(owner, mineTrashed.id);
    const before = await read(owner, mineTrashed.id);

    for (const kind of KINDS) {
      const unknown = await bulk(kind, web, { refs: [mineTrashed.id, randomUUID()] });
      expect(unknown.status).toBe(404);
      for (const foreign of [theirLive.id, theirTrashed.id]) {
        for (const refs of [[mineTrashed.id, foreign], [foreign, mineTrashed.id]]) {
          const res = await bulk(kind, web, { refs });
          expect([res.status, kind]).toEqual([404, kind]);
          expect(withoutRequestId(res.body)).toEqual(withoutRequestId(unknown.body));
        }
      }
    }
    expect(await read(owner, mineTrashed.id)).toEqual(before);
  });
});

describe('bulk requests: what each one does', () => {
  it('UC-TRASH-16: trash puts every named task in the trash and counts the distinct tasks', async () => {
    const owner = await newOwner();
    const web = await webHeaders(owner);
    const tasks = await Promise.all([1, 2, 3].map((i) => createTask(owner, { title: `t${i}` })));
    const untouched = await createTask(owner, { title: 'not named' });
    const res = await bulk('trash', web, { refs: tasks.map((t) => t.id) });
    expect([res.status, res.body]).toEqual([200, { trashed: 3 }]);
    for (const t of tasks) expect((await read(owner, t.id)).deletedAt).not.toBeNull();
    expect((await read(owner, untouched.id)).deletedAt).toBeNull();
  });

  it('UC-TRASH-16: a task already in the trash keeps its original deletedAt, does not fail the request, and is counted', async () => {
    const owner = await newOwner();
    const web = await webHeaders(owner);
    const old = await createTask(owner, { title: 'old' });
    await trashOne(owner, old.id);
    const oldDeletedAt = (await read(owner, old.id)).deletedAt;
    const fresh = await createTask(owner, { title: 'fresh' });
    const res = await bulk('trash', web, { refs: [old.id, fresh.id] });
    expect([res.status, res.body]).toEqual([200, { trashed: 2 }]);
    expect((await read(owner, old.id)).deletedAt).toBe(oldDeletedAt);
    expect((await read(owner, fresh.id)).deletedAt).not.toBeNull();
  });

  it('UC-TRASH-17: restore brings back every task with the status it had, all five statuses in one call', async () => {
    const owner = await newOwner();
    const web = await webHeaders(owner);
    const made = new Map<TaskStatus, Task>();
    for (const status of TASK_STATUSES) {
      const t = await createTask(owner, { title: status, status });
      await trashOne(owner, t.id);
      made.set(status, t);
    }
    const res = await bulk('restore', web, { refs: [...made.values()].map((t) => t.id) });
    expect([res.status, res.body]).toEqual([200, { restored: 5 }]);
    for (const [status, t] of made) {
      const now = await read(owner, t.id);
      expect([now.status, now.deletedAt]).toEqual([status, null]);
    }
  });

  it('UC-TRASH-17: a task in the list that is not in the trash gives 409 and restores nothing', async () => {
    const owner = await newOwner();
    const web = await webHeaders(owner);
    const { live, trashed } = await fixture(owner);
    const res = await bulk('restore', web, { refs: [trashed.id, live.id] });
    expect(res.status).toBe(409);
    expect((await read(owner, trashed.id)).deletedAt).not.toBeNull();
  });

  it('UC-TRASH-18: purge really removes every task, and the next task gets the next number', async () => {
    const owner = await newOwner();
    const web = await webHeaders(owner);
    const tasks = await Promise.all([1, 2, 3].map((i) => createTask(owner, { title: `t${i}` })));
    for (const t of tasks) await trashOne(owner, t.id);
    const res = await bulk('purge', web, { refs: tasks.map((t) => t.id) });
    expect([res.status, res.body]).toEqual([200, { deleted: 3 }]);
    for (const t of tasks) {
      expect((await app().get(`/api/v1/tasks/${t.id}`).set(bearer(owner))).status).toBe(404);
      expect((await app().get(`/api/v1/tasks/${t.number}`).set(bearer(owner))).status).toBe(404);
    }
    const next = await createTask(owner, { title: 'next' });
    expect(next.number).toBe(Math.max(...tasks.map((t) => t.number)) + 1);
  });

  it('UC-TRASH-18: a task in the list that is not in the trash gives 409 and removes nothing', async () => {
    const owner = await newOwner();
    const web = await webHeaders(owner);
    const { live, trashed } = await fixture(owner);
    const res = await bulk('purge', web, { refs: [trashed.id, live.id] });
    expect(res.status).toBe(409);
    expect((await read(owner, trashed.id)).id).toBe(trashed.id);
    expect((await read(owner, live.id)).id).toBe(live.id);
  });

  it('UC-TRASH-19: a task listed twice counts once, also when written in different letter case', async () => {
    const owner = await newOwner();
    const web = await webHeaders(owner);
    const a = await createTask(owner, { title: 'a' });
    const b = await createTask(owner, { title: 'b' });
    const trashed = await bulk('trash', web, { refs: [a.id, a.id, b.id, a.id.toUpperCase()] });
    expect(trashed.body).toEqual({ trashed: 2 });
    const restored = await bulk('restore', web, { refs: [b.id.toUpperCase(), b.id, a.id] });
    expect(restored.body).toEqual({ restored: 2 });
    await bulk('trash', web, { refs: [a.id, b.id] });
    const purged = await bulk('purge', web, { refs: [a.id, a.id.toUpperCase(), b.id] });
    expect(purged.body).toEqual({ deleted: 2 });
  });

  it('UC-TRASH-19: the limit of 100 applies to the list as sent, so 101 entries that are only 3 tasks still return 400', async () => {
    const owner = await newOwner();
    const web = await webHeaders(owner);
    const three = await Promise.all([1, 2, 3].map((i) => createTask(owner, { title: `t${i}` })));
    const refs = Array.from({ length: 101 }, (_, i) => three[i % 3]!.id);
    for (const kind of KINDS) expect((await bulk(kind, web, { refs })).status, kind).toBe(400);
    for (const t of three) expect((await read(owner, t.id)).deletedAt).toBeNull();
  });
});
