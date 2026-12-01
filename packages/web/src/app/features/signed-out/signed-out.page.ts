import { Component } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';

@Component({
  selector: 'app-signed-out-page',
  imports: [MatButtonModule],
  template: `
    <div class="card">
      <h1>You're signed out</h1>
      <p>Sign in again to carry on.</p>
      <a mat-flat-button href="/auth/login">Sign in</a>
    </div>
  `,
  styles: `
    .card { max-width: 480px; margin: 32px auto; padding: 8px 24px 24px; border: 1px solid var(--mat-sys-outline-variant); }
  `,
})
export class SignedOutPage {}
