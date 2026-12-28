import { NgModule } from '@angular/core';
import { BrowserModule } from '@angular/platform-browser';
import { HttpClientModule } from '@angular/common/http';
import { MatExpansionModule } from '@angular/material/expansion';
import { MatIconModule } from '@angular/material/icon';
import { MatButtonModule } from '@angular/material/button';
import { MatDividerModule } from '@angular/material/divider';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatTableModule } from '@angular/material/table';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import { AppRoutingModule } from './app-routing.module';
import { AppComponent } from './app.component';
import { BrowserAnimationsModule } from '@angular/platform-browser/animations';
import { BuildsComponent } from './components/builds/builds.component';
import { TestsComponent } from './components/tests/tests.component';
import { BenchmarksComponent } from './components/benchmarks/benchmarks.component';
import { GridsComponent } from './components/grids/grids.component';
import { GroupsComponent } from './components/groups/groups.component';
import { RunsComponent } from './components/runs/runs.component';
import { GridsApiHttpClientService } from './services/grids-api-http-cient-service';
import { TestsRunResultsComponent } from './components/tests-run-results/tests-run-results.component';
import { BenchmarksRunResultsComponent } from './components/benchmarks-run-results/benchmarks-run-results.component';
import { TestHistoryComponent } from './components/test-history/test-history.component';
import { ConsoleOutputToHtmlPipe } from './pipes/console-output-to-html-pipe';
import { RepositoriesComponent } from './components/repositories/repositories.component';
import { RepositoryTestsComponent } from './components/repository-tests/repository-tests.component';
import { SuitesComponent } from './components/suites/suites.component';
import { SuiteEditorComponent } from './components/suite-editor/suite-editor.component';
import { ScheduleRunComponent } from './components/schedule-run/schedule-run.component';
import { ArtifactsPickerComponent } from './components/shared/artifacts-picker/artifacts-picker.component';
import { GroupPlanComponent } from './components/shared/group-plan/group-plan.component';
import { GroupEditorComponent } from './components/group-editor/group-editor.component';
import { ScheduleGroupRunComponent } from './components/schedule-group-run/schedule-group-run.component';
import { GroupRunComponent } from './components/group-run/group-run.component';
import { GroupRunsComponent } from './components/group-runs/group-runs.component';
import { RunKindComponent } from './components/shared/run-kind/run-kind.component';
import { GroupRunChipComponent } from './components/shared/group-run-chip/group-run-chip.component';
import { RunPriorityToggleComponent } from './components/shared/run-priority-toggle/run-priority-toggle.component';
import { RunHiddenToggleComponent } from './components/shared/run-hidden-toggle/run-hidden-toggle.component';
import { ArtifactLinksComponent } from './components/shared/artifact-links/artifact-links.component';
import { PopoverHostComponent } from './components/shared/popover-host/popover-host.component';
import { NoteMarkComponent } from './components/shared/note-mark/note-mark.component';
import { NoteDialogComponent } from './components/shared/note-dialog/note-dialog.component';
import { WorkItemChipsComponent } from './components/shared/work-item-chips/work-item-chips.component';
import { WorkItemsDialogComponent } from './components/shared/work-items-dialog/work-items-dialog.component';
import { IntegrationsDialogComponent } from './components/integrations-dialog/integrations-dialog.component';
import { TestHistoryPageComponent } from './components/test-history-page/test-history-page.component';
import { ScheduleBenchmarksRunComponent } from './components/schedule-benchmarks-run/schedule-benchmarks-run.component';
import { MatDialogModule } from '@angular/material/dialog';
import { MatInputModule } from '@angular/material/input';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatChipsModule } from '@angular/material/chips';
import { MatCardModule } from '@angular/material/card';
import { AddArtifactDefinitionDialogComponent } from './components/builds/add-artifact-definition-dialog/add-artifact-definition-dialog.component';
import { ArtifactsComponent } from './components/artifacts/artifacts.component';
import { AddArtifactDialogComponent } from './components/builds/add-artifact-dialog/add-artifact-dialog.component';
import { BenchmarksRunsComponent } from './components/benchmarks-runs/benchmarks-runs.component';
import { EditArtifactDefinitionDialogComponent } from './components/builds/edit-artifact-definition-dialog/edit-artifact-definition-dialog.component';
import { TestStatisticsDialogComponent } from './components/tests-run-results/test-statistics-dialog/test-statistics-dialog.component';
import { SuiteStatisticsDialogComponent } from './components/tests-run-results/suite-statistics-dialog/suite-statistics-dialog.component';
import { AddRepositoryDialogComponent } from './components/repositories/add-repository-dialog/add-repository-dialog.component';
import { EditRepositoryDialogComponent } from './components/repositories/edit-repository-dialog/edit-repository-dialog.component';
import { LoginComponent } from './components/auth/login/login.component';
import { RegisterComponent } from './components/auth/register/register.component';
import { ConfirmEmailComponent } from './components/auth/confirm-email/confirm-email.component';
import { UserProfileComponent } from './components/user-profile/user-profile.component';
import { IconComponent } from './components/shared/icon/icon.component';
import { BrandComponent } from './components/shared/brand/brand.component';
import { MultiSelectComponent } from './components/shared/multi-select/multi-select.component';
import { SuiteLabelComponent } from './components/shared/suite-label/suite-label.component';
import { TagsDialogComponent } from './components/shared/tags-dialog/tags-dialog.component';
import { StatusDonutComponent } from './charts/status-donut.component';

