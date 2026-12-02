import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatSelectModule } from '@angular/material/select';
import { PAGE_SIZES, TASK_STATUSES, type CreateTaskBody, type Task, type TaskStatus } from '@todo/shared';
import { firstValueFrom } from 'rxjs';
import { ProfileStore } from '../../core/profile.store';
import { BulkBar } from '../../shared/bulk-bar';
import { DuePipe, isOverdue } from '../../shared/due';
import { RowSelection } from '../../shared/selection';
import { STATUS_LABELS, TaskFormDialog, type TaskFormData } from './task-form.dialog';
import { TasksApi } from './tasks.api';

@Component({
  selector: 'app-tasks-page',
  imports: [MatButtonModule, MatCheckboxModule, MatFormFieldModule, MatSelectModule, MatIconModule, BulkBar, DuePipe],
  template: `
    <div class="bar">
      <h1>Tasks</h1>
      <button mat-flat-button (click)="create()">New task</button>
    </div>
    <div class="filters">
      <mat-form-field appearance="outline">
        <mat-label>Status</mat-label>
        <mat-select multiple placeholder="All statuses" aria-label="Filter by status" [value]="selectedStatuses()" (valueChange)="setStatuses($event)">
          @for (s of statuses; track s) {
            <mat-option [value]="s">{{ labels[s] }}</mat-option>
          }
        </mat-select>
      </mat-form-field>
      <button mat-stroked-button class="hide-completed" type="button" (click)="hideCompleted()">Hide completed</button>
      <mat-form-field appearance="outline">
        <mat-label>Page size</mat-label>
        <mat-select aria-label="Page size" [value]="pageSize()" (valueChange)="setPageSize($event)">
          @for (n of pageSizes; track n) {
            <mat-option [value]="n">{{ n }}</mat-option>
          }
        </mat-select>
      </mat-form-field>
    </div>
    @if (error()) {
      <p class="error" role="alert">{{ error() }}</p>
    }
    @if (loaded() && tasks().length === 0) {
      <p>No tasks yet.</p>
    }
    <app-bulk-bar [count]="selection.count()" (cleared)="selection.clear()">
      <button mat-flat-button type="button" (click)="trashSelected()">Move to trash</button>
    </app-bulk-bar>
    @if (pageTasks().length > 0) {
      <mat-checkbox
        class="select-all"
        aria-label="Select all tasks on this page"
        [checked]="allSelected()"
        [indeterminate]="someSelected()"
        (change)="selectPage($event.checked)"
        >Select all on this page</mat-checkbox
      >
    }
    <ul class="tasks">
      @for (task of tasks(); track task.id) {
        <li [class.overdue]="overdue(task)" [class.selected]="selection.has(task.id)" [attr.data-status]="task.status" [attr.data-testid]="'task-' + task.number">
          <mat-checkbox
            class="pick"
            [aria-label]="'Select #' + task.number + ' ' + task.title"
            [checked]="selection.has(task.id)"
            (change)="selection.toggle(task.id, $event.checked)"
          />
          <span class="number">#{{ task.number }}</span>
          <span class="title">{{ task.title }}</span>
          <mat-form-field class="status" appearance="outline" subscriptSizing="dynamic">
            <mat-select
              [aria-label]="'Status of #' + task.number + ' ' + task.title"
              [value]="pending()[task.id] ?? task.status"
              (valueChange)="changeStatus(task, $event)"
            >
              @for (s of statuses; track s) {
                <mat-option [value]="s">{{ labels[s] }}</mat-option>
              }
            </mat-select>
          </mat-form-field>
          <span class="due">
            @if (task.dueAt) {
              {{ task | due: timeZone() }}
              @if (overdue(task)) {
                <span class="overdue-flag" role="img" aria-label="Overdue">Overdue</span>
              }
            }
          </span>
          <button mat-button (click)="edit(task)">Edit</button>
          <button mat-button (click)="trash(task)">Move to trash</button>
        </li>
      }
    </ul>
    @if (nextCursor()) {
      <button mat-stroked-button (click)="more()">Load more</button>
    }
  `,
  styles: `
    .bar { display: flex; justify-content: space-between; align-items: center; }
    .filters { display: flex; flex-wrap: wrap; gap: 0 16px; }
    .tasks {
      --edge-strong: var(--mat-sys-on-surface);
      --edge-soft: var(--mat-sys-outline);
      --edge-done: var(--mat-sys-tertiary);
      list-style: none; padding: 0; margin: 0 0 16px;
    }
    @media (prefers-color-scheme: light) {
      .tasks { --edge-strong: var(--todo-navy); --edge-soft: #7685ad; --edge-done: var(--todo-carbon); }
    }
    li {
      position: relative; display: grid; grid-template-columns: 40px 64px 1fr 170px 210px auto auto;
      gap: 8px 12px; align-items: center; margin-bottom: 8px; padding: 10px 12px 10px 28px;
      border: 1px solid var(--mat-sys-outline-variant);
    }
    .select-all { display: block; margin: 0 0 8px; }
    li.selected { box-shadow: inset 0 0 0 3px var(--edge-strong); }
    li::before { content: ''; position: absolute; inset: -1px auto -1px -1px; width: 14px; box-sizing: border-box; border: 2px solid var(--edge-strong); }
    li[data-status='new']::before { background: transparent; }
    li[data-status='queued']::before { background: var(--edge-soft); border-color: var(--edge-soft); }
    li[data-status='in_progress']::before { background: var(--edge-strong); }
    li[data-status='paused']::before { background: repeating-linear-gradient(0deg, var(--edge-strong) 0 4px, transparent 4px 8px); }
    li[data-status='completed']::before { background: var(--edge-done); border-color: var(--edge-done); }
    li[data-status='completed'] .title { color: var(--mat-sys-on-surface-variant); }
    .number { font-family: var(--todo-font-label, inherit); font-weight: 600; font-size: 1.25rem; letter-spacing: 0.04em; color: var(--mat-sys-tertiary); }
    .title { font-weight: 600; overflow-wrap: anywhere; }
    .filters { align-items: center; }
    .hide-completed { margin-bottom: 22px; }
    .error { color: var(--mat-sys-error); font-weight: 600; margin: 8px 0; }
    .status {
      --mat-form-field-container-height: 40px;
      --mat-form-field-container-vertical-padding: 8px;
      --mat-select-trigger-text-font: var(--todo-font-label, inherit);
      --mat-select-trigger-text-size: 0.875rem;
      --mat-select-trigger-text-weight: 600;
      --mat-select-trigger-text-tracking: 0.08em;
    }
    li.overdue .due { color: var(--mat-sys-error); font-weight: 800; }
    .overdue-flag { margin-left: 8px; padding: 0 6px; border-radius: 2px; background: var(--mat-sys-error-container); color: var(--mat-sys-on-error-container); font-size: 0.75rem; letter-spacing: 0.08em; text-transform: uppercase; }
    @media (max-width: 640px) {
      li { grid-template-columns: auto 1fr; grid-template-areas: 'pick number' 'title title' 'status status' 'due due' 'edit trash'; }
      .pick { grid-area: pick; }
      .number { grid-area: number; } .status { grid-area: status; }
      .title { grid-area: title; } .due { grid-area: due; }
      li > button:nth-of-type(1) { grid-area: edit; justify-self: start; }
      li > button:nth-of-type(2) { grid-area: trash; justify-self: end; }
    }
  `,
})
export class TasksPage implements OnInit {
  private readonly api = inject(TasksApi);
  private readonly dialog = inject(MatDialog);
  private readonly store = inject(ProfileStore);

