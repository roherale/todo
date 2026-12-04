import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import type { Task } from '@todo/shared';
import type { Observable } from 'rxjs';
import { MatTooltipModule } from '@angular/material/tooltip';
import { Icon } from '../../shared/icon';
import { ProfileStore } from '../../core/profile.store';
import { BulkBar } from '../../shared/bulk-bar';
import { Confirm } from '../../shared/confirm';
import { DuePipe } from '../../shared/due';
import { RowSelection } from '../../shared/selection';
import { TasksApi } from './tasks.api';

@Component({
  selector: 'app-trash-page',
  imports: [MatButtonModule, MatCheckboxModule, BulkBar, DuePipe, MatTooltipModule, Icon],
  templateUrl: './trash.page.html',
  styleUrl: './trash.page.scss',
})
export class TrashPage implements OnInit {
  private readonly api = inject(TasksApi);
  private readonly confirm = inject(Confirm);
  private readonly store = inject(ProfileStore);

  protected readonly tasks = signal<Task[]>([]);
  protected readonly nextCursor = signal<string | null>(null);
  protected readonly loaded = signal(false);
  protected readonly error = signal('');
  protected readonly selection = new RowSelection();
  /** Index of the first row of the page most recently loaded; select-all covers only the rows from here. */
  private readonly pageStart = signal(0);
  protected readonly pageTasks = computed(() => this.tasks().slice(this.pageStart()));
  protected readonly allSelected = computed(() => this.pageTasks().length > 0 && this.pageTasks().every((t) => this.selection.has(t.id)));
  protected readonly someSelected = computed(() => !this.allSelected() && this.pageTasks().some((t) => this.selection.has(t.id)));
  protected readonly timeZone = computed(() => this.store.profile()?.timezone ?? 'UTC');
  private readonly limit = computed(() => this.store.profile()?.pageSize ?? 10);

  ngOnInit(): void {
    this.load();
  }

  private load(): void {
    this.api.listTrash({ limit: this.limit() }).subscribe((page) => {
      this.tasks.set(page.items);
      this.pageStart.set(0);
      this.nextCursor.set(page.nextCursor);
      this.loaded.set(true);
    });
  }

  protected more(): void {
    this.selection.clear();
    this.api.listTrash({ limit: this.limit(), cursor: this.nextCursor() }).subscribe((page) => {
      this.pageStart.set(this.tasks().length);
      this.tasks.update((current) => [...current, ...page.items]);
      this.nextCursor.set(page.nextCursor);
    });
  }

  /** A task that leaves the list also leaves the selection, so the bar never counts a row that is gone. */
  private drop(id: string): void {
    this.tasks.update((current) => current.filter((t) => t.id !== id));
    this.selection.remove(id);
  }

  protected restore(task: Task): void {
    this.api.restore(task.id).subscribe(() => this.drop(task.id));
  }

  protected async purge(task: Task): Promise<void> {
    const ok = await this.confirm.ask({
      title: 'Delete permanently?',
      message: `"${task.title}" will be gone for good. This cannot be undone.`,
      confirmLabel: 'Delete permanently',
      destructive: true,
    });
    if (ok) this.api.purge(task.id).subscribe(() => this.drop(task.id));
  }

  protected async empty(): Promise<void> {
    const ok = await this.confirm.ask({
      title: 'Empty trash?',
      message: 'Every task in the trash will be deleted for good. This cannot be undone.',
      confirmLabel: 'Empty trash',
      destructive: true,
    });
    if (ok)
      this.api.emptyTrash().subscribe(() => {
        this.tasks.set([]);
        this.selection.clear();
      });
  }

  protected selectPage(on: boolean): void {
    this.selection.set(on ? this.pageTasks().map((t) => t.id) : []);
  }

  /** A failure keeps the selection and the list as they were. */
  private bulk(request: Observable<unknown>, failure: string): void {
    this.error.set('');
    request.subscribe({
      next: () => {
        this.selection.clear();
        this.load();
      },
      error: () => this.error.set(failure),
    });
  }

  protected restoreSelected(): void {
    this.bulk(this.api.bulkRestore(this.selection.ids()), 'Could not restore the selected tasks. Nothing was changed.');
  }

  protected async purgeSelected(): Promise<void> {
    const ids = this.selection.ids();
    const ok = await this.confirm.ask({
      title: 'Delete permanently?',
      message: `${ids.length === 1 ? '1 task' : `${ids.length} tasks`} will be gone for good. This cannot be undone.`,
      confirmLabel: 'Delete permanently',
      destructive: true,
    });
    if (ok) this.bulk(this.api.bulkPurge(ids), 'Could not delete the selected tasks. Nothing was changed.');
  }
}
