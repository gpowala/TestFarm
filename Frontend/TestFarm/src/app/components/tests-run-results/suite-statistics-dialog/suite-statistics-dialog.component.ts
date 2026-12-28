import { Component, OnInit, OnDestroy, Input, Output, EventEmitter, ViewChild, ElementRef, AfterViewInit } from '@angular/core';
import { Chart } from 'chart.js';
import { Subscription, skip } from 'rxjs';
import { TrendSeries, createTrendChart, readChartTheme } from '../../../charts';
import { ThemeService } from '../../../services/theme.service';
import { SuiteStatisticsResponse, SuiteStatisticsEntry, SuiteRunArtifact } from '../../../models/suite-statistics';
import { MultiSelectOption } from '../../shared/multi-select/multi-select.component';
import { DEFAULT_TESTS_BRANCH, branchFilterOptions, describeTestsBranch } from '../tests-branch';
import { TestsApiHttpClientService } from '../../../services/tests-api-http-cient-service';

/** 07/12/26 — compact enough for an axis tick. */
const shortDate = (value: string | number | Date) =>
  new Date(value).toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: '2-digit' });

const percent = (value: number) => `${Math.round(value * 10) / 10}%`;

/** One tested build line: the artifact's repository and branch. */
const artifactKey = (artifact: SuiteRunArtifact) => `${artifact.repository}|${artifact.branch}`;

@Component({
  selector: 'app-suite-statistics-dialog',
  templateUrl: './suite-statistics-dialog.component.html',
  styleUrls: ['./suite-statistics-dialog.component.css']
})
export class SuiteStatisticsDialogComponent implements OnInit, AfterViewInit, OnDestroy {
  @Input() repositoryName!: string;
  @Input() suiteName!: string;
  @Output() dialogClosed = new EventEmitter<void>();

  @ViewChild('progressChart', { static: false }) progressChartRef!: ElementRef<HTMLCanvasElement>;
  @ViewChild('durationChart', { static: false }) durationChartRef!: ElementRef<HTMLCanvasElement>;

  statisticsData: SuiteStatisticsResponse | null = null;
  isLoading: boolean = true;
  errorMessage: string = '';

  progressChart: Chart | null = null;
  durationChart: Chart | null = null;

  // Filter options
  chartType: 'line' | 'bar' = 'bar';
  showTestPassingLine: boolean = true;
  showTestFailingLine: boolean = false;
  showDiffPassingLine: boolean = true;
  showDiffFailingLine: boolean = false;
  dateRange: 'all' | 'week' | 'month' | '3months' = 'month';

  // Tests-branch filter: every branch found in the data, all of them shown until the user narrows it.
  branchOptions: MultiSelectOption[] = [];
  selectedBranches: string[] = [];

  // Artifact filter: the builds (repository / branch) the runs tested.
  artifactOptions: MultiSelectOption[] = [];
  selectedArtifacts: string[] = [];

  /** False when the selected date range holds no runs: the plot gives way to a message. */
  hasChartData = false;

  private viewInitialized = false;
  private themeSubscription: Subscription | null = null;

  constructor(
    private testsApiHttpClientService: TestsApiHttpClientService,
    private themeService: ThemeService
  ) {}

  ngOnInit(): void {
    this.fetchStatistics();
  }

  ngAfterViewInit(): void {
    this.viewInitialized = true;
    if (this.statisticsData) {
      setTimeout(() => this.createCharts(), 0);
    }
    // A canvas cannot follow CSS variables: redraw when the theme flips.
    this.themeSubscription = this.themeService.theme$.pipe(skip(1)).subscribe(() => this.createCharts());
  }

  ngOnDestroy(): void {
    this.progressChart?.destroy();
    this.durationChart?.destroy();
    this.themeSubscription?.unsubscribe();
  }

  fetchStatistics(): void {
    this.isLoading = true;
    this.errorMessage = '';

    this.testsApiHttpClientService.getSuiteStatistics(this.repositoryName, this.suiteName).subscribe(
      (data: SuiteStatisticsResponse) => {
        this.statisticsData = data;
        this.buildFilterOptions();
        this.isLoading = false;

        if (this.viewInitialized) {
          setTimeout(() => this.createCharts(), 0);
        }
      },
      (error: any) => {
        console.error('Error fetching suite statistics:', error);
        this.errorMessage = 'Failed to load suite statistics. Please try again.';
        this.isLoading = false;
      }
    );
  }

