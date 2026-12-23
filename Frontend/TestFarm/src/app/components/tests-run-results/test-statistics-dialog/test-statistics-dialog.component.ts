import { Component, OnInit, OnDestroy, Input, Output, EventEmitter, ViewChild, ElementRef, AfterViewInit } from '@angular/core';
import { Chart } from 'chart.js';
import { Subscription, skip } from 'rxjs';
import { TrendSeries, createTrendChart, readChartTheme } from '../../../charts';
import { ThemeService } from '../../../services/theme.service';
import { TestStatisticsResponse, TestStatisticsEntry } from '../../../models/test-statistics';
import { TestsApiHttpClientService } from '../../../services/tests-api-http-cient-service';
import { MultiSelectOption } from '../../shared/multi-select/multi-select.component';
import { DEFAULT_TESTS_BRANCH, branchFilterOptions, describeTestsBranch } from '../tests-branch';
import { TEMP_RUN_LABEL, isTempRun } from '../../../models/tests-run-kind';

/** 07/12/26 — compact enough for an axis tick. */
const shortDate = (value: string | number | Date) =>
  new Date(value).toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: '2-digit' });

const percent = (value: number) => `${Math.round(value * 10) / 10}%`;

@Component({
  selector: 'app-test-statistics-dialog',
  templateUrl: './test-statistics-dialog.component.html',
  styleUrls: ['./test-statistics-dialog.component.css']
})
export class TestStatisticsDialogComponent implements OnInit, AfterViewInit, OnDestroy {
  @Input() testId!: number;
  @Input() testName: string = '';
  @Output() dialogClosed = new EventEmitter<void>();

  @ViewChild('progressChart', { static: false }) progressChartRef!: ElementRef<HTMLCanvasElement>;

  statisticsData: TestStatisticsResponse | null = null;
  isLoading: boolean = true;
  errorMessage: string = '';

  progressChart: Chart | null = null;

  // Filter options
  chartType: 'line' | 'bar' = 'bar';
  showPassingLine: boolean = true;
  showFailingLine: boolean = true;
  dateRange: 'all' | 'week' | 'month' | '3months' = 'month';

  // Tests-branch filter: every branch found in the data, all of them shown until the user narrows it.
  branchOptions: MultiSelectOption[] = [];
  selectedBranches: string[] = [];

  /** False when the filters leave no runs: the plot gives way to a message. */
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
      setTimeout(() => this.createChart(), 0);
    }
    // A canvas cannot follow CSS variables: redraw when the theme flips.
    this.themeSubscription = this.themeService.theme$.pipe(skip(1)).subscribe(() => this.createChart());
  }

  ngOnDestroy(): void {
    this.progressChart?.destroy();
    this.themeSubscription?.unsubscribe();
  }

  fetchStatistics(): void {
    this.isLoading = true;
    this.errorMessage = '';

    this.testsApiHttpClientService.getTestStatistics(this.testId).subscribe(
      (data: TestStatisticsResponse) => {
        this.statisticsData = data;
        this.branchOptions = branchFilterOptions(data.statistics.map(entry => entry.testRun.branch));
        this.selectedBranches = this.branchOptions.map(option => option.value);
        this.isLoading = false;

        if (this.viewInitialized) {
          setTimeout(() => this.createChart(), 0);
        }
      },
      (error: any) => {
        console.error('Error fetching test statistics:', error);
        this.errorMessage = 'Failed to load test statistics. Please try again.';
        this.isLoading = false;
      }
    );
  }

  private getFilteredStatistics(): TestStatisticsEntry[] {
    if (!this.statisticsData) return [];

    let stats = [...this.statisticsData.statistics];

    // Tests branch: only the ticked branches (nothing ticked = nothing to show).
    if (this.selectedBranches.length < this.branchOptions.length) {
      stats = stats.filter(entry => this.selectedBranches.includes(entry.testRun.branch ?? DEFAULT_TESTS_BRANCH));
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

      stats = stats.filter(s => new Date(s.executionStartTimestamp) >= cutoffDate);
    }

    // Sort by timestamp ascending
    stats.sort((a, b) =>
      new Date(a.executionStartTimestamp).getTime() - new Date(b.executionStartTimestamp).getTime()
    );

    return stats;
  }

  /** Tooltip line naming what the run was scheduled from: its suite, or that it was a TEMP run. */
  private describeSuite(entry: TestStatisticsEntry): string[] {
    if (isTempRun(entry.testRun.kind)) {
      return [`${TEMP_RUN_LABEL} run (ad-hoc list of tests)`];
    }
    return entry.testRun.suiteName ? [`Suite: ${entry.testRun.suiteName}`] : [];
  }

  private createChart(): void {
    const canvas = this.progressChartRef?.nativeElement;
    const stats = this.getFilteredStatistics();

    this.progressChart?.destroy();
    this.progressChart = null;
    this.hasChartData = stats.length > 0;

    if (!canvas || !this.hasChartData) {
      return;
    }

    // Passing and failing are two parts of the same 100%, so as bars they stack.
    const theme = readChartTheme();
    const series: TrendSeries[] = [];
    if (this.showPassingLine) {
      series.push({
        label: 'Passing',
        data: stats.map(s => s.diffStatistics.passingPercentage),
        color: theme.status.pass,
        stack: 'diffs'
      });
    }
    if (this.showFailingLine) {
      series.push({
        label: 'Failing',
        data: stats.map(s => 100 - s.diffStatistics.passingPercentage),
        color: theme.status.fail,
        stack: 'diffs'
      });
    }

    this.progressChart = createTrendChart(canvas, {
      type: this.chartType,
      labels: stats.map(s => shortDate(s.executionStartTimestamp)),
      series,
      max: 100,
      format: percent,
      title: index => stats[index].testRun.name,
      foot: index => [
        `${stats[index].diffStatistics.passing} of ${stats[index].diffStatistics.total} diffs passing`,
        `Result: ${stats[index].testResultStatus}`,
        ...this.describeSuite(stats[index]),
        `Tests branch: ${describeTestsBranch(stats[index].testRun.branch, stats[index].testRun.revision)}`
      ]
    });
  }

  onChartTypeChange(): void {
    this.createChart();
  }

  onFilterChange(): void {
    this.createChart();
  }

  onDateRangeChange(): void {
    this.createChart();
  }

  onClose(): void {
    this.dialogClosed.emit();
  }

  getLatestProgress(): number {
    if (!this.statisticsData || this.statisticsData.statistics.length === 0) {
      return 0;
    }
    const sorted = [...this.statisticsData.statistics].sort((a, b) =>
      new Date(b.executionStartTimestamp).getTime() - new Date(a.executionStartTimestamp).getTime()
    );
    return sorted[0].diffStatistics.passingPercentage;
  }

  getTrendDirection(): 'up' | 'down' | 'stable' {
    if (!this.statisticsData || this.statisticsData.statistics.length < 2) {
      return 'stable';
    }
    const sorted = [...this.statisticsData.statistics].sort((a, b) =>
      new Date(b.executionStartTimestamp).getTime() - new Date(a.executionStartTimestamp).getTime()
    );
    const latest = sorted[0].diffStatistics.passingPercentage;
    const previous = sorted[1].diffStatistics.passingPercentage;

    if (latest > previous) return 'up';
    if (latest < previous) return 'down';
    return 'stable';
  }
}
