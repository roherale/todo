import { computed, signal } from '@angular/core';

/** The rows a person has ticked, by id. Both task lists use it. */
export class RowSelection {
  private readonly chosen = signal<ReadonlySet<string>>(new Set());
  readonly count = computed(() => this.chosen().size);
  readonly ids = computed(() => [...this.chosen()]);

  has(id: string): boolean {
    return this.chosen().has(id);
  }

  toggle(id: string, on: boolean): void {
    const next = new Set(this.chosen());
    if (on) next.add(id);
    else next.delete(id);
    this.chosen.set(next);
  }

  /** Replaces the selection with exactly these ids. */
  set(ids: readonly string[]): void {
    this.chosen.set(new Set(ids));
  }

  remove(id: string): void {
    if (this.chosen().has(id)) this.toggle(id, false);
  }

  clear(): void {
    if (this.chosen().size > 0) this.chosen.set(new Set());
  }
}
