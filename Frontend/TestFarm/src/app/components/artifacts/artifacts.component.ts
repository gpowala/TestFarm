import { Component, OnDestroy, OnInit } from '@angular/core';
import { ArtifactsApiHttpClientService } from 'src/app/services/artifacts-api-http-cient-service';
import { ArtifactDefinition } from 'src/app/models/artifact-definition';
import { Artifact, commitSubject } from 'src/app/models/artifact';
import { ActivatedRoute } from '@angular/router';
import { catchError, tap, of, Subscription } from 'rxjs';

class ArtifactRow {
  active: boolean = false;
  checked: boolean = false;
  hovering: boolean = false;
  /** Its details - the commit message in full, the links, the tags - are shown under the row. */
  open: boolean = false;

  constructor(public artifact: Artifact) {}
}

@Component({
  selector: 'app-artifacts',
  templateUrl: './artifacts.component.html',
  styleUrls: ['./artifacts.component.css']
})
export class ArtifactsComponent implements OnInit, OnDestroy {
  artifactDefinition?: ArtifactDefinition;

  artifacts: Artifact[] = [];
  artifactsRows: ArtifactRow[] = [];
  filteredArtifactsRows: ArtifactRow[] = [];

  totalBuilds: number = 0;
  activeRepositories: number = 0;
  activeBranches: number = 0;
  lastBuild: Date | null = null;

  sortDirection: { [key: string]: 'asc' | 'desc' } = {};

  searchTerm: string = '';

  showAddArtifactDialog: boolean = false;

  /**
   * The artifact the page was opened for (/artifacts/<definition>?artifact=<id>, the link of a run's
   * details): it is shown with its details open, marked as the current row and scrolled into view.
   */
  private focusedArtifactId: number | null = null;
  private querySubscription: Subscription | null = null;

  constructor(private route: ActivatedRoute, private artifactsApiHttpClientService: ArtifactsApiHttpClientService) {}

  ngOnInit() {
    let artifactDefinitionId = this.route.snapshot.paramMap.get('artifactDefinitionId');

    this.querySubscription = this.route.queryParamMap.subscribe(params => {
      const artifactId = Number(params.get('artifact'));
      this.focusedArtifactId = Number.isInteger(artifactId) && artifactId > 0 ? artifactId : null;
      this.focusArtifact();
    });

    if (artifactDefinitionId) {
      this.loadArtifactDefinition(+artifactDefinitionId);
      this.loadArtifactsFromDefinition(+artifactDefinitionId);
    }
  }

  ngOnDestroy() {
    this.querySubscription?.unsubscribe();
  }

  loadArtifactDefinition(artifactDefinitionId: number) {
    this.artifactsApiHttpClientService.getArtifactDefinitionById(artifactDefinitionId).subscribe(
      (data: ArtifactDefinition) => {
        this.artifactDefinition = data;
      },
      (error: any) => {
        console.error('Error fetching artifact definition data:', error);
      }
    );
  }

  loadArtifactsFromDefinition(artifactDefinitionId: number) {
    this.artifactsApiHttpClientService.getArtifactsByDefinitionId(artifactDefinitionId).pipe(
      tap({
        next: (data: Artifact[]) => {
          this.artifacts = data;
          this.artifactsRows = data.map(artifact => new ArtifactRow(artifact));
          this.filteredArtifactsRows = [...this.artifactsRows];

          this.totalBuilds = data.length;
          this.activeRepositories = new Set(data.filter(artifact => artifact.Repository).map(artifact => artifact.Repository)).size;
          this.activeBranches = new Set(data.filter(artifact => artifact.Branch).map(artifact => artifact.Branch)).size;

          const sortedByDate = [...data].sort((a, b) => new Date(b.CreationTimestamp).getTime() - new Date(a.CreationTimestamp).getTime());
          this.lastBuild = sortedByDate.length > 0 ? new Date(sortedByDate[0].CreationTimestamp) : null;

          this.sortDirection = { 'createdAt': 'asc' };
          this.sortTable('createdAt');

          // The list is filtered again, so a search typed while it loaded still holds.
          this.filterData();
          this.focusArtifact();
        }
      }),
      catchError((error: any) => {
        console.error('Error fetching artifacts data:', error);
        return of([]);
      })
    ).subscribe();
  }

  /** Opens and marks the artifact the page was asked for, once it is among the loaded rows. */
  private focusArtifact(): void {
    const artifactId = this.focusedArtifactId;
    const row = artifactId === null ? undefined : this.artifactsRows.find(candidate => candidate.artifact.Id === artifactId);
    if (!row) {
      return;
    }

    // A search that hides the artifact would make the link lead nowhere.
    if (!this.filteredArtifactsRows.includes(row)) {
      this.searchTerm = '';
      this.filterData();
    }

    this.artifactsRows.forEach(other => other.active = false);
    row.active = true;
    row.checked = true;
    row.open = true;

    // After the rows are in the DOM.
    setTimeout(() => document.getElementById(this.rowId(row))?.scrollIntoView({ block: 'center' }), 0);
  }

  rowId(row: ArtifactRow): string {
    return `artifact-${row.artifact.Id}`;
  }

  trackByRow(_index: number, row: ArtifactRow): number {
    return row.artifact.Id;
  }

  /** Clicking a row marks it reviewed (checked) and current (active); the class also carries the hover. */
  rowClass(row: ArtifactRow): string {
    const state = row.checked && row.active ? 'row-checked-and-active'
      : row.checked ? 'row-checked'
      : row.active ? 'row-active'
      : 'row-inactive';
    return row.hovering ? `${state}-hovering` : state;
  }

