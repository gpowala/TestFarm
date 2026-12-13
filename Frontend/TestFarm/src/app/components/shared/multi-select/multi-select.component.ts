import { ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, EventEmitter, HostListener, Input, OnDestroy, OnInit, Output } from '@angular/core';

export interface MultiSelectOption {
  value: string;
  label: string;
}

/**
 * A dropdown of checkboxes with an "All" row on top - the filter used wherever a chart or a table can be
 * narrowed to a set of values (tests branches, artifacts).
 *
 *   <app-multi-select label="Tests branch" [options]="branchOptions" [selected]="selectedBranches"
 *                     (selectedChange)="selectedBranches = $event; redraw()"></app-multi-select>
 *
 * `selected` holds the chosen option values. The component never mutates it: every change emits a new
 * array, so the parent decides what a selection means (all = no filtering, none = nothing to show).
 */
@Component({
  selector: 'app-multi-select',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="tf-dropdown">
      <button type="button" class="tf-dropdown-trigger as-select" [class.active]="open"
              aria-haspopup="true" [attr.aria-expanded]="open" (click)="open = !open">
        <span class="multi-select-summary">{{ label }}: {{ summary }}</span>
        <app-icon name="chevron-down-alt"></app-icon>
      </button>
      <div class="tf-menu" [class.align-left]="align === 'left'" *ngIf="open" role="group" [attr.aria-label]="label">
        <label class="tf-menu-check">
          <input type="checkbox" [checked]="allSelected" [indeterminate]="someSelected" (change)="toggleAll()">
          <span>All</span>
        </label>
        <div class="tf-menu-divider"></div>
        <label class="tf-menu-check" *ngFor="let option of options" [title]="option.label">
          <input type="checkbox" [checked]="isSelected(option.value)" (change)="toggle(option.value)">
          <span class="multi-select-option">{{ option.label }}</span>
        </label>
      </div>
    </div>
  `,
  styles: [
    ':host { display: inline-block; }',
    // A long branch name must stretch neither the toolbar nor the menu.
    '.multi-select-summary { max-width: 280px; overflow: hidden; text-overflow: ellipsis; }',
    '.tf-menu { max-width: min(440px, 80vw); }',
    '.tf-menu.align-left { left: 0; right: auto; }',
    '.multi-select-option { overflow: hidden; text-overflow: ellipsis; }'
  ]
})
export class MultiSelectComponent implements OnInit, OnDestroy {
  /** What is being chosen, shown on the trigger: "Tests branch". */
  @Input() label = '';
  @Input() options: MultiSelectOption[] = [];
  /** Which edge of the trigger the menu lines up with; use 'left' when the control sits at the start of a row. */
  @Input() align: 'left' | 'right' = 'right';
  @Input() selected: string[] = [];
  @Output() selectedChange = new EventEmitter<string[]>();

  open = false;

  constructor(private host: ElementRef<HTMLElement>, private changeDetector: ChangeDetectorRef) {}

  // Closing on an outside click is listened for in the capture phase: dialogs stop click propagation at
  // their container, so a bubbling document listener would never hear a click made inside a dialog.
  private readonly closeOnOutsideClick = (event: MouseEvent) => {
    if (this.open && !this.host.nativeElement.contains(event.target as Node)) {
      this.open = false;
      this.changeDetector.markForCheck();
    }
  };

  ngOnInit(): void {
    document.addEventListener('click', this.closeOnOutsideClick, true);
  }

  ngOnDestroy(): void {
    document.removeEventListener('click', this.closeOnOutsideClick, true);
  }

  get allSelected(): boolean {
    return this.options.length > 0 && this.options.every(option => this.selected.includes(option.value));
  }

  /** Some, but not all: the "All" box shows the in-between state. */
  get someSelected(): boolean {
    return !this.allSelected && this.options.some(option => this.selected.includes(option.value));
  }

  /** The trigger says what is chosen without opening the menu. */
  get summary(): string {
    const chosen = this.options.filter(option => this.selected.includes(option.value));
    if (chosen.length === 1) {
      return chosen[0].label;
    }
    if (chosen.length === 0) {
      return 'None';
    }
    return chosen.length === this.options.length ? 'All' : `${chosen.length} of ${this.options.length}`;
  }

  isSelected(value: string): boolean {
    return this.selected.includes(value);
  }

  toggle(value: string): void {
    // Keep the options' own order, whatever order they were ticked in.
    this.selectedChange.emit(
      this.options
        .map(option => option.value)
        .filter(candidate => candidate === value ? !this.isSelected(value) : this.isSelected(candidate))
    );
  }

  toggleAll(): void {
    this.selectedChange.emit(this.allSelected ? [] : this.options.map(option => option.value));
  }

  @HostListener('keydown.escape')
  onEscape(): void {
    this.open = false;
  }
}