  /** Both filters start with everything ticked, i.e. showing every run. */
  private buildFilterOptions(): void {
    if (!this.statisticsData) return;

    this.branchOptions = branchFilterOptions(this.statisticsData.statistics.map(entry => entry.testRun.branch));
    this.selectedBranches = this.branchOptions.map(option => option.value);

    const artifacts = new Map<string, string>();
    for (const entry of this.statisticsData.statistics) {
      for (const artifact of entry.artifacts) {
        artifacts.set(artifactKey(artifact), `${artifact.repository} / ${artifact.branch}`);
      }
    }
    this.artifactOptions = Array.from(artifacts, ([value, label]) => ({ value, label }));
    this.selectedArtifacts = this.artifactOptions.map(option => option.value);
  }

  private getFilteredStatistics(): SuiteStatisticsEntry[] {
    if (!this.statisticsData) return [];

    let stats = [...this.statisticsData.statistics];

    // Tests branch: only the ticked branches (nothing ticked = nothing to show).
    if (this.selectedBranches.length < this.branchOptions.length) {
      stats = stats.filter(entry => this.selectedBranches.includes(entry.testRun.branch ?? DEFAULT_TESTS_BRANCH));
    }

    // Artifacts: with everything ticked no run is dropped, so runs without artifacts stay visible.
    if (this.selectedArtifacts.length < this.artifactOptions.length) {
      stats = stats.filter(entry =>
        entry.artifacts.some(artifact => this.selectedArtifacts.includes(artifactKey(artifact)))
      );
    }

    // Apply date range filter
    if (this.dateRange !== 'all') {
      const now = new Date();
      let cutoffDate: Date;

      switch (this.dateRange) {
        case 'week':
          cutoffDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
          break;
        case 'month':
          cutoffDate = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
          break;
        case '3months':
          cutoffDate = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
          break;
        default:
          cutoffDate = new Date(0);
      }

      stats = stats.filter(s => new Date(s.testRun.timestamp) >= cutoffDate);
    }

    // Sort by timestamp ascending
    stats.sort((a, b) =>
      new Date(a.testRun.timestamp).getTime() - new Date(b.testRun.timestamp).getTime()
    );

    return stats;
  }

  private createCharts(): void {
    this.createProgressChart();
    this.createDurationChart();
  }

  /** Facts about one run, shown under the values in both charts' tooltips. */
  private describeRun(stat: SuiteStatisticsEntry): string[] {
    const lines = [
      `Tests branch: ${describeTestsBranch(stat.testRun.branch, stat.testRun.revision)}`,
      `Status: ${stat.testRun.overallStatus}`
    ];
    if (stat.artifacts.length > 0) {
      lines.push(`Build: ${stat.artifacts[0].buildName}`);
    }
    return lines;
  }

  private createProgressChart(): void {
    const canvas = this.progressChartRef?.nativeElement;
    const stats = this.getFilteredStatistics();

    this.progressChart?.destroy();
    this.progressChart = null;
    this.hasChartData = stats.length > 0;

    if (!canvas || !this.hasChartData) {
      return;
    }

    // Tests and diffs are two different measures: each gets its own stack
    // (pass + fail = 100%) and its own pair of colours.
    const theme = readChartTheme();
    const series: TrendSeries[] = [];
    if (this.showTestPassingLine) {
      series.push({
        label: 'Tests pass',
        data: stats.map(s => s.testStatistics.passedPercentage),
        color: theme.status.pass,
        stack: 'tests'
      });
    }
    if (this.showTestFailingLine) {
      series.push({
        label: 'Tests fail',
        data: stats.map(s => s.testStatistics.total > 0
          ? Math.round((s.testStatistics.failed / s.testStatistics.total) * 10000) / 100
          : 0),
        color: theme.status.fail,
        stack: 'tests'
      });
    }
    if (this.showDiffPassingLine) {
      series.push({
        label: 'Diffs pass',
        data: stats.map(s => s.diffStatistics.passingPercentage ?? 0),
        color: theme.series[0],
        stack: 'diffs'
      });
    }
    if (this.showDiffFailingLine) {
      series.push({
        label: 'Diffs fail',
        data: stats.map(s => s.diffStatistics.passingPercentage === null ? 0 : 100 - s.diffStatistics.passingPercentage),
        color: theme.series[1],
        stack: 'diffs'
      });
    }

    this.progressChart = createTrendChart(canvas, {
      type: this.chartType,
      labels: stats.map(s => shortDate(s.testRun.timestamp)),
      series,
      max: 100,
      format: percent,
      title: index => stats[index].testRun.name,
      foot: index => [
        `Tests: ${stats[index].testStatistics.passed}/${stats[index].testStatistics.total} passed`,
        `Diffs: ${stats[index].diffStatistics.passing}/${stats[index].diffStatistics.total} passing`,
        ...this.describeRun(stats[index])
      ]
    });
  }

