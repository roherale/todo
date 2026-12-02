import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { CreateTaskBody, Task, TaskPage, TaskStatus, UpdateTaskBody } from '@todo/shared';
import { Observable } from 'rxjs';

@Injectable({ providedIn: 'root' })
export class TasksApi {
  private readonly http = inject(HttpClient);

  list(options: { limit: number; statuses?: readonly TaskStatus[]; cursor?: string | null }): Observable<TaskPage> {
    let params = new HttpParams().set('limit', options.limit);
    // Several statuses go as repeated `status` values; none means every status.
    for (const status of options.statuses ?? []) params = params.append('status', status);
    if (options.cursor) params = params.set('cursor', options.cursor);
    return this.http.get<TaskPage>('/api/v1/tasks', { params });
  }

  create(body: CreateTaskBody): Observable<Task> {
    return this.http.post<Task>('/api/v1/tasks', body);
  }

  update(id: string, body: UpdateTaskBody): Observable<Task> {
    return this.http.patch<Task>(`/api/v1/tasks/${id}`, body);
  }

  trash(id: string): Observable<void> {
    return this.http.delete<void>(`/api/v1/tasks/${id}`);
  }

  listTrash(options: { limit: number; cursor?: string | null }): Observable<TaskPage> {
    let params = new HttpParams().set('limit', options.limit);
    if (options.cursor) params = params.set('cursor', options.cursor);
    return this.http.get<TaskPage>('/api/v1/trash', { params });
  }

  restore(id: string): Observable<Task> {
    return this.http.post<Task>(`/api/v1/tasks/${id}/restore`, {});
  }

  purge(id: string): Observable<void> {
    return this.http.delete<void>(`/api/v1/tasks/${id}`, { params: { permanent: 'true' } });
  }

  emptyTrash(): Observable<{ deleted: number }> {
    return this.http.delete<{ deleted: number }>('/api/v1/trash');
  }

  bulkTrash(refs: readonly string[]): Observable<{ trashed: number }> {
    return this.http.post<{ trashed: number }>('/api/v1/tasks/bulk/trash', { refs });
  }

  bulkRestore(refs: readonly string[]): Observable<{ restored: number }> {
    return this.http.post<{ restored: number }>('/api/v1/tasks/bulk/restore', { refs });
  }

  bulkPurge(refs: readonly string[]): Observable<{ deleted: number }> {
    return this.http.post<{ deleted: number }>('/api/v1/tasks/bulk/purge', { refs });
  }

  bulkStatus(refs: readonly string[], status: TaskStatus): Observable<{ updated: number }> {
    return this.http.post<{ updated: number }>('/api/v1/tasks/bulk/status', { refs, status });
  }
}
