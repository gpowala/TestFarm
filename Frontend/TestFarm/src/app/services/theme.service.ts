import { Injectable } from '@angular/core';
import { BehaviorSubject } from 'rxjs';

export type Theme = 'light' | 'dark';

/**
 * Owns the active theme. The theme is a `data-theme` attribute on <html>;
 * all colours are CSS custom properties keyed off it (see src/styles/_tokens.css).
 *
 * Anything drawn outside CSS — i.e. the Chart.js canvases — subscribes to
 * `theme$` and redraws, because a canvas cannot react to a CSS variable change.
 */
@Injectable({ providedIn: 'root' })
export class ThemeService {
  private static readonly STORAGE_KEY = 'tf-theme';

  private readonly themeSubject = new BehaviorSubject<Theme>(this.readInitialTheme());
  readonly theme$ = this.themeSubject.asObservable();

  constructor() {
    this.apply(this.themeSubject.value);
  }

  get theme(): Theme {
    return this.themeSubject.value;
  }

  get isDark(): boolean {
    return this.theme === 'dark';
  }

  toggle(): void {
    this.set(this.isDark ? 'light' : 'dark');
  }

  set(theme: Theme): void {
    localStorage.setItem(ThemeService.STORAGE_KEY, theme);
    this.apply(theme);
    this.themeSubject.next(theme);
  }

  /** Saved choice wins; otherwise follow the operating system. */
  private readInitialTheme(): Theme {
    const saved = localStorage.getItem(ThemeService.STORAGE_KEY);
    if (saved === 'dark' || saved === 'light') {
      return saved;
    }
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  private apply(theme: Theme): void {
    document.documentElement.setAttribute('data-theme', theme);
  }
}
