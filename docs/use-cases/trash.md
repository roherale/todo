# UC-TRASH: soft delete, restore, purge and empty trash

**Status:** Approved (2026-11-26). Rows marked **[Draft]** are proposed changes or additions that the owner has not approved yet: no code is written for them until they are.

| ID | Criterion |
|---|---|
| UC-TRASH-01 | `DELETE /api/v1/tasks/:ref` sets `deletedAt` and returns `204`. The task no longer appears in `GET /api/v1/tasks`. |
| UC-TRASH-02 | `GET /api/v1/trash` lists only the caller's tasks that are in the trash, with the same pagination as UC-TASK-12. |
| UC-TRASH-03 | `DELETE /api/v1/tasks/:ref?permanent=true` on a task that's **not** in the trash returns `409`, and the task is unchanged. |
| UC-TRASH-04 | `POST /api/v1/tasks/:ref/restore` clears `deletedAt`. The task has exactly the `status` it had before it was trashed. Tested from every one of the 5 statuses. |
| UC-TRASH-05 | Restoring a task that isn't in the trash returns `409`. |
| UC-TRASH-06 | `PATCH` on a task that's in the trash returns `409`, and nothing changes. |
| UC-TRASH-07 | `DELETE /api/v1/tasks/:ref?permanent=true` on a task in the trash returns `204` and removes the row. A later `GET`, restore or purge of that ref returns `404`. |
| UC-TRASH-08 | After a purge, the next task the user creates still gets the next number. The purged number is not reused (UC-TASK-05). |
| UC-TRASH-09 | `DELETE /api/v1/trash` permanently removes **only** the caller's tasks that are in the trash. Their tasks outside the trash are unchanged. It returns `{ "deleted": <count> }`. |
| UC-TRASH-10 | Emptying an empty trash succeeds with `deleted: 0`. |
| UC-TRASH-11 | Trashing a task that's already in the trash returns `204` and changes nothing; `deletedAt` keeps its original value. |
| UC-TRASH-12 | `GET /api/v1/tasks/:ref` on a task in the trash returns it, with `deletedAt` set. |

## Bulk actions on several tasks (web only for now)

Three endpoints act on a list of tasks in one request. They exist for the web app. The command line tool and the MCP tools are unchanged (UC-MCP-01 still lists exactly the same tools).

| ID | Criterion |
|---|---|
| UC-TRASH-13 | **[Draft]** `POST /api/v1/tasks/bulk/trash`, `POST /api/v1/tasks/bulk/restore` and `POST /api/v1/tasks/bulk/purge` each take the body `{ "refs": ["<task uuid>", ...] }`. `refs` holds 1 to 100 task UUIDs (numbers are not accepted here). An empty list, a list of more than 100, a ref that isn't a UUID, a missing `refs`, or any other field in the body returns `400` and changes nothing. |
| UC-TRASH-14 | **[Draft]** Each bulk request is all-or-nothing, in one database transaction: either every named task is changed, or none is. Each request needs the same session and CSRF rules as other changing requests (UC-AUTH-10). |
| UC-TRASH-15 | **[Draft]** If any ref isn't found or isn't the caller's task, the request returns `404` (the same answer for both cases, UC-ISO-01) and nothing changes, including the caller's own tasks named in the same request. `404` is decided before any `409`: a request that names a missing task and also a task in the wrong state returns `404`. |
| UC-TRASH-16 | **[Draft]** Bulk trash puts every named task in the trash, following UC-TRASH-01. A named task that is already in the trash is left as it is (UC-TRASH-11: `deletedAt` keeps its original value) and doesn't make the request fail. Success returns `200` and `{ "trashed": <n> }`, where n is the number of distinct tasks named. |
| UC-TRASH-17 | **[Draft]** Bulk restore restores every named task, following UC-TRASH-04 (each keeps the status it had). If any named task isn't in the trash, the request returns `409` (UC-TRASH-05) and nothing changes. Success returns `200` and `{ "restored": <n> }`. |
| UC-TRASH-18 | **[Draft]** Bulk purge permanently removes every named task, following UC-TRASH-07 and UC-TRASH-08 (numbers are not reused). If any named task isn't in the trash, the request returns `409` (UC-TRASH-03) and nothing is removed. Success returns `200` and `{ "deleted": <n> }`. |
| UC-TRASH-19 | **[Draft]** A ref listed more than once counts once: duplicates are ignored, the list limit of 100 applies to the list as sent, and the count in the response is the number of distinct tasks. |
| UC-TRASH-20 | **[Draft]** The bulk endpoints accept only a web session (cookie). With a CLI or MCP Bearer token they return `403` and change nothing, as in UC-PROFILE-12. The business rules live in the service; the controller only reads the body and calls it. |
