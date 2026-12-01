import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createSessionsRepository } from '../src/modules/sessions/sessions.repository.js';
import { createSessionsService } from '../src/modules/sessions/sessions.service.js';
import { sessions, sha256 } from '../src/modules/sessions/index.js';
import {
  COOKIE_NAME,
  buildTestApp,
  createClock,
  createUser,
  createWebSession,
  emailOf,
  signer,
  testConfig,
  workosIdOf,
} from './helpers.js';

// Additional session tests: exact boundaries, the cross-user race and the refresh conditions,
// which the original session tests leave loose.

const MIN = 60_000;
const HOUR = 60 * MIN;
const KEY = Buffer.alloc(32, 7);
const config = testConfig({ SESSION_ENCRYPTION_KEY: KEY.toString('base64'), CLI_CLIENT_ID: 'cli-client' });

function setup() {
  const clock = createClock(new Date('2026-12-01T10:00:00Z'));
  const refreshCalls: string[] = [];
  const ctx = buildTestApp(undefined, config, {
    clock,
    refresh: (token) => {
      refreshCalls.push(token);
      return Promise.resolve(`${token}+`);
    },
  });
  pools.push(ctx.database.pool);
  return { clock, refreshCalls, ...ctx };
}
const pools: { end: () => Promise<void> }[] = [];
afterAll(async () => {
  await Promise.all(pools.map((p) => p.end()));
});

const tokenFor = (userId: string, extra: { sid?: string; clientId?: string; authTime?: number } = {}) =>
  signer.signToken({ sub: workosIdOf(userId), email: emailOf(userId), ...extra });
const withBearer = (token: string) => ({ authorization: `Bearer ${token}` });
const withCookie = (cookie: string) => ({ cookie: `${COOKIE_NAME}=${cookie}` });
const rows = (s: ReturnType<typeof setup>, userId: string) =>
  s.database.db.select().from(sessions).where(eq(sessions.userId, userId));
const getTasks = (s: ReturnType<typeof setup>, headers: Record<string, string>) =>
  request(s.app).get('/api/v1/tasks').set(headers);

/** Real repository and database; only the timing is controlled: both callers must have looked the
 *  key up (and found nothing) before either may create, which forces the create-conflict path. */
function bothLookThenCreate(s: ReturnType<typeof setup>) {
  const real = createSessionsRepository(s.database.db);
  let arrived = 0;
  let release!: () => void;
  const bothLooked = new Promise<void>((resolve) => (release = resolve));
  const repo = {
    ...real,
    async findByIdHash(idHash: string) {
      const row = await real.findByIdHash(idHash);
      if (arrived < 2 && row === undefined) {
        arrived += 1;
        if (arrived === 2) release();
        await bothLooked;
      }
      return row;
    },
  };
  return createSessionsService({ repo, key: { key: KEY, version: 1 }, now: s.clock.now, cliClientId: 'cli-client' });
}

describe('cross-user session race', () => {
  it('UC-SESSION-14: when two users reach session creation together with the same client and sid, only one gets the session and the other is refused', async () => {
    const s = setup();
    const a = await createUser(s.database);
    const b = await createUser(s.database);
    const service = bothLookThenCreate(s);
    const claims = { sub: 'race-sub', sid: `race-${randomUUID()}`, clientId: 'claude' };
    const outcomes = await Promise.allSettled([service.authenticateBearer(a, claims), service.authenticateBearer(b, claims)]);
    const [first, second] = outcomes;
    expect(outcomes.map((o) => o.status).sort()).toEqual(['fulfilled', 'rejected']);
    const winner = first?.status === 'fulfilled' ? a : b;
    const granted = (first?.status === 'fulfilled' ? first : second) as PromiseFulfilledResult<{ userId: string }>;
    const refused = (first?.status === 'rejected' ? first : second) as PromiseRejectedResult;
    expect(granted.value.userId).toBe(winner);
    expect((refused.reason as { status?: number }).status).toBe(401);
    expect((await rows(s, a)).length + (await rows(s, b)).length).toBe(1);
    expect((await rows(s, winner)).length).toBe(1);
  });
});

describe('same-user session race', () => {
  it('UC-SESSION-06: when one user\'s first two requests of a sign-in reach session creation together, both succeed and share one session', async () => {
    const s = setup();
    const user = await createUser(s.database);
    const service = bothLookThenCreate(s);
    const claims = { sub: 'same-user-sub', sid: `same-user-${randomUUID()}`, clientId: 'claude' };
    const outcomes = await Promise.all([service.authenticateBearer(user, claims), service.authenticateBearer(user, claims)]);
    expect(outcomes[0]?.userId).toBe(user);
    expect(outcomes[1]?.userId).toBe(user);
    expect(outcomes[0]?.id).toBe(outcomes[1]?.id);
    expect(await rows(s, user)).toHaveLength(1);
  });
});

