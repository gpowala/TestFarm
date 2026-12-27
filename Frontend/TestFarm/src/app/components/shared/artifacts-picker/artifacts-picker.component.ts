import { Component, EventEmitter, Input, OnDestroy, OnInit, Output } from '@angular/core';
import { Subscription } from 'rxjs';
import { ArtifactsApiHttpClientService } from '../../../services/artifacts-api-http-cient-service';
import { ArtifactDefinition } from '../../../models/artifact-definition';
import { Artifact } from '../../../models/artifact';

/** One artifact to install: which definition, and which of its builds. */
interface ArtifactRow {
  definitionId: number | null;
  builds: Artifact[];
  loading: boolean;
  error: string | null;
  artifactId: number | null;
}

/**
 * Picks the builds a run installs on its hosts before the tests: any number of rows, each an artifact
 * definition and one of its builds (the latest by default). A definition can be picked once.
 *
 *   <app-artifacts-picker [disabled]="saving" (selectedChange)="artifactIds = $event"
 *                         (incompleteChange)="artifactsIncomplete = $event"></app-artifacts-picker>
 */
@Component({
  selector: 'app-artifacts-picker',
  templateUrl: './artifacts-picker.component.html',
  styleUrls: ['./artifacts-picker.component.css']
})
export class ArtifactsPickerComponent implements OnInit, OnDestroy {
  @Input() disabled = false;

  /** Ids of the chosen builds, in the order of the rows. */
  @Output() selectedChange = new EventEmitter<number[]>();
  /** True while a row has no build chosen: such a row would silently install nothing. */
  @Output() incompleteChange = new EventEmitter<boolean>();

  definitions: ArtifactDefinition[] = [];
  definitionsLoaded = false;
  definitionsError: string | null = null;

  rows: ArtifactRow[] = [];

  private subscriptions = new Subscription();

  constructor(private artifactsApi: ArtifactsApiHttpClientService) {}

  ngOnInit(): void {
    this.subscriptions.add(this.artifactsApi.getAllArtifactsDefinitions().subscribe({
      next: definitions => {
        this.definitions = [...definitions].sort((a, b) => a.Name.localeCompare(b.Name));
        this.definitionsLoaded = true;
      },
      error: error => {
        console.error('Error fetching artifact definitions:', error);
        this.definitionsLoaded = true;
        this.definitionsError = 'The artifacts could not be read.';
      }
    }));
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
  }

  /** The definitions a row can still choose: its own, and those no other row has taken. */
  definitionsFor(row: ArtifactRow): ArtifactDefinition[] {
    const taken = new Set(this.rows.filter(other => other !== row).map(other => other.definitionId));
    return this.definitions.filter(definition => !taken.has(definition.Id));
  }

  get canAddRow(): boolean {
    return !this.disabled && this.rows.length < this.definitions.length;
  }

  addRow(): void {
    const row: ArtifactRow = { definitionId: null, builds: [], loading: false, error: null, artifactId: null };
    this.rows.push(row);

    // With one definition left there is nothing to choose.
    const free = this.definitionsFor(row);
    if (free.length === 1) {
      row.definitionId = free[0].Id;
      this.onDefinitionChange(row);
    } else {
      this.emit();
    }
  }

  removeRow(index: number): void {
    this.rows.splice(index, 1);
    this.emit();
  }

  onDefinitionChange(row: ArtifactRow): void {
    row.builds = [];
    row.artifactId = null;
    row.error = null;
    this.emit();

    const definitionId = row.definitionId;
    if (definitionId === null) {
      return;
    }

    row.loading = true;
    this.subscriptions.add(this.artifactsApi.getArtifactsByDefinitionId(definitionId).subscribe({
      next: builds => {
        // The row may have moved on to another definition while this answer was on its way.
        if (row.definitionId !== definitionId) {
          return;
        }
        row.loading = false;
        row.builds = [...builds].sort((a, b) => this.time(b) - this.time(a) || b.Id - a.Id);
        // The newest build is what is tested most of the time.
        row.artifactId = row.builds.length > 0 ? row.builds[0].Id : null;
        this.emit();
      },
      error: error => {
        console.error('Error fetching builds of the artifact:', error);
        if (row.definitionId !== definitionId) {
          return;
        }
        row.loading = false;
        row.error = 'The builds could not be read.';
        this.emit();
      }
    }));
  }

  onBuildChange(): void {
    this.emit();
  }

  private time(build: Artifact): number {
    const value = new Date(build.CreationTimestamp).getTime();
    return Number.isNaN(value) ? 0 : value;
  }

  /** What stands in the build select while there is nothing to choose from. */
  buildPlaceholder(row: ArtifactRow): string {
    if (row.definitionId === null) {
      return 'Choose the artifact first';
    }
    if (row.loading) {
      return 'Reading the builds…';
    }
    if (row.error) {
      return row.error;
    }
    return row.builds.length === 0 ? 'No build is registered yet' : 'Choose a build';
  }

  private emit(): void {
    this.selectedChange.emit(this.rows.filter(row => row.artifactId !== null).map(row => row.artifactId as number));
    this.incompleteChange.emit(this.rows.some(row => row.artifactId === null));
  }
}
