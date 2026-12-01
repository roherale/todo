import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Task } from '@todo/shared';
import { bearer, buildTestApp, createUser } from './helpers.js';
import { COOKIE_NAME, createWebSession, WEB_HEADERS } from './helpers.js';

const ctx = buildTestApp();
afterAll(async () => {
  await ctx.database.pool.end();
});

let A: string;
let B: string;
const as = (owner: string) => bearer(owner);
const app = () => request(ctx.app);

let aFirst: Task;
let aLive: Task;
let aTrashed: Task;
let bLive: Task;

async function createTask(owner: string, title: string): Promise<Task> {
  return (await app().post('/api/v1/tasks').set(as(owner)).send({ title })).body as Task;
}

beforeAll(async () => {
  A = await createUser(ctx.database);
  B = await createUser(ctx.database);
  // A's #1 is created first, so A's other tasks have numbers B does not use.
  aFirst = await createTask(A, 'a-first');
  aLive = await createTask(A, 'a-live');
  aTrashed = await createTask(A, 'a-trashed');
  await app().delete(`/api/v1/tasks/${aTrashed.id}`).set(as(A));
  aTrashed = (await app().get(`/api/v1/tasks/${aTrashed.id}`).set(as(A))).body as Task;
  bLive = await createTask(B, 'b-live');
});

const refsOf = (t: Task): (string | number)[] => [t.id, t.number];

