import { NgModule } from '@angular/core';
import { RouterModule, Routes } from '@angular/router';

import { BuildsComponent } from './components/builds/builds.component';
import { TestsComponent } from './components/tests/tests.component';
import { BenchmarksComponent } from './components/benchmarks/benchmarks.component';
import { GroupsComponent } from './components/groups/groups.component';
import { GridsComponent } from './components/grids/grids.component';
import { RunsComponent } from './components/runs/runs.component';
import { TestsRunResultsComponent } from './components/tests-run-results/tests-run-results.component';
import { TestHistoryPageComponent } from './components/test-history-page/test-history-page.component';
import { RepositoriesComponent } from './components/repositories/repositories.component';
import { RepositoryTestsComponent } from './components/repository-tests/repository-tests.component';
import { SuitesComponent } from './components/suites/suites.component';
import { SuiteEditorComponent } from './components/suite-editor/suite-editor.component';
import { ScheduleRunComponent } from './components/schedule-run/schedule-run.component';
import { GroupEditorComponent } from './components/group-editor/group-editor.component';
import { ScheduleGroupRunComponent } from './components/schedule-group-run/schedule-group-run.component';
import { GroupRunComponent } from './components/group-run/group-run.component';
import { GroupRunsComponent } from './components/group-runs/group-runs.component';
import { ScheduleBenchmarksRunComponent } from './components/schedule-benchmarks-run/schedule-benchmarks-run.component';
import { ArtifactsComponent } from './components/artifacts/artifacts.component';
import { BenchmarksRunResultsComponent } from './components/benchmarks-run-results/benchmarks-run-results.component';
import { BenchmarksRunsComponent } from './components/benchmarks-runs/benchmarks-runs.component';
import { LoginComponent } from './components/auth/login/login.component';
import { RegisterComponent } from './components/auth/register/register.component';
import { ConfirmEmailComponent } from './components/auth/confirm-email/confirm-email.component';
import { AuthGuard } from './guards/auth.guard';

const routes: Routes = [
  {path: '', redirectTo: '/artifacts', pathMatch: 'full'},
  {path: 'login', component: LoginComponent},
  {path: 'register', component: RegisterComponent},
  {path: 'confirm-email/:token', component: ConfirmEmailComponent},
  {path: 'artifacts', component: BuildsComponent, canActivate: [AuthGuard]},
  {path: 'repositories', component: RepositoriesComponent, canActivate: [AuthGuard]},
  {path: 'repositories/:repositoryName', component: RepositoryTestsComponent, canActivate: [AuthGuard]},
  {path: 'suites', component: SuitesComponent, canActivate: [AuthGuard]},
  {path: 'suites/new', component: SuiteEditorComponent, canActivate: [AuthGuard]},
  {path: 'suites/:suiteId', component: SuiteEditorComponent, canActivate: [AuthGuard]},
  {path: 'tests', component: TestsComponent, canActivate: [AuthGuard]},
  {path: 'benchmarks', component: BenchmarksComponent, canActivate: [AuthGuard]},
  {path: 'groups', component: GroupsComponent, canActivate: [AuthGuard]},
  {path: 'groups/new', component: GroupEditorComponent, canActivate: [AuthGuard]},
  {path: 'groups/:groupId', component: GroupEditorComponent, canActivate: [AuthGuard]},
  {path: 'group-runs', component: GroupRunsComponent, canActivate: [AuthGuard]},
  {path: 'group-runs/new', component: ScheduleGroupRunComponent, canActivate: [AuthGuard]},
  {path: 'group-runs/:groupRunId', component: GroupRunComponent, canActivate: [AuthGuard]},
  {path: 'grids', component: GridsComponent, canActivate: [AuthGuard]},
  {path: 'runs', component: RunsComponent, canActivate: [AuthGuard]},
  {path: 'runs/new', component: ScheduleRunComponent, canActivate: [AuthGuard]},
  {path: 'tests-run-results/:testsRunId', component: TestsRunResultsComponent, canActivate: [AuthGuard]},
  {path: 'test-history/:testId', component: TestHistoryPageComponent, canActivate: [AuthGuard]},
  {path: 'benchmarks-runs', component: BenchmarksRunsComponent, canActivate: [AuthGuard]},
  {path: 'benchmarks-runs/new', component: ScheduleBenchmarksRunComponent, canActivate: [AuthGuard]},
  {path: 'benchmarks-run-results/:benchmarksRunId', component: BenchmarksRunResultsComponent, canActivate: [AuthGuard]},
  {path: 'artifacts/:artifactDefinitionId', component: ArtifactsComponent, canActivate: [AuthGuard]}
];

@NgModule({
  imports: [RouterModule.forRoot(routes, { useHash: true })],
  exports: [RouterModule]
})
export class AppRoutingModule { }