  protected readonly statuses = TASK_STATUSES;
  protected readonly labels = STATUS_LABELS;
  protected readonly pageSizes = PAGE_SIZES;
  protected readonly tasks = signal<Task[]>([]);
  protected readonly selectedStatuses = signal<TaskStatus[]>([]);
  /** A status picked in a row's dropdown while its request is in flight. */
  protected readonly pending = signal<Record<string, TaskStatus>>({});
  protected readonly error = signal('');
  protected readonly selection = new RowSelection();
  /** Index of the first row of the page most recently loaded; select-all covers only the rows from here. */
  private readonly pageStart = signal(0);
  protected readonly pageTasks = computed(() => this.tasks().slice(this.pageStart()));
  protected readonly allSelected = computed(() => this.pageTasks().length > 0 && this.pageTasks().every((t) => this.selection.has(t.id)));
  protected readonly someSelected = computed(() => !this.allSelected() && this.pageTasks().some((t) => this.selection.has(t.id)));
  protected readonly nextCursor = signal<string | null>(null);
  protected readonly loaded = signal(false);
  protected readonly timeZone = computed(() => this.store.profile()?.timezone ?? 'UTC');
  protected readonly pageSize = computed(() => this.store.profile()?.pageSize ?? 10);

  ngOnInit(): void {
    this.reload();
  }

