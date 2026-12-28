import { Component, OnDestroy, OnInit } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { Subscription, forkJoin } from 'rxjs';
import { GridsApiHttpClientService } from '../../services/grids-api-http-cient-service';
import { GroupsApiHttpClientService } from '../../services/groups-api-http-cient-service';
import { RepositoriesApiHttpClientService } from '../../services/repositories-api-http-cient-service';
import { SuitesApiHttpClientService } from '../../services/suites-api-http-cient-service';
import { GridDescription } from '../../models/grid-description';
import { GroupEntryDraft, GroupListEntry, GroupRunProblem, ScheduleGroupRunRequest, ScheduleGroupRunResponse } from '../../models/group';
import { RepositoryBranch } from '../../models/repository-tests';
import { SuiteListEntry } from '../../models/suite';

/** A repository the tests suites of the chosen group belong to, with the branch its suites run on. */
interface GroupRepository {
  name: string;
  branches: RepositoryBranch[];
  defaultBranch: string | null;
  /** Null is the repository's default branch. */
  branch: string | null;
}

/**
 * Runs a group: asks for what a group does not say by itself - the name of the run, the tests branch of each
 * repository, the builds to install, whom to tell - and shows beside it what the run will consist of on
 * those branches: one run per suite, with the number of tests or benchmarks and the grid.
 *
 * A branch is asked for the repositories of the group's tests suites only: benchmarks have no branch of their
 * own and always run on the default branch.
 *
 * Address: /group-runs/new?group=<group id>.
 */
@Component({
  selector: 'app-schedule-group-run',
  templateUrl: './schedule-group-run.component.html',
  styleUrls: ['./schedule-group-run.component.css']
})
export class ScheduleGroupRunComponent implements OnInit, OnDestroy {
  groups: GroupListEntry[] = [];
  groupsLoaded = false;
  groupsError: string | null = null;
  groupId: number | null = null;

  suites: SuiteListEntry[] = [];
  suitesLoaded = false;
  grids: GridDescription[] = [];

  repositories: GroupRepository[] = [];
  /** True when the chosen group has a benchmarks suite: the page says where those run. */
  hasBenchmarks = false;

  name = '';
  /** True once the name was typed by hand; until then it follows the group. */
  nameEdited = false;

  artifactIds: number[] = [];
  artifactsIncomplete = false;
  teamsNotificationUrl = '';

  // The plan beside the form
  planEntries: GroupEntryDraft[] = [];
  planBranches: { [repositoryName: string]: string | null } = {};
  planBlocked = 0;
  planLoading = false;

  submitting = false;
  submitError: string | null = null;
  problems: GroupRunProblem[] = [];
  /** The group run that was just scheduled, kept on the page only when a suite was left out of it. */
  scheduled: ScheduleGroupRunResponse | null = null;

  /** When the page was opened: what the suggested name carries, so two runs of a day can be told apart. */
  private readonly openedAt = new Date();