  markRowReviewed(row: ArtifactRow, event: MouseEvent): void {
    row.checked = true;

    this.artifactsRows.forEach(row => row.active = false);
    row.active = true;
  }

  removeRowFromReviewed(row: ArtifactRow, event: MouseEvent): void {
    row.checked = false;
    this.artifactsRows.forEach(row => row.active = false);
  }

  /** Shows or hides the details of an artifact; the click is not a review of the row. */
  toggleDetails(row: ArtifactRow, event: MouseEvent): void {
    event.stopPropagation();
    row.open = !row.open;
  }

  /** First line of a commit message: what the list has room for. */
  subjectOf(message: string | null | undefined): string {
    return commitSubject(message);
  }

  sortTable(column: string): void {
    const isCurrentSort = this.sortDirection[column];
    const direction: 'asc' | 'desc' = isCurrentSort === 'asc' ? 'desc' : 'asc';
    this.sortDirection = { [column]: direction };

    const compare = (a: ArtifactRow, b: ArtifactRow): number => {
      let aValue: any;
      let bValue: any;

      // Get the values to compare based on column
      switch (column) {
        case 'artifactId':
          aValue = a.artifact.Id;
          bValue = b.artifact.Id;
          break;
        case 'buildId':
          aValue = a.artifact.BuildId;
          bValue = b.artifact.BuildId;
          break;
        case 'buildName':
          aValue = a.artifact.BuildName;
          bValue = b.artifact.BuildName;
          break;
        case 'repository':
          aValue = a.artifact.Repository;
          bValue = b.artifact.Repository;
          break;
        case 'branch':
          aValue = a.artifact.Branch;
          bValue = b.artifact.Branch;
          break;
        case 'revision':
          aValue = a.artifact.Revision;
          bValue = b.artifact.Revision;
          break;
        case 'createdAt':
          aValue = a.artifact.CreationTimestamp;
          bValue = b.artifact.CreationTimestamp;
          break;
        default:
          aValue = '';
          bValue = '';
      }

      if (typeof aValue === 'string') {
        aValue = aValue.toLowerCase();
        bValue = (bValue ?? '').toString().toLowerCase();
      }

      if (aValue < bValue) return direction === 'asc' ? -1 : 1;
      if (aValue > bValue) return direction === 'asc' ? 1 : -1;
      return 0;
    };

    // Both lists, so that the order survives a change of the search.
    this.artifactsRows.sort(compare);
    this.filteredArtifactsRows.sort(compare);

    this.updateSortIndicators(column, direction);
  }

  updateSortIndicators(activeColumn: string, direction: 'asc' | 'desc'): void {
    document.querySelectorAll('#artifactsTable .column-sortable svg').forEach(svg => {
      (svg as HTMLElement).style.opacity = '0.5';
      svg.innerHTML = '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M7 16V4m0 0L3 8m4-4l4 4m6 0v12m0 0l4-4m-4 4l-4-4"></path>';
    });

    const activeSortSvg = document.querySelector(`#artifactsTable [data-sort="${activeColumn}"] svg`);
    if (activeSortSvg) {
      (activeSortSvg as HTMLElement).style.opacity = '1';
      activeSortSvg.innerHTML = direction === 'asc'
        ? '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 15l7-7 7 7"></path>'
        : '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"></path>';
    }
  }

  resetSortIndicators(): void {
    this.sortDirection = {};
    // Use setTimeout to ensure DOM is rendered
    setTimeout(() => {
      document.querySelectorAll('#artifactsTable .column-sortable svg').forEach(svg => {
        (svg as HTMLElement).style.opacity = '0.5';
        svg.innerHTML = '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M7 16V4m0 0L3 8m4-4l4 4m6 0v12m0 0l4-4m-4 4l-4-4"></path>';
      });
    }, 0);
  }

  onSearchChange(event: any): void {
    this.searchTerm = event.target.value;
    this.filterData();
  }

  filterData(): void {
    const term = this.searchTerm.trim().toLowerCase();

    if (!term) {
      this.filteredArtifactsRows = [...this.artifactsRows];
    } else {
      this.filteredArtifactsRows = this.artifactsRows.filter(row => {
        const artifact = row.artifact;

        // Search across all relevant fields
        const searchableContent = [
          artifact.BuildId || '',
          artifact.BuildName || '',
          artifact.Repository || '',
          artifact.Branch || '',
          artifact.Revision || '',
          artifact.CommitMessage || ''
        ].join(' ').toLowerCase();

        return searchableContent.includes(term);
      });
    }
  }

  addArtifact() {
    this.showAddArtifactDialog = true;
  }

  artifactAdded(result: any) {
    this.showAddArtifactDialog = false;

    this.artifactsApiHttpClientService.addArtifact(
      result.ArtifactDefinitionId,
      result.BuildId,
      result.BuildName,
      result.Repository,
      result.Branch,
      result.Revision,
      result.WorkItemUrl,
      result.BuildPageUrl,
      result.Tags,
      result.CommitMessage
    ).subscribe(
      (data: any) => {
        if (this.artifactDefinition) {
          this.loadArtifactsFromDefinition(this.artifactDefinition.Id);
        }
        console.log('Artifact added successfully:', data);
      },
      (error: any) => {
        console.error('Error adding artifact:', error);
      }
    );
  }

  artifactDialogClosed() {
    this.showAddArtifactDialog = false;
  }
}
