import { Component, Injector, OnInit, TemplateRef, afterNextRender, computed, inject, signal, viewChild } from '@angular/core';
import { MatButtonModule, MatIconButton } from '@angular/material/button';
import { MatCheckbox, MatCheckboxModule } from '@angular/material/checkbox';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatTooltipModule } from '@angular/material/tooltip';
import { Icon } from '../../shared/icon';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatSelect, MatSelectModule } from '@angular/material/select';
import { PAGE_SIZES, TASK_STATUSES, type CreateTaskBody, type Task, type TaskStatus } from '@todo/shared';
import { firstValueFrom } from 'rxjs';
import { ProfileStore } from '../../core/profile.store';
import { BulkBar } from '../../shared/bulk-bar';
import { DuePipe, isOverdue } from '../../shared/due';
import { RowSelection } from '../../shared/selection';
import { STATUS_LABELS, TASK_DIALOG_CLASS, TaskFormDialog, type TaskFormData } from './task-form.dialog';
import { TasksApi } from './tasks.api';

@Component({
  selector: 'app-tasks-page',
  imports: [MatButtonModule, MatCheckboxModule, MatFormFieldModule, MatSelectModule, MatIconModule, BulkBar, DuePipe, MatDialogModule, MatTooltipModule, Icon],
  templateUrl: './tasks.page.html',
  styleUrl: './tasks.page.scss',
})
export class TasksPage implements OnInit {
  private readonly api = inject(TasksApi);
  private readonly dialog = inject(MatDialog);
  private readonly store = inject(ProfileStore);
  private readonly injector = inject(Injector);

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
  /** The status picked in the bar while its request is in flight; null again once it is done, so the same status can be picked again. */
  protected readonly bulkStatus = signal<TaskStatus | null>(null);
  private readonly done = signal<{ text: string; remaining: number } | null>(null);
  /** What was just done, shown to assistive technology until the number selected changes. */
  protected readonly announcement = computed(() => {
    const done = this.done();
    return done && done.remaining === this.selection.count() ? done.text : '';
  });
  private readonly setStatusControl = viewChild<MatSelect>('setStatus');
  private readonly selectAllControl = viewChild<MatCheckbox>('selectAll');
  private readonly statusFilterControl = viewChild<unknown, MatIconButton>('filterToggle', { read: MatIconButton });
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

  protected hidingCompleted(): boolean {
    const chosen = this.selectedStatuses();
    return chosen.length === this.statuses.length - 1 && !chosen.includes('completed');
  }

  protected toggleCompleted(): void {
    if (this.hidingCompleted()) this.setStatuses([]);
    else this.hideCompleted();
  }

  protected toggleStatus(status: TaskStatus, on: boolean): void {
    this.setStatuses(on ? [...this.selectedStatuses(), status] : this.selectedStatuses().filter((s) => s !== status));
  }

  /** A panel from the right: focus stays inside, Escape closes it, focus returns to the button. */
  protected openFilters(drawer: TemplateRef<unknown>): void {
    const panel = this.dialog.open(drawer, { panelClass: 'todo-drawer', position: { right: '0', top: '0' }, width: '320px', maxWidth: '85vw', height: '100dvh', autoFocus: 'fieldset input' });
    // Some browsers never focus a button that was clicked or tapped, so there is nothing for the dialog to
    // restore: focus goes to the Filters button explicitly, however the panel was closed.
    panel.afterClosed().subscribe(() => this.statusFilterControl()?.focus());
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
        this.error.set(`Could not change the status of ${task.title}.`);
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
    const ref = this.dialog.open<TaskFormDialog, TaskFormData, CreateTaskBody>(TaskFormDialog, { data, panelClass: TASK_DIALOG_CLASS, width: '640px' });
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

  /**
   * Sets one status on every selected task. There is no confirmation (it can be changed back) and no
   * reload: the rows are updated where they are, and rows the status filter no longer matches leave.
   */
  protected setStatusSelected(status: TaskStatus): void {
    const refs = this.selection.ids();
    if (refs.length === 0) return;
    this.error.set('');
    this.done.set(null);
    this.bulkStatus.set(status);
    this.api.bulkStatus(refs, status).subscribe({
      next: ({ updated }) => {
        const chosen = new Set(refs);
        const filter = this.selectedStatuses();
        const stays = filter.length === 0 || filter.includes(status);
        if (stays) {
          this.tasks.update((current) => current.map((t) => (chosen.has(t.id) ? { ...t, status } : t)));
        } else {
          // Every selected row has the same new status, so they all leave together.
          const before = this.tasks();
          this.pageStart.set(before.slice(0, this.pageStart()).filter((t) => !chosen.has(t.id)).length);
          this.tasks.set(before.filter((t) => !chosen.has(t.id)));
          this.selection.clear();
        }
        this.done.set({ text: `${updated} ${updated === 1 ? 'task' : 'tasks'} set to ${this.labels[status]}`, remaining: this.selection.count() });
        this.bulkStatus.set(null);
        this.focusAfterBulkStatus();
      },
      error: () => {
        this.bulkStatus.set(null);
        this.error.set('Could not change the status of the selected tasks. Nothing was changed.');
        this.focusAfterBulkStatus();
      },
    });
  }

  /** Back to the select while the bar is still there; otherwise to the next sensible control. */
  private focusAfterBulkStatus(): void {
    afterNextRender(
      () => {
        const target =
          this.selection.count() > 0 ? this.setStatusControl() : this.pageTasks().length > 0 ? this.selectAllControl() : this.statusFilterControl();
        target?.focus();
      },
      { injector: this.injector },
    );
  }

  protected trash(task: Task): void {
    this.api.trash(task.id).subscribe(() => {
      this.tasks.update((current) => current.filter((t) => t.id !== task.id));
      this.selection.remove(task.id);
    });
  }
}
