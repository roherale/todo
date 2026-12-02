import { Component, computed, input, signal } from '@angular/core';

/** The user's picture, or their initials when there is none or it fails to load. */
@Component({
  selector: 'app-avatar',
  templateUrl: './avatar.html',
  styleUrl: './avatar.scss',
})
export class Avatar {
  readonly src = input<string | null | undefined>(null);
  readonly name = input('');
  protected readonly failed = signal(false);
  protected readonly initials = computed(() => {
    const words = this.name().trim().split(/\s+/).filter(Boolean);
    const letters = words.length > 1 ? [words[0]![0], words[words.length - 1]![0]] : [words[0]?.slice(0, 2)];
    return letters.join('').toUpperCase() || '?';
  });
}
