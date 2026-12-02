import { Component, input, output } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';

/**
 * The bar shown while rows are selected: how many, the actions for them (projected), and Clear.
 * The count is always announced politely, even when the bar itself is not on screen yet.
 */
@Component({
  selector: 'app-bulk-bar',
  imports: [MatButtonModule],
  templateUrl: './bulk-bar.html',
  styleUrl: './bulk-bar.scss',
})
export class BulkBar {
  readonly count = input.required<number>();
  readonly cleared = output<void>();
}
