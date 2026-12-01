import { Component, OnInit, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatToolbarModule } from '@angular/material/toolbar';
import { Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { ActivityService } from './core/activity.service';
import { ProfileStore } from './core/profile.store';
import { SessionService } from './core/session.service';
import { Avatar } from './shared/avatar';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, MatToolbarModule, MatButtonModule, Avatar],
  template: `
    @if (profile(); as p) {
      <mat-toolbar>
        <span class="brand">Todo</span>
        <a mat-button routerLink="/tasks" routerLinkActive="active" ariaCurrentWhenActive="page">Tasks</a>
        <a mat-button routerLink="/trash" routerLinkActive="active" ariaCurrentWhenActive="page">Trash</a>
        <span class="spacer"></span>
        <a mat-button routerLink="/profile" aria-label="Profile">
          <app-avatar [src]="p.avatarUrl" [name]="p.displayName" />
        </a>
        <button mat-button (click)="signOut()">Sign out</button>
      </mat-toolbar>
    }
    <main><router-outlet /></main>
  `,
  styles: `
    .spacer { flex: 1; }
    mat-toolbar {
      border-bottom: 4px solid var(--todo-red); height: auto; min-height: 64px; flex-wrap: wrap; column-gap: 4px; padding-block: 4px;
      --mat-button-text-label-text-color: var(--todo-navy-ink);
      --mat-button-text-state-layer-color: var(--todo-navy-ink);
    }
    .brand { font-weight: 800; letter-spacing: 0.12em; text-transform: uppercase; margin-right: 16px; }
    a[mat-button]:not([aria-label]), button[mat-button] { font-family: var(--todo-font-label, inherit); font-weight: 600; letter-spacing: 0.14em; text-transform: uppercase; }
    a.active { box-shadow: inset 0 -3px var(--todo-navy-ink); border-radius: 0; }
    a.active, a.active:hover { font-weight: 800; }
    main { padding: 16px 24px; max-width: 1000px; margin: 0 auto; }
    @media (max-width: 640px) { main { padding: 16px; } .spacer { display: none; } }
  `,
})
export class App implements OnInit {
  private readonly store = inject(ProfileStore);
  private readonly activity = inject(ActivityService);
  private readonly session = inject(SessionService);
  private readonly router = inject(Router);

  protected readonly profile = this.store.profile;

  ngOnInit(): void {
    // Activity tracking only makes sense once the person is signed in.
    this.router.events.subscribe(() => {
      if (this.store.profile()) this.activity.start();
    });
  }

  protected signOut(): void {
    this.activity.stop();
    void this.session.signOut();
  }
}
