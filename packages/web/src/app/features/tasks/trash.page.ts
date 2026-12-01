import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import type { Task } from '@todo/shared';
import { ProfileStore } from '../../core/profile.store';
import { Confirm } from '../../shared/confirm';
import { DuePipe } from '../../shared/due';
import { TasksApi } from './tasks.api';

@Component({
  selector: 'app-trash-page',
  imports: [MatButtonModule, DuePipe],
  template: `
    <div class="bar">
      <h1>Trash</h1>
      <button mat-flat-button color="warn" (click)="empty()" [disabled]="tasks().length === 0">Empty trash</button>
    </div>
    @if (loaded() && tasks().length === 0) {
      <p>The trash is empty.</p>
    }
    <ul class="tasks">
      @for (task of tasks(); track task.id) {
        <li [attr.data-testid]="'task-' + task.number">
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
      position: relative; display: grid; grid-template-columns: 64px 1fr 80px 210px auto auto;
      gap: 8px 12px; align-items: center; margin-bottom: 8px; padding: 10px 12px 10px 28px;
      border: 1px solid var(--mat-sys-outline-variant);
    }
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
      li { grid-template-columns: 1fr auto; grid-template-areas: 'number void' 'title title' 'due due' 'restore purge'; }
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
  protected readonly timeZone = computed(() => this.store.profile()?.timezone ?? 'UTC');
  private readonly limit = computed(() => this.store.profile()?.pageSize ?? 10);

  ngOnInit(): void {
    this.api.listTrash({ limit: this.limit() }).subscribe((page) => {
      this.tasks.set(page.items);
      this.nextCursor.set(page.nextCursor);
      this.loaded.set(true);
    });
  }

  protected more(): void {
    this.api.listTrash({ limit: this.limit(), cursor: this.nextCursor() }).subscribe((page) => {
      this.tasks.update((current) => [...current, ...page.items]);
      this.nextCursor.set(page.nextCursor);
    });
  }

  protected restore(task: Task): void {
    this.api.restore(task.id).subscribe(() => this.tasks.update((current) => current.filter((t) => t.id !== task.id)));
  }

  protected async purge(task: Task): Promise<void> {
    const ok = await this.confirm.ask({
      title: 'Delete permanently?',
      message: `"${task.title}" will be gone for good. This cannot be undone.`,
      confirmLabel: 'Delete permanently',
      destructive: true,
    });
    if (ok) this.api.purge(task.id).subscribe(() => this.tasks.update((current) => current.filter((t) => t.id !== task.id)));
  }

  protected async empty(): Promise<void> {
    const ok = await this.confirm.ask({
      title: 'Empty trash?',
      message: 'Every task in the trash will be deleted for good. This cannot be undone.',
      confirmLabel: 'Empty trash',
      destructive: true,
    });
    if (ok) this.api.emptyTrash().subscribe(() => this.tasks.set([]));
  }
}
