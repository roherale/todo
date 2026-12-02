import { Component } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialogModule } from '@angular/material/dialog';

@Component({
  selector: 'app-idle-warning',
  imports: [MatDialogModule, MatButtonModule],
  templateUrl: './idle-warning.dialog.html',
})
export class IdleWarningDialog {}
