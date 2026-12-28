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
  /** The build the row started with, when the picker was opened on the builds of a run. */
  initialArtifactId: number | null;
}

/**
 * Picks the builds a run installs on its hosts before the tests: any number of rows, each an artifact
 * definition and one of its builds (the latest by default). A definition can be picked once.
 *
 *   <app-artifacts-picker [disabled]="saving" (selectedChange)="artifactIds = $event"
 *                         (incompleteChange)="artifactsIncomplete = $event"></app-artifacts-picker>
 *
 * With `initial` the picker starts from builds that are already chosen - those of a run that is run
 * again - instead of from nothing: one row per build, that build selected and marked in the list, so
 * another build of the same artifact is one choice away.
 */
@Component({
  selector: 'app-artifacts-picker',
  templateUrl: './artifacts-picker.component.html',
  styleUrls: ['./artifacts-picker.component.css']
})
export class ArtifactsPickerComponent implements OnInit, OnDestroy {
  @Input() disabled = false;
  /** Builds the rows start with. Read once, when the picker is created. */
  @Input() initial: Artifact[] | null = null;
  /** How a build of `initial` is marked in its list: "(this run)". */
  @Input() initialLabel = 'this run';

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
    for (const artifact of this.initial ?? []) {
      // The build itself is listed at once, so the row says what is chosen while the other builds load.
      const row: ArtifactRow = {
        definitionId: artifact.ArtifactDefinitionId, builds: [artifact], loading: false, error: null,
        artifactId: artifact.Id, initialArtifactId: artifact.Id
      };
      this.rows.push(row);
      this.loadBuilds(row, artifact);
    }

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
    const row: ArtifactRow = { definitionId: null, builds: [], loading: false, error: null, artifactId: null, initialArtifactId: null };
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
    row.initialArtifactId = null;
    row.error = null;
    this.emit();

    if (row.definitionId !== null) {
      this.loadBuilds(row, null);
    }
  }

  /**
   * Reads the builds of the row's artifact. `keep` is the build the row already has chosen (a build of
   * `initial`): it stays chosen, and stays in the list even when the backend no longer lists it. Without
   * it the newest build is chosen - what is tested most of the time.
   */
  private loadBuilds(row: ArtifactRow, keep: Artifact | null): void {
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

        const listed = keep && !builds.some(build => build.Id === keep.Id) ? [...builds, keep] : [...builds];
        row.builds = listed.sort((a, b) => this.time(b) - this.time(a) || b.Id - a.Id);

        if (!keep) {
          row.artifactId = row.builds.length > 0 ? row.builds[0].Id : null;
        }
        this.emit();
      },
      error: error => {
        console.error('Error fetching builds of the artifact:', error);
        if (row.definitionId !== definitionId) {
          return;
        }
        row.loading = false;
        // A row that started with a build keeps it: what could not be read is only what else there is.
        row.error = keep ? null : 'The builds could not be read.';
        this.emit();
      }
    }));
  }

  /** What is said after a build in its list: the newest one, and the one the row started with. */
  buildSuffix(row: ArtifactRow, build: Artifact, first: boolean): string {
    const marks = [];
    if (build.Id === row.initialArtifactId) {
      marks.push(this.initialLabel);
    }
    if (first && !row.loading) {
      marks.push('latest');
    }
    return marks.length > 0 ? ` (${marks.join(', ')})` : '';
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