  protected overdue = (task: Task) => isOverdue(task);

  private reload(): void {
    this.api.list({ limit: this.pageSize(), statuses: this.selectedStatuses() }).subscribe((page) => {
      this.tasks.set(page.items);
      this.pageStart.set(0);
      // After a reload only rows that are still listed can stay selected.
      const listed = new Set(page.items.map((t) => t.id));
      this.selection.set(this.selection.ids().filter((id) => listed.has(id)));
      this.nextCursor.set(page.nextCursor);
      this.loaded.set(true);
    });
  }

  protected more(): void {
    this.selection.clear();
    this.api.list({ limit: this.pageSize(), statuses: this.selectedStatuses(), cursor: this.nextCursor() }).subscribe((page) => {
      this.pageStart.set(this.tasks().length);
      this.tasks.update((current) => [...current, ...page.items]);
      this.nextCursor.set(page.nextCursor);
    });
  }

  protected setStatuses(statuses: TaskStatus[]): void {
    // Keep the order of the five statuses so the request is the same however they were clicked.
    this.selectedStatuses.set(this.statuses.filter((s) => statuses.includes(s)));
    this.error.set('');
    this.selection.clear();
    this.reload();
  }

  /** Everything except completed, in one step. */
  protected hideCompleted(): void {
    this.setStatuses(this.statuses.filter((s) => s !== 'completed'));
  }

  /** Changes only the status. A row that no longer matches the filter leaves the list; nothing refills it. */
  protected changeStatus(task: Task, status: TaskStatus): void {
    if (status === task.status) return;
    this.error.set('');
    this.pending.update((p) => ({ ...p, [task.id]: status }));
    const clear = () =>
      this.pending.update((p) => {
        const rest = { ...p };
        delete rest[task.id];
        return rest;
      });
    this.api.update(task.id, { status }).subscribe({
      next: (updated) => {
        const filter = this.selectedStatuses();
        const matches = filter.length === 0 || filter.includes(updated.status);
        this.tasks.update((current) => (matches ? current.map((t) => (t.id === task.id ? updated : t)) : current.filter((t) => t.id !== task.id)));
        if (!matches) this.selection.remove(task.id);
        clear();
      },
      error: () => {
        clear();
        this.error.set(`Could not change the status of #${task.number}.`);
      },
    });
  }

  /** The chosen size is saved to the profile, so it sticks across reloads, sign-ins and devices. */
  protected setPageSize(size: number): void {
    this.selection.clear();
    this.store.update({ pageSize: size as (typeof PAGE_SIZES)[number] }).subscribe(() => this.reload());
  }

  private async form(task?: Task): Promise<CreateTaskBody | undefined> {
    const data: TaskFormData = { timeZone: this.timeZone(), ...(task ? { task } : {}) };
    const ref = this.dialog.open<TaskFormDialog, TaskFormData, CreateTaskBody>(TaskFormDialog, { data });
    return firstValueFrom(ref.afterClosed());
  }

  protected async create(): Promise<void> {
    const body = await this.form();
    if (body) this.api.create(body).subscribe(() => this.reload());
  }

  protected async edit(task: Task): Promise<void> {
    const body = await this.form(task);
    if (!body) return;
    // The form always sends a complete task, so clearing a field means setting it to null.
    this.api
      .update(task.id, {
        title: body.title,
        notes: body.notes ?? null,
        status: body.status,
        dueAt: body.dueAt ?? null,
        ...(body.dueAt ? { dueAllDay: body.dueAllDay ?? false } : {}),
      })
      .subscribe(() => this.reload());
  }

  /** Ticks every row on the current page, or clears the selection. */
  protected selectPage(on: boolean): void {
    this.selection.set(on ? this.pageTasks().map((t) => t.id) : []);
  }

  /** Trashing can be undone, so there is no confirmation. A failure keeps the selection and the list as they were. */
  protected trashSelected(): void {
    this.error.set('');
    this.api.bulkTrash(this.selection.ids()).subscribe({
      next: () => {
        this.selection.clear();
        this.reload();
      },
      error: () => this.error.set('Could not move the selected tasks to the trash. Nothing was changed.'),
    });
  }

  protected trash(task: Task): void {
    this.api.trash(task.id).subscribe(() => {
      this.tasks.update((current) => current.filter((t) => t.id !== task.id));
      this.selection.remove(task.id);
    });
  }
}