@NgModule({  declarations: [
    AppComponent,
    BuildsComponent,
    ArtifactsComponent,
    TestsComponent,
    BenchmarksComponent,
    GridsComponent,
    GroupsComponent,
    RunsComponent,
    TestsRunResultsComponent,
    BenchmarksRunsComponent,
    BenchmarksRunResultsComponent,
    TestHistoryComponent,
    ConsoleOutputToHtmlPipe,
    RepositoriesComponent,
    RepositoryTestsComponent,
    SuitesComponent,
    SuiteEditorComponent,
    ScheduleRunComponent,
    ArtifactsPickerComponent,
    GroupPlanComponent,
    GroupEditorComponent,
    ScheduleGroupRunComponent,
    GroupRunComponent,
    GroupRunsComponent,
    RunKindComponent,
    GroupRunChipComponent,
    RunPriorityToggleComponent,
    RunHiddenToggleComponent,
    ArtifactLinksComponent,
    PopoverHostComponent,
    NoteMarkComponent,
    NoteDialogComponent,
    WorkItemChipsComponent,
    WorkItemsDialogComponent,
    IntegrationsDialogComponent,
    TestHistoryPageComponent,
    ScheduleBenchmarksRunComponent,
    AddArtifactDialogComponent,
    EditArtifactDefinitionDialogComponent,
    AddArtifactDefinitionDialogComponent,
    TestStatisticsDialogComponent,
    SuiteStatisticsDialogComponent,
    AddRepositoryDialogComponent,
    EditRepositoryDialogComponent,
    LoginComponent,
    RegisterComponent,
    ConfirmEmailComponent,
    UserProfileComponent,
    IconComponent,
    BrandComponent,
    MultiSelectComponent,
    SuiteLabelComponent,
    TagsDialogComponent,
    StatusDonutComponent
  ],
  imports: [
    BrowserModule,
    AppRoutingModule,
    BrowserAnimationsModule,
    MatExpansionModule,
    HttpClientModule,
    MatIconModule,
    MatButtonModule,
    MatDividerModule,
    MatTooltipModule,
    MatTableModule,
    MatCheckboxModule,
    FormsModule,
    ReactiveFormsModule,
    MatDialogModule,
    MatInputModule,
    MatFormFieldModule,
    MatChipsModule,
    MatCardModule
  ],
  providers: [
    GridsApiHttpClientService,
  ],
  bootstrap: [AppComponent]
})
export class AppModule { }
