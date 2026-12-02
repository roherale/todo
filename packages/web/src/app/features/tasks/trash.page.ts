import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import type { Task } from '@todo/shared';
import type { Observable } from 'rxjs';
import { ProfileStore } from '../../core/profile.store';
import { BulkBar } from '../../shared/bulk-bar';
import { Confirm } from '../../shared/confirm';
import { DuePipe } from '../../shared/due';
import { RowSelection } from '../../shared/selection';
import { TasksApi } from './tasks.api';

@Component({
  selector: 'app-trash-page',
  imports: [MatButtonModule, MatCheckboxModule, BulkBar, DuePipe],
  template: `
    <div class="bar">
      <h1>Trash</h1>
      <button mat-flat-button color="warn" (click)="empty()" [disabled]="tasks().length === 0">Empty trash</button>
    </div>
    @if (error()) {
      <p class="error" role="alert">{{ error() }}</p>
    }
    @if (loaded() && tasks().length === 0) {
      <p>The trash is empty.</p>
    }
    <app-bulk-bar [count]="selection.count()" (cleared)="selection.clear()">
      <button mat-flat-button class="restore" type="button" (click)="restoreSelected()">Restore</button>
      <button mat-stroked-button class="purge" color="warn" type="button" (click)="purgeSelected()">Delete permanently</button>
    </app-bulk-bar>
    @if (pageTasks().length > 0) {
      <mat-checkbox
        class="select-all"
        aria-label="Select all voided tasks on this page"
        [checked]="allSelected()"
        [indeterminate]="someSelected()"
        (change)="selectPage($event.checked)"
        >Select all on this page</mat-checkbox
      >
    }
    <ul class="tasks">
      @for (task of tasks(); track task.id) {
        <li [class.selected]="selection.has(task.id)" [attr.data-testid]="'task-' + task.number">
          <mat-checkbox
            class="pick"
            [aria-label]="'Select #' + task.number + ' ' + task.title"
            [checked]="selection.has(task.id)"
            (change)="selection.toggle(task.id, $event.checked)"
          />
          <span class="number">#{{ task.number }}</span>
          <span class="title">{{ task.title }}</span>
          <span class="void">Void</span>
          <span class="due">{{ task | due: timeZone() }}</span>
          <button mat-flat-button class="restore" (click)="restore(task)">Restore</button>
          <button mat-stroked-button class="purge" color="warn" (click)="purge(task)">Delete permanently</button>
        </li>
      }
    </ul>
    @if (nextCursor()) {
      <button mat-stroked-button (click)="more()">Load more</button>
    }
  `,
  styles: `
    .bar { display: flex; justify-content: space-between; align-items: center; }
    .tasks {
      --edge: var(--mat-sys-outline);
      list-style: none; padding: 0; margin: 0 0 16px;
    }
    @media (prefers-color-scheme: light) {
      .tasks { --edge: #46506b; }
    }
    li {
      position: relative; display: grid; grid-template-columns: 40px 64px 1fr 80px 210px auto auto;
      gap: 8px 12px; align-items: center; margin-bottom: 8px; padding: 10px 12px 10px 28px;
      border: 1px solid var(--mat-sys-outline-variant);
    }
    .select-all { display: block; margin: 0 0 8px; }
    .error { color: var(--mat-sys-error); font-weight: 600; margin: 8px 0; }
    li.selected { box-shadow: inset 0 0 0 3px var(--mat-sys-on-surface); }
    li::before {
      content: ''; position: absolute; inset: -1px auto -1px -1px; width: 14px; box-sizing: border-box;
      border: 2px solid var(--edge);
      background: repeating-linear-gradient(45deg, var(--edge) 0 2px, transparent 2px 6px);
    }
    .number { font-family: var(--todo-font-label, inherit); font-weight: 600; font-size: 1.25rem; letter-spacing: 0.04em; color: var(--mat-sys-on-surface-variant); }
    .title { font-weight: 600; overflow-wrap: anywhere; color: var(--mat-sys-on-surface-variant); }
    .void {
      justify-self: start; padding: 1px 8px; border: 2px solid var(--mat-sys-on-surface-variant); color: var(--mat-sys-on-surface-variant);
      font-family: var(--todo-font-label, inherit); font-weight: 600; font-size: 0.8125rem; letter-spacing: 0.16em; text-transform: uppercase; transform: rotate(-2deg);
    }
    .due { color: var(--mat-sys-on-surface-variant); }
    .restore { --mat-button-filled-container-color: var(--mat-sys-secondary); --mat-button-filled-label-text-color: var(--mat-sys-on-secondary); }
    .purge { margin-left: 16px; --mat-button-outlined-label-text-color: var(--mat-sys-error); --mat-button-outlined-outline-color: var(--mat-sys-error); }
    @media (max-width: 640px) {
      li { grid-template-columns: auto 1fr auto; grid-template-areas: 'pick number void' 'title title title' 'due due due' 'restore restore purge'; }
      .pick { grid-area: pick; }
      .number { grid-area: number; } .void { grid-area: void; justify-self: end; }
      .title { grid-area: title; } .due { grid-area: due; }
      .restore { grid-area: restore; justify-self: start; } .purge { grid-area: purge; justify-self: end; margin-left: 0; }
    }
  `,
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
      const listed = new Set(page.items.map((t) => t.id));
      this.selection.set(this.selection.ids().filter((id) => listed.has(id)));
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
