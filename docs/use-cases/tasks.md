# UC-TASK: creating, reading, updating and listing tasks

**Status:** Approved (2026-11-26). Changes and additions from the owner feedback batch approved 2026-12-01. Rows marked **[Draft]** are proposed additions that the owner has not approved yet: no code is written for them until they are.

## Create

| ID | Criterion |
|---|---|
| UC-TASK-01 | `POST /api/v1/tasks` with a valid body returns `201` and the task, including `id` (UUIDv7) and `number`. `ownerId` is always the caller. |
| UC-TASK-02 | If `status` isn't given, it defaults to `new`. |
| UC-TASK-03 | `title` is required: 1–200 characters after trimming whitespace. A missing, empty or whitespace-only title, or one over 200 characters, returns `400`. |
| UC-TASK-04 | `notes` is optional, up to 10,000 characters. |
| UC-TASK-05 | `number` starts at 1 for each user and goes up by 1 with each task that user creates. It is never reused, even after tasks are purged. Two users each have their own task #1. |
| UC-TASK-06 | A body containing `id`, `ownerId`, `number`, `deletedAt`, `completedAt`, `createdAt`, `updatedAt` or any unknown field returns `400`. |

## Read and update

| ID | Criterion |
|---|---|
| UC-TASK-07 | `GET /api/v1/tasks/:ref` returns the task, where `:ref` is either the UUID or the number (`12`). An unknown ref returns `404`. |
| UC-TASK-08 | `PATCH /api/v1/tasks/:ref` updates any combination of `title`, `notes`, `status`, `dueAt` and `dueAllDay` in one request, and changes `updatedAt`. Setting `status` to `completed` may come with changes to any other field in the same request. |
| UC-TASK-17 | When `status` changes to `completed`, the server sets `completedAt` to the current time. When it changes from `completed` to any other status, `completedAt` is cleared. `completedAt` can't be set by clients (`400`). Apart from `completedAt` and `updatedAt`, the server never changes a field the request didn't include. |
| UC-TASK-18 | With `dueAllDay: true`, the date D in UC-TASK-14 is the calendar date written in the `dueAt` string. When a task that has a timed `dueAt` is switched to `dueAllDay: true` without a new `dueAt`, D is the local date of its current `dueAt` in the profile timezone. |
| UC-TASK-09 | `status` can change from any value in `new`, `queued`, `in_progress`, `paused`, `completed` to any other. All 20 transitions are tested. An unknown status returns `400`. |

## List

| ID | Criterion |
|---|---|
| UC-TASK-10 | `GET /api/v1/tasks` returns only the caller's tasks that are **not** in the trash. `?status=` filters by status and may be repeated (`?status=new&status=queued`): a task matches if its status is any of the values given. Repeating the same value is the same as giving it once. An unknown value, or an empty `?status=`, returns `400`. With no `status` and no `dueBefore`, tasks of every status are returned (with `dueBefore` and no `status`, UC-TASK-16 applies). `?dueBefore=` returns tasks with `dueAt` before that instant. |
| UC-TASK-11 | The default order is **newest first**, by `id` descending. UUIDv7 is time-ordered, so this matches creation order. |
| UC-TASK-12 | Pagination: `limit` must be one of `10`, `25`, `50` or `100`, and any other value returns `400`. If `limit` is left out, it uses the caller's profile `pageSize`, or `10` if that isn't set. The response includes a `nextCursor`, and following it returns every task exactly once, with no duplicates or gaps. |

## Due dates

| ID | Criterion |
|---|---|
| UC-TASK-13 | `dueAt` must be ISO-8601 with an offset or `Z`. A time with no timezone, like `2026-11-28T15:00:00`, returns `400`. |
| UC-TASK-14 | With `dueAllDay: true` and a `dueAt` on local date D, the stored `dueAt` is D at 23:59:59 in the user's profile timezone, and responses return `dueAllDay: true`. |
| UC-TASK-15 | `dueAt: null` clears the due date and sets `dueAllDay` to `false`. |
| UC-TASK-16 | A task counts as overdue when `dueAt < now` and `status != completed`. `?dueBefore=X` returns tasks with `dueAt < X`. If no `?status=` is given, completed tasks are excluded. If one or more `?status=` values are given, the status filter alone decides which statuses can appear, so completed tasks appear only when `completed` is one of the values. Examples: `?status=completed&dueBefore=X` lists completed tasks due before X; `?status=new&status=completed&dueBefore=X` lists new and completed tasks due before X; `?status=new&status=queued&dueBefore=X` lists new and queued tasks due before X. |
| UC-TASK-19 | Pagination (UC-TASK-12) works with several statuses and with `dueBefore` together: the filter is applied before the page is cut, so following `nextCursor` returns every matching task exactly once, in the same order, with no duplicates or gaps, and a page is full whenever more matches remain. A cursor taken from a list with one set of filters and sent with different filters returns either `400` or a correct list for the new filters, never another user's tasks. |

## Changing the status of several tasks at once (web only for now)

One endpoint changes the status of a list of tasks in one request. It follows the same rules as the other bulk endpoints (UC-TRASH-13 to UC-TRASH-20). It exists for the web app: the command line tool and the MCP tools are unchanged.

| ID | Criterion |
|---|---|
| UC-TASK-20 | **[Draft]** `POST /api/v1/tasks/bulk/status` takes the body `{ "refs": ["<task uuid>", ...], "status": "<status>" }`. `refs` follows UC-TRASH-13 (1 to 100 task UUIDs, numbers not accepted) and `status` is one of `new`, `queued`, `in_progress`, `paused`, `completed`. An empty or too long list, a ref that isn't a UUID, a missing or unknown `status`, a missing `refs`, or any other field in the body returns `400` and changes nothing. Success returns `200` and `{ "updated": <n> }`, where n is the number of distinct tasks named. |
| UC-TASK-21 | **[Draft]** The request is all-or-nothing, in one database transaction (UC-TRASH-14), and needs the same session and CSRF rules as other changing requests (UC-AUTH-10). If any ref isn't found or isn't the caller's task, it returns `404` (UC-ISO-01) and nothing changes, including the caller's own tasks named in the same request. If any named task is in the trash, it returns `409` (UC-TRASH-06) and nothing changes; `404` is decided before `409`. A ref listed more than once counts once (UC-TRASH-19). |
| UC-TASK-22 | **[Draft]** Each named task follows UC-TASK-17 and UC-TASK-09: setting `completed` sets `completedAt` to the current time, and leaving `completed` clears it. A task that already has the requested status is left unchanged, keeps its `updatedAt` and `completedAt`, and still counts in `updated`. For every other named task, `updatedAt` changes and no field other than `status`, `completedAt` and `updatedAt` changes. |
| UC-TASK-23 | **[Draft]** The endpoint accepts only a web session (cookie). With a CLI or MCP Bearer token it returns `403` and changes nothing, as in UC-TRASH-20. The business rules live in the service; the controller only reads the body and calls it. |