  private createDurationChart(): void {
    const canvas = this.durationChartRef?.nativeElement;
    const stats = this.getFilteredStatistics();

    this.durationChart?.destroy();
    this.durationChart = null;

    if (!canvas || stats.length === 0) {
      return;
    }

    const theme = readChartTheme();

    this.durationChart = createTrendChart(canvas, {
      type: this.chartType,
      labels: stats.map(s => shortDate(s.testRun.timestamp)),
      series: [{
        label: 'Run duration',
        // Plotted in minutes; null (unfinished run) leaves a gap.
        data: stats.map(s => {
          const ms = s.durationStatistics?.durationMs ?? null;
          return ms != null ? Math.round((ms / 60000) * 100) / 100 : null;
        }),
        color: theme.series[6]
      }],
      format: value => `${Math.round(value * 10) / 10}m`,
      tooltipValue: (_series, index) => this.formatDuration(stats[index].durationStatistics?.durationMs ?? null),
      title: index => stats[index].testRun.name,
      foot: index => this.describeRun(stats[index])
    });
  }

  formatDuration(ms: number | null): string {
    if (ms == null) {
      return 'N/A';
    }
    const totalSeconds = Math.floor(ms / 1000);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;

    if (hours > 0) {
      return `${hours}h ${minutes}m ${seconds}s`;
    }
    if (minutes > 0) {
      return `${minutes}m ${seconds}s`;
    }
    return `${seconds}s`;
  }

  getLatestDuration(): string {
    if (!this.statisticsData || this.statisticsData.statistics.length === 0) {
      return 'N/A';
    }
    const sorted = [...this.statisticsData.statistics].sort((a, b) =>
      new Date(b.testRun.timestamp).getTime() - new Date(a.testRun.timestamp).getTime()
    );
    return this.formatDuration(sorted[0].durationStatistics?.durationMs ?? null);
  }

  onChartTypeChange(): void {
    this.createCharts();
  }

  onFilterChange(): void {
    this.createCharts();
  }

  onDateRangeChange(): void {
    this.createCharts();
  }

  onClose(): void {
    this.dialogClosed.emit();
  }

  getLatestTestProgress(): number {
    if (!this.statisticsData || this.statisticsData.statistics.length === 0) {
      return 0;
    }
    const sorted = [...this.statisticsData.statistics].sort((a, b) =>
      new Date(b.testRun.timestamp).getTime() - new Date(a.testRun.timestamp).getTime()
    );
    return sorted[0].testStatistics.passedPercentage;
  }

  getLatestDiffProgress(): number {
    if (!this.statisticsData || this.statisticsData.statistics.length === 0) {
      return 0;
    }
    const sorted = [...this.statisticsData.statistics].sort((a, b) =>
      new Date(b.testRun.timestamp).getTime() - new Date(a.testRun.timestamp).getTime()
    );
    return sorted[0].diffStatistics.passingPercentage ?? 0;
  }

  getTrendDirection(): 'up' | 'down' | 'stable' {
    if (!this.statisticsData || this.statisticsData.statistics.length < 2) {
      return 'stable';
    }
    const sorted = [...this.statisticsData.statistics].sort((a, b) =>
      new Date(b.testRun.timestamp).getTime() - new Date(a.testRun.timestamp).getTime()
    );
    const latest = sorted[0].testStatistics.passedPercentage;
    const previous = sorted[1].testStatistics.passedPercentage;

    if (latest > previous) return 'up';
    if (latest < previous) return 'down';
    return 'stable';
  }

}
