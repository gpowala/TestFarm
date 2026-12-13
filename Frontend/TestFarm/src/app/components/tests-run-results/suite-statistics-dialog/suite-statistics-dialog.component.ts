import { Component, OnInit, OnDestroy, Input, Output, EventEmitter, ViewChild, ElementRef, AfterViewInit, HostListener } from '@angular/core';
import { Chart } from 'chart.js';
import { Subscription, skip } from 'rxjs';
import { TrendSeries, createTrendChart, readChartTheme } from '../../../charts';
import { ThemeService } from '../../../services/theme.service';
import { SuiteStatisticsResponse, SuiteStatisticsEntry, SuiteRunArtifact } from '../../../models/suite-statistics';
import { TestsApiHttpClientService } from '../../../services/tests-api-http-cient-service';

/** 07/12/26 — compact enough for an axis tick. */
const shortDate = (value: string | number | Date) =>
  new Date(value).toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: '2-digit' });

const percent = (value: number) => `${Math.round(value * 10) / 10}%`;

interface ArtifactFilterOption {
  repository: string;
  branch: string;
  label: string;
  selected: boolean;
}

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

  // Artifact filtering
  artifactFilterOptions: ArtifactFilterOption[] = [];
  showArtifactFilter: boolean = false;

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
        this.buildArtifactFilterOptions();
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

  private buildArtifactFilterOptions(): void {
    if (!this.statisticsData) return;

    const uniqueArtifacts = new Map<string, ArtifactFilterOption>();

    for (const entry of this.statisticsData.statistics) {
      for (const artifact of entry.artifacts) {
        const key = `${artifact.repository}|${artifact.branch}`;
        if (!uniqueArtifacts.has(key)) {
          uniqueArtifacts.set(key, {
            repository: artifact.repository,
            branch: artifact.branch,
            label: `${artifact.repository} / ${artifact.branch}`,
            selected: true
          });
        }
      }
    }

    this.artifactFilterOptions = Array.from(uniqueArtifacts.values());
  }

  toggleArtifactFilter(): void {
    this.showArtifactFilter = !this.showArtifactFilter;
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    const target = event.target as HTMLElement;
    if (this.showArtifactFilter && !target.closest('.artifact-filter-dropdown')) {
      this.showArtifactFilter = false;
    }
  }

  onArtifactFilterChange(): void {
    this.createCharts();
  }

  selectAllArtifacts(): void {
    this.artifactFilterOptions.forEach(opt => opt.selected = true);
    this.createCharts();
  }

  deselectAllArtifacts(): void {
    this.artifactFilterOptions.forEach(opt => opt.selected = false);
    this.createCharts();
  }

  private getFilteredStatistics(): SuiteStatisticsEntry[] {
    if (!this.statisticsData) return [];

    let stats = [...this.statisticsData.statistics];

    // Apply artifact filter
    const selectedArtifacts = this.artifactFilterOptions.filter(opt => opt.selected);
    if (selectedArtifacts.length > 0 && selectedArtifacts.length < this.artifactFilterOptions.length) {
      stats = stats.filter(entry => {
        return entry.artifacts.some(artifact =>
          selectedArtifacts.some(filter =>
            filter.repository === artifact.repository && filter.branch === artifact.branch
          )
        );
      });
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
    const lines = [`Status: ${stat.testRun.overallStatus}`];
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

  getSelectedArtifactCount(): number {
    return this.artifactFilterOptions.filter(o => o.selected).length;
  }
}