  private subscriptions = new Subscription();
  private groupSubscriptions = new Subscription();

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private groupsApi: GroupsApiHttpClientService,
    private suitesApi: SuitesApiHttpClientService,
    private gridsApi: GridsApiHttpClientService,
    private repositoriesApi: RepositoriesApiHttpClientService
  ) {}

  ngOnInit(): void {
    const preset = Number(this.route.snapshot.queryParamMap.get('group'));

    this.subscriptions.add(this.groupsApi.getGroups().subscribe({
      next: groups => {
        this.groups = groups;
        this.groupsLoaded = true;

        if (Number.isInteger(preset) && groups.some(group => group.Id === preset)) {
          this.groupId = preset;
        } else if (groups.length === 1) {
          this.groupId = groups[0].Id;
        }
        this.onGroupChange();
      },
      error: error => {
        console.error('Error fetching groups:', error);
        this.groupsLoaded = true;
        this.groupsError = this.describeError(error, 'The groups could not be read.');
      }
    }));

    // Both kinds: the plan beside the form names the suite of every line of the group.
    this.subscriptions.add(forkJoin([this.suitesApi.getSuites(null, 'tests'), this.suitesApi.getSuites(null, 'benchmarks')]).subscribe({
      next: ([testsSuites, benchmarksSuites]) => {
        this.suites = [...testsSuites, ...benchmarksSuites];
        this.suitesLoaded = true;
      },
      error: error => {
        console.error('Error fetching suites:', error);
        this.suitesLoaded = true;
      }
    }));

    this.subscriptions.add(this.gridsApi.getAllGridsData().subscribe({
      next: grids => { this.grids = grids; },
      error: error => console.error('Error fetching grids:', error)
    }));
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
    this.groupSubscriptions.unsubscribe();
  }

  private describeError(error: any, fallback: string): string {
    const body = error?.error;
    if (body && typeof body === 'object') {
      return body.details || body.error || fallback;
    }
    return fallback;
  }

  // --- the group --------------------------------------------------------------

  get selectedGroup(): GroupListEntry | null {
    return this.groups.find(group => group.Id === this.groupId) ?? null;
  }

  /** Everything that follows from the group: its lines, and the repositories whose branch can be chosen. */
  onGroupChange(): void {
    this.groupSubscriptions.unsubscribe();
    this.groupSubscriptions = new Subscription();
    this.clearOutcome();

    const group = this.selectedGroup;

    this.planEntries = group ? group.Entries.map(entry => ({ SuiteId: entry.SuiteId, GridName: entry.GridName })) : [];
    this.planBranches = {};

    this.hasBenchmarks = !!group && group.Entries.some(entry => entry.Kind === 'benchmarks');

    // A branch can be chosen for the repositories of tests suites only.
    const names = group
      ? Array.from(new Set(group.Entries.filter(entry => entry.Kind !== 'benchmarks').map(entry => entry.RepositoryName).filter((name): name is string => !!name))).sort((a, b) => a.localeCompare(b))
      : [];
    this.repositories = names.map(name => ({ name, branches: [], defaultBranch: null, branch: null }));

    for (const repository of this.repositories) {
      this.groupSubscriptions.add(this.repositoriesApi.getRepositoryBranches(repository.name).subscribe({
        next: response => {
          repository.branches = response.branches.filter(branch => branch.schedulable);
          repository.defaultBranch = response.defaultBranch;
        },
        // Without the list the repository runs on its default branch, which is the usual case anyway.
        error: error => console.error(`Error fetching the branches of ${repository.name}:`, error)
      }));
    }

    this.updateName();
  }

  onBranchChange(): void {
    this.clearOutcome();
    // A new object, so the plan beside the form notices the change.
    this.planBranches = Object.fromEntries(this.repositories.map(repository => [repository.name, repository.branch]));
  }

  // --- name and artifacts -----------------------------------------------------

  onNameInput(): void {
    // An emptied field goes back to following the group.
    this.nameEdited = this.name.trim() !== '';
  }

  private updateName(): void {
    if (this.nameEdited) {
      return;
    }
    const group = this.selectedGroup;
    if (!group) {
      this.name = '';
      return;
    }

    const two = (value: number) => String(value).padStart(2, '0');
    const at = this.openedAt;
    this.name = `${group.Name} ${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`;
  }

  onArtifactsChange(artifactIds: number[]): void {
    this.artifactIds = artifactIds;
  }

  // --- scheduling -------------------------------------------------------------

  /** Why the group can not be run yet, in the order somebody would fix it; null when it can. */
  get scheduleHint(): string | null {
    if (!this.selectedGroup) {
      return this.groupsLoaded && this.groups.length === 0 ? 'No group is defined yet.' : 'Choose the group to run.';
    }
    if (this.planLoading) {
      return 'Counting what the suites select…';
    }
    if (this.planBlocked > 0) {
      return this.planBlocked === 1
        ? 'One suite of the group can not be run as it is - see the list.'
        : `${this.planBlocked} suites of the group can not be run as they are - see the list.`;
    }
    if (this.artifactsIncomplete) {
      return 'An artifact has no build chosen; choose one or remove the row.';
    }
    if (this.name.trim() === '') {
      return 'Give the run a name.';
    }
    return null;
  }

  get canSchedule(): boolean {
    return !this.submitting && !this.scheduled && this.scheduleHint === null;
  }

  private clearOutcome(): void {
    this.submitError = null;
    this.problems = [];
  }

  schedule(): void {
    const group = this.selectedGroup;
    if (!this.canSchedule || !group) {
      return;
    }

    const request: ScheduleGroupRunRequest = { GroupId: group.Id, GroupRunName: this.name.trim() };

    const branches = Object.fromEntries(this.repositories
      .filter(repository => repository.branch !== null)
      .map(repository => [repository.name, repository.branch as string]));
    if (Object.keys(branches).length > 0) {
      request.Branches = branches;
    }
    if (this.artifactIds.length > 0) {
      request.Artifacts = this.artifactIds;
    }
    if (this.teamsNotificationUrl.trim() !== '') {
      request.TeamsNotificationUrl = this.teamsNotificationUrl.trim();
    }

    this.submitting = true;
    this.clearOutcome();

    this.subscriptions.add(this.groupsApi.scheduleGroupRun(request).subscribe({
      next: groupRun => {
        this.submitting = false;

        // A suite that was left out is the one thing the page of the group run can not say.
        if (groupRun.failedRuns && groupRun.failedRuns.length > 0) {
          this.scheduled = groupRun;
        } else {
          this.router.navigate(['/group-runs', groupRun.Id]);
        }
      },
      error: error => {
        console.error('Error scheduling group run:', error);
        this.submitting = false;
        this.submitError = this.describeError(error, 'The group could not be run.');
        this.problems = Array.isArray(error?.error?.problems) ? error.error.problems : [];
      }
    }));
  }

  cancel(): void {
    this.router.navigate(['/group-runs']);
  }
}