describe('cross-user access', () => {
  it('UC-ISO-01: B gets 404 for GET, PATCH, trash, restore and purge on A\'s tasks, by UUID or number, and A\'s task is unchanged', async () => {
    // B owns number 1 only, so A's numbers 2 and 3 can only be B misses.
    for (const target of [aLive, aTrashed]) {
      for (const ref of refsOf(target)) {
        const attempts = [
          app().get(`/api/v1/tasks/${ref}`).set(as(B)),
          app().patch(`/api/v1/tasks/${ref}`).set(as(B)).send({ title: 'hacked' }),
          app().delete(`/api/v1/tasks/${ref}`).set(as(B)),
          app().post(`/api/v1/tasks/${ref}/restore`).set(as(B)),
          app().delete(`/api/v1/tasks/${ref}?permanent=true`).set(as(B)),
        ];
        for (const res of await Promise.all(attempts)) expect(res.status, `${ref}`).toBe(404);
      }
    }
    expect((await app().get(`/api/v1/tasks/${aLive.id}`).set(as(A))).body).toEqual(aLive);
    expect((await app().get(`/api/v1/tasks/${aTrashed.id}`).set(as(A))).body).toEqual(aTrashed);
  });

  it('UC-ISO-02: B\'s lists never include A\'s tasks, whatever the filters, limits or cursors', async () => {
    const aIds = new Set([aLive.id, aTrashed.id]);
    const urls = [
      '/api/v1/tasks',
      '/api/v1/tasks?status=new',
      '/api/v1/tasks?limit=100',
      '/api/v1/tasks?dueBefore=2999-01-01T00:00:00Z',
      '/api/v1/trash',
      '/api/v1/trash?limit=10&status=new',
    ];
    for (const url of urls) {
      const res = await app().get(url).set(as(B));
      expect(res.status, url).toBe(200);
      for (const t of res.body.items as Task[]) expect(aIds.has(t.id), url).toBe(false);
    }
  });

  it('UC-ISO-09: a user naming another user\'s tasks in any bulk request gets 404, and neither their tasks nor the user\'s own named tasks change', async () => {
    // Their own users, so the shared fixtures above stay as the other tests expect them.
    const victim = await createUser(ctx.database);
    const caller = await createUser(ctx.database);
    const web = { cookie: `${COOKIE_NAME}=${await createWebSession(ctx.database, caller)}`, ...WEB_HEADERS };
    const make = async (owner: string, title: string, trashed = false) => {
      const t = await createTask(owner, title);
      if (trashed) await app().delete(`/api/v1/tasks/${t.id}`).set(as(owner));
      return t;
    };
    const theirLive = await make(victim, 'their-live');
    const theirTrashed = await make(victim, 'their-trashed', true);
    const mineLive = await make(caller, 'mine-live');
    const mineTrashed = await make(caller, 'mine-trashed', true);
    const read = async (owner: string, t: Task) => (await app().get(`/api/v1/tasks/${t.id}`).set(as(owner))).body;
    const watched = async () => [await read(victim, theirLive), await read(victim, theirTrashed), await read(caller, mineLive), await read(caller, mineTrashed)];
    const before = await watched();

    for (const kind of ['trash', 'restore', 'purge'] as const) {
      const own = kind === 'trash' ? mineLive : mineTrashed;
      for (const foreign of [theirLive, theirTrashed]) {
        for (const refs of [[own.id, foreign.id], [foreign.id, own.id], [own.id, foreign.id.toUpperCase()]]) {
          const res = await app().post(`/api/v1/tasks/bulk/${kind}`).set(web).send({ refs });
          expect(res.status, `${kind} ${refs.join(',')}`).toBe(404);
        }
      }
    }
    expect(await watched()).toEqual(before);
  });

  it('UC-ISO-10: for every combination of statuses, with dueBefore, every limit and A\'s cursor, B sees only B\'s tasks', async () => {
    const statuses = ['new', 'queued', 'in_progress', 'paused', 'completed'] as const;
    const aIds = new Set<string>();
    const bByStatus = new Map<string, string>();
    for (const status of statuses) {
      for (let i = 0; i < 6; i++) {
        const made = (await app().post('/api/v1/tasks').set(as(A)).send({ title: status, status, dueAt: '2020-01-01T00:00:00Z' })).body as Task;
        aIds.add(made.id);
      }
      const mine = (await app().post('/api/v1/tasks').set(as(B)).send({ title: status, status, dueAt: '2020-01-01T00:00:00Z' })).body as Task;
      bByStatus.set(status, mine.id);
    }
    const aCursor = encodeURIComponent((await app().get('/api/v1/tasks?status=new&limit=10').set(as(A))).body.nextCursor ?? 'x');
    for (let mask = 1; mask < 32; mask++) {
      const picked = statuses.filter((_, i) => mask & (1 << i));
      const filter = picked.map((s) => `status=${s}`).join('&');
      for (const extra of ['', '&dueBefore=2999-01-01T00:00:00Z', '&limit=10', '&limit=100', `&cursor=${aCursor}`]) {
        const url = `/api/v1/tasks?${filter}${extra}`;
        const res = await app().get(url).set(as(B));
        if (res.status === 400) continue;
        expect(res.status, url).toBe(200);
        for (const t of res.body.items as Task[]) expect(aIds.has(t.id), url).toBe(false);
        if (extra === '' || extra === '&limit=100') {
          expect((res.body.items as Task[]).map((t) => t.id).sort(), url).toEqual([...picked.map((s) => bByStatus.get(s)!), ...(picked.includes('new') ? [bLive.id] : [])].sort());
        }
      }
    }
    const trash = await app().get('/api/v1/trash?status=new&status=queued').set(as(B));
    expect(trash.body.items).toEqual([]);
  });

  it('UC-ISO-03: B emptying the trash does not remove A\'s trashed tasks', async () => {
    const res = await app().delete('/api/v1/trash').set(as(B));
    expect(res.body).toEqual({ deleted: 0 });
    expect((await app().get(`/api/v1/tasks/${aTrashed.id}`).set(as(A))).status).toBe(200);
  });

  it('UC-ISO-04: number 1 as B finds B\'s own #1, never A\'s', async () => {
    const res = await app().get('/api/v1/tasks/1').set(as(B));
    expect(res.body.id).toBe(bLive.id);
    expect(res.body.ownerId).toBe(B);
    expect(aFirst.number).toBe(1);
    expect(aFirst.id).not.toBe(bLive.id);
  });

  it('UC-ISO-05: a cursor from A\'s list, used by B, returns none of A\'s tasks', async () => {
    for (let i = 0; i < 12; i++) await createTask(A, `a-extra-${i}`);
    const page = await app().get('/api/v1/tasks?limit=10').set(as(A));
    const cursor = page.body.nextCursor as string;
    expect(cursor).toBeTruthy();
    const res = await app().get(`/api/v1/tasks?cursor=${cursor}`).set(as(B));
    expect([200, 400]).toContain(res.status);
    if (res.status === 200) {
      for (const t of res.body.items as Task[]) expect(t.ownerId).toBe(B);
    }
  });

  it('UC-ISO-07: a PATCH or POST can never set ownerId; the owner is always the caller', async () => {
    const post = await app().post('/api/v1/tasks').set(as(B)).send({ title: 'x', ownerId: A });
    expect(post.status).toBe(400);
    const patch = await app().patch(`/api/v1/tasks/${bLive.id}`).set(as(B)).send({ ownerId: A });
    expect(patch.status).toBe(400);
    const created = await createTask(B, 'owned by B');
    expect(created.ownerId).toBe(B);
  });
});
