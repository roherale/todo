import { Component, input, output } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';

/**
 * The bar shown while rows are selected: how many, the actions for them (projected), and Clear.
 * The count is always announced politely, even when the bar itself is not on screen yet.
 */
@Component({
  selector: 'app-bulk-bar',
  imports: [MatButtonModule],
  template: `
    <span class="sr-only" role="status">{{ count() > 0 ? count() + ' selected' : '' }}</span>
    @if (count() > 0) {
      <div class="bar" role="region" aria-label="Actions for the selected tasks">
        <span class="count" aria-hidden="true">{{ count() }} selected</span>
        <span class="actions"><ng-content /></span>
        <button mat-button type="button" (click)="cleared.emit()">Clear selection</button>
      </div>
    }
  `,
  styles: `
    :host { display: block; position: sticky; top: 0; z-index: 2; }
    .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
    .bar {
      display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; margin: 0 0 8px; padding: 8px 16px;
      background: var(--todo-navy); color: var(--todo-navy-ink);
      --mat-button-text-label-text-color: var(--todo-navy-ink);
      --mat-button-text-state-layer-color: var(--todo-navy-ink);
      --mat-button-outlined-label-text-color: var(--todo-navy-ink);
      --mat-button-outlined-outline-color: var(--todo-navy-ink);
    }
    .count { font-family: var(--todo-font-label, inherit); font-weight: 600; letter-spacing: 0.1em; text-transform: uppercase; }
    .actions { display: flex; flex-wrap: wrap; gap: 8px; flex: 1; }
    @media (max-width: 640px) {
      :host { top: auto; bottom: 0; }
      .bar { margin: 0; }
    }
  `,
})
export class BulkBar {
  readonly count = input.required<number>();
  readonly cleared = output<void>();
}
