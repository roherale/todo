import { and, desc, eq, inArray, isNotNull, isNull, lt, ne, sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Task, TaskStatus } from '@todo/shared';
import type { Executor } from '../../common/db.js';
import { uuidv7 } from '../../common/uuid7.js';
import { taskCounters, tasks } from './tasks.table.js';

export type TaskRef = { kind: 'id'; id: string } | { kind: 'number'; number: number };

export interface NewTask {
  title: string;
  notes: string | null;
  status: TaskStatus;
  dueAt: Date | null;
  dueAllDay: boolean;
  completedAt: Date | null;
}

export interface TaskChanges {
  title?: string;
  notes?: string | null;
  status?: TaskStatus;
  dueAt?: Date | null;
  dueAllDay?: boolean;
  completedAt?: Date | null;
}

export interface ListFilter {
  trashed: boolean;
  /** Any of these statuses; none given means every status. */
  statuses?: TaskStatus[];
  dueBefore?: Date;
  limit: number;
  /** Id of the last task of the previous page. */
  after?: string;
}

type Row = typeof tasks.$inferSelect;

function toTask(row: Row): Task {
  return {
    id: row.id,
    number: row.number,
    ownerId: row.ownerId,
    title: row.title,
    notes: row.notes,
    status: row.status,
    dueAt: row.dueAt?.toISOString() ?? null,
    dueAllDay: row.dueAllDay,
    deletedAt: row.deletedAt?.toISOString() ?? null,
    completedAt: row.completedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function refCondition(ref: TaskRef): SQL {
  return ref.kind === 'id' ? eq(tasks.id, ref.id) : eq(tasks.number, ref.number);
}

/** Every method takes `ownerId` and puts it in the WHERE clause. */
export function createTasksRepository(db: NodePgDatabase) {
  return {
    async create(ownerId: string, data: NewTask): Promise<Task> {
      return db.transaction(async (tx) => {
        const [counter] = await tx
          .insert(taskCounters)
          .values({ ownerId, lastNumber: 1 })
          .onConflictDoUpdate({ target: taskCounters.ownerId, set: { lastNumber: sql`${taskCounters.lastNumber} + 1` } })
          .returning({ lastNumber: taskCounters.lastNumber });
        const [row] = await tx
          .insert(tasks)
          .values({ id: uuidv7(), ownerId, number: counter!.lastNumber, ...data })
          .returning();
        return toTask(row!);
      });
    },

    async find(ownerId: string, ref: TaskRef): Promise<Task | undefined> {
      const [row] = await db
        .select()
        .from(tasks)
        .where(and(eq(tasks.ownerId, ownerId), refCondition(ref)));
      return row ? toTask(row) : undefined;
    },

    async update(ownerId: string, id: string, changes: TaskChanges): Promise<Task | undefined> {
      const [row] = await db
        .update(tasks)
        .set({ ...changes, updatedAt: new Date() })
        .where(and(eq(tasks.ownerId, ownerId), eq(tasks.id, id)))
        .returning();
      return row ? toTask(row) : undefined;
    },

    async setDeletedAt(ownerId: string, id: string, deletedAt: Date | null): Promise<Task | undefined> {
      const [row] = await db
        .update(tasks)
        .set({ deletedAt, updatedAt: new Date() })
        .where(and(eq(tasks.ownerId, ownerId), eq(tasks.id, id)))
        .returning();
      return row ? toTask(row) : undefined;
    },

    async purge(ownerId: string, id: string): Promise<boolean> {
      const rows = await db
        .delete(tasks)
        .where(and(eq(tasks.ownerId, ownerId), eq(tasks.id, id), isNotNull(tasks.deletedAt)))
        .returning({ id: tasks.id });
      return rows.length > 0;
    },

    /** Runs `work` in one database transaction; if it throws, nothing it did is kept. */
    transaction<T>(work: (tx: Executor) => Promise<T>): Promise<T> {
      return db.transaction((tx) => work(tx));
    },

    /** The caller's tasks among `ids`, locked until the transaction ends. */
    async findMany(ownerId: string, ids: string[], executor: Executor): Promise<Task[]> {
      const rows = await executor
        .select()
        .from(tasks)
        .where(and(eq(tasks.ownerId, ownerId), inArray(tasks.id, ids)))
        .for('update');
      return rows.map(toTask);
    },

    /** Puts the tasks in the trash. A task already in the trash keeps its original `deletedAt`. */
    async trashMany(ownerId: string, ids: string[], at: Date, executor: Executor): Promise<void> {
      await executor
        .update(tasks)
        .set({ deletedAt: at, updatedAt: at })
        .where(and(eq(tasks.ownerId, ownerId), inArray(tasks.id, ids), isNull(tasks.deletedAt)));
    },

    async restoreMany(ownerId: string, ids: string[], at: Date, executor: Executor): Promise<void> {
      await executor
        .update(tasks)
        .set({ deletedAt: null, updatedAt: at })
        .where(and(eq(tasks.ownerId, ownerId), inArray(tasks.id, ids), isNotNull(tasks.deletedAt)));
    },

    async purgeMany(ownerId: string, ids: string[], executor: Executor): Promise<void> {
      await executor.delete(tasks).where(and(eq(tasks.ownerId, ownerId), inArray(tasks.id, ids), isNotNull(tasks.deletedAt)));
    },

    /**
     * Gives the tasks a status, following UC-TASK-17: `completedAt` is set when it becomes `completed` and cleared
     * otherwise. A task that already has the status is not touched, so it keeps its `updatedAt` and `completedAt`.
     */
    async setStatusMany(ownerId: string, ids: string[], status: TaskStatus, at: Date, executor: Executor): Promise<void> {
      await executor
        .update(tasks)
        .set({ status, completedAt: status === 'completed' ? at : null, updatedAt: at })
        .where(and(eq(tasks.ownerId, ownerId), inArray(tasks.id, ids), ne(tasks.status, status)));
    },

    async emptyTrash(ownerId: string): Promise<number> {
      const rows = await db
        .delete(tasks)
        .where(and(eq(tasks.ownerId, ownerId), isNotNull(tasks.deletedAt)))
        .returning({ id: tasks.id });
      return rows.length;
    },

    /** Every all-day task of one owner, trashed or not, with its stored due instant. */
    async allDayDue(ownerId: string, executor: Executor = db): Promise<{ id: string; dueAt: Date }[]> {
      const rows = await executor
        .select({ id: tasks.id, dueAt: tasks.dueAt })
        .from(tasks)
        .where(and(eq(tasks.ownerId, ownerId), eq(tasks.dueAllDay, true), isNotNull(tasks.dueAt)));
      return rows.flatMap((r) => (r.dueAt ? [{ id: r.id, dueAt: r.dueAt }] : []));
    },

    async setDueAt(ownerId: string, id: string, dueAt: Date, executor: Executor = db): Promise<void> {
      await executor
        .update(tasks)
        .set({ dueAt, updatedAt: new Date() })
        .where(and(eq(tasks.ownerId, ownerId), eq(tasks.id, id)));
    },

    /** Returns up to `limit + 1` rows so the caller can tell whether another page exists. */
    async list(ownerId: string, f: ListFilter): Promise<Task[]> {
      const rows = await db
        .select()
        .from(tasks)
        .where(
          and(
            eq(tasks.ownerId, ownerId),
            f.trashed ? isNotNull(tasks.deletedAt) : isNull(tasks.deletedAt),
            f.statuses ? inArray(tasks.status, f.statuses) : undefined,
            f.dueBefore
              ? and(lt(tasks.dueAt, f.dueBefore), f.statuses ? undefined : ne(tasks.status, 'completed'))
              : undefined,
            f.after ? lt(tasks.id, f.after) : undefined,
          ),
        )
        .orderBy(desc(tasks.id))
        .limit(f.limit + 1);
      return rows.map(toTask);
    },
  };
}

export type TasksRepository = ReturnType<typeof createTasksRepository>;