describe('exact lifetime boundaries', () => {
  it('UC-SESSION-01: a web session idle for exactly 1 hour still works, and 1 ms more ends it', async () => {
    const s = setup();
    const user = await createUser(s.database);
    const edge = await createWebSession(s.database, user, { now: s.clock.now() });
    const over = await createWebSession(s.database, user, { now: s.clock.now() });
    s.clock.advance(HOUR);
    expect((await getTasks(s, withCookie(edge))).status).toBe(200);
    s.clock.advance(1);
    const res = await getTasks(s, withCookie(over));
    expect(res.status).toBe(401);
    const ended = (await rows(s, user)).filter((r) => r.endedAt !== null);
    expect(ended.map((r) => r.idHash)).toEqual([sha256(over)]);
  });

  it('UC-SESSION-03: a CLI or MCP session idle for exactly 24 hours still works, and 1 ms more ends it', async () => {
    const s = setup();
    const user = await createUser(s.database);
    for (const clientId of ['cli-client', 'some-mcp-client']) {
      const edge = tokenFor(user, { clientId });
      const over = tokenFor(user, { clientId });
      expect((await getTasks(s, withBearer(edge))).status).toBe(200);
      expect((await getTasks(s, withBearer(over))).status).toBe(200);
      s.clock.advance(24 * HOUR);
      expect((await getTasks(s, withBearer(edge))).status, `${clientId} at 24h`).toBe(200);
      s.clock.advance(1);
      expect((await getTasks(s, withBearer(over))).status, `${clientId} at 24h+1ms`).toBe(401);
    }
  });

  it('UC-SESSION-07: a second request exactly one minute after the last write does write lastSeenAt', async () => {
    const s = setup();
    const user = await createUser(s.database);
    const token = tokenFor(user);
    const start = s.clock.now().getTime();
    await getTasks(s, withBearer(token));
    s.clock.advance(MIN - 1);
    await getTasks(s, withBearer(token));
    expect((await rows(s, user))[0]?.lastSeenAt.getTime()).toBe(start);
    s.clock.advance(1);
    await getTasks(s, withBearer(token));
    expect((await rows(s, user))[0]?.lastSeenAt.getTime()).toBe(start + MIN);
  });
});

describe('sign-in after expiry', () => {
  it('UC-SESSION-06: an expired session stays ended, and a new sign-in is a different, active row that works', async () => {
    const s = setup();
    const user = await createUser(s.database);
    const oldToken = tokenFor(user, { sid: `old-${randomUUID()}` });
    expect((await getTasks(s, withBearer(oldToken))).status).toBe(200);
    const [first] = await rows(s, user);
    s.clock.advance(25 * HOUR);
    expect((await getTasks(s, withBearer(oldToken))).status).toBe(401);
    const [ended] = await rows(s, user);
    expect(ended?.id).toBe(first?.id);
    expect(ended?.endedAt?.getTime()).toBe(s.clock.now().getTime());
    // Retrying the same token never reactivates it or moves the end time.
    s.clock.advance(MIN);
    expect((await getTasks(s, withBearer(oldToken))).status).toBe(401);
    const [stillEnded] = await rows(s, user);
    expect(stillEnded?.endedAt?.getTime()).toBe(ended?.endedAt?.getTime());

    const next = tokenFor(user, { sid: `new-${randomUUID()}` });
    expect((await getTasks(s, withBearer(next))).status).toBe(200);
    const current = await rows(s, user);
    const active = current.filter((r) => r.endedAt === null);
    expect(active).toHaveLength(1);
    expect(active[0]?.id).not.toBe(first?.id);
    expect(active[0]?.idHash).not.toBe(first?.idHash);
    expect(active[0]?.firstSeenAt.getTime()).toBe(s.clock.now().getTime());
  });
});

describe('refresh conditions', () => {
  it('UC-SESSION-07: a web session with no refresh token, old enough to be due for a refresh, still has lastSeenAt written at most once a minute', async () => {
    const s = setup();
    const user = await createUser(s.database);
    const cookie = await createWebSession(s.database, user, { now: s.clock.now() });
    s.clock.advance(20 * MIN);
    const lastWrite = new Date(s.clock.now().getTime() - 10_000);
    await s.database.db.update(sessions).set({ lastSeenAt: lastWrite }).where(eq(sessions.idHash, sha256(cookie)));
    expect((await getTasks(s, withCookie(cookie))).status).toBe(200);
    expect((await rows(s, user))[0]?.lastSeenAt.getTime()).toBe(lastWrite.getTime());
    expect(s.refreshCalls).toEqual([]);
  });

  it('UC-SESSION-23: a web session with no stored refresh token never calls the provider and keeps working', async () => {
    const s = setup();
    const user = await createUser(s.database);
    const cookie = await createWebSession(s.database, user, { now: s.clock.now() });
    s.clock.advance(14 * MIN);
    expect((await getTasks(s, withCookie(cookie))).status).toBe(200);
    s.clock.advance(20 * MIN);
    expect((await getTasks(s, withCookie(cookie))).status).toBe(200);
    expect(s.refreshCalls).toEqual([]);
    const [row] = await rows(s, user);
    expect(row?.endedAt).toBeNull();
    expect(row?.refreshTokenEnc).toBeNull();
  });

  it('UC-SESSION-23: 1 ms before 15 minutes since the last refresh nothing is refreshed, and at 15 minutes it is', async () => {
    const s = setup();
    const user = await createUser(s.database);
    const cookie = await createWebSession(s.database, user, { now: s.clock.now(), refreshToken: 'rt-0', key: KEY });
    s.clock.advance(15 * MIN);
    expect((await getTasks(s, withCookie(cookie))).status).toBe(200);
    expect(s.refreshCalls).toEqual(['rt-0']);
    s.clock.advance(15 * MIN - 1);
    expect((await getTasks(s, withCookie(cookie))).status).toBe(200);
    expect(s.refreshCalls).toEqual(['rt-0']);
    s.clock.advance(1);
    expect((await getTasks(s, withCookie(cookie))).status).toBe(200);
    expect(s.refreshCalls).toEqual(['rt-0', 'rt-0+']);
  });
});
