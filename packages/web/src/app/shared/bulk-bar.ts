import { Component, input, output } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatTooltipModule } from '@angular/material/tooltip';
import { Icon } from './icon';

/**
 * The bar shown while rows are selected: how many, the actions for them (projected), and Clear.
 * The count is always announced politely, even when the bar itself is not on screen yet.
 */
@Component({
  selector: 'app-bulk-bar',
  imports: [MatButtonModule, MatTooltipModule, Icon],
  templateUrl: './bulk-bar.html',
  styleUrl: './bulk-bar.scss',
})
export class BulkBar {
  readonly count = input.required<number>();
  /** What was just done, announced in place of the count until the selection changes. */
  readonly announcement = input<string>('');
  readonly cleared = output<void>();
}
