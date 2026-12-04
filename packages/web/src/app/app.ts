import { Component, ElementRef, OnInit, effect, inject, viewChild } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatMenuModule } from '@angular/material/menu';
import { MatToolbarModule } from '@angular/material/toolbar';
import { Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { ActivityService } from './core/activity.service';
import { ProfileStore } from './core/profile.store';
import { SessionService } from './core/session.service';
import { Avatar } from './shared/avatar';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, MatToolbarModule, MatButtonModule, MatMenuModule, Avatar],
  templateUrl: './app.html',
  styleUrl: './app.scss',
})
export class App implements OnInit {
  private readonly store = inject(ProfileStore);
  private readonly activity = inject(ActivityService);
  private readonly session = inject(SessionService);
  private readonly router = inject(Router);

  protected readonly profile = this.store.profile;
  private readonly bar = viewChild('bar', { read: ElementRef<HTMLElement> });

  constructor() {
    // The bar can wrap (narrow screens, enlarged text), so what sticks below it follows its real height.
    effect((onCleanup) => {
      const bar = this.bar()?.nativeElement as HTMLElement | undefined;
      if (!bar || typeof ResizeObserver === 'undefined') return;
      const root = bar.ownerDocument.documentElement;
      const observer = new ResizeObserver(() => root.style.setProperty('--todo-bar', `${bar.offsetHeight}px`));
      observer.observe(bar, { box: 'border-box' });
      onCleanup(() => {
        observer.disconnect();
        root.style.removeProperty('--todo-bar');
      });
    });
  }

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
