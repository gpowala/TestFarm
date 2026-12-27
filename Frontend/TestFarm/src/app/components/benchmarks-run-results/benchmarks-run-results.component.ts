import * as pako from 'pako';

import { Component, OnInit, AfterViewInit, ElementRef, ViewChild, OnDestroy, ChangeDetectorRef, HostListener } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { TestsRunResultDescription } from '../../models/tests-run-result-description';
import { BenchmarksApiHttpClientService } from '../../services/benchmarks-api-http-cient-service';
import { catchError, retry, tap, throwError, of, Subscription, skip } from 'rxjs';
import { TestsRunResultDiffDescription } from 'src/app/models/tests-run-result-diff-description';
import { BenchmarkResultDescription } from 'src/app/models/benchmark-result-description';
import { BenchmarksRunDetailsDescription } from 'src/app/models/benchmarks-run-details-description';
import { Chart } from 'chart.js';
import { BenchmarkResultDetailsDescription } from 'src/app/models/benchmark-result-details-description';
import { BenchmarkResultMeasurements, ProcessDetailedMetrics, ProcessedIterationMetrics, ProcessedCombinedMetrics, calculateCombinedStepsMetrics, calculateCombinedStepsMetricsPerIteration } from 'src/app/models/benchmark-result-measurements';
import { CrosshairGroup, StatusSegment, TimeSeries, createCrosshairGroup, createTimeSeriesChart, readChartTheme, seriesColor, setTimeSeriesVisibility } from 'src/app/charts';
import { ThemeService } from 'src/app/services/theme.service';
import { RunPriority, isRunActive } from 'src/app/models/run-priority';

/**
 * One small-multiple chart per process metric. Adding a chart is adding a line
 * here — markup and drawing are generated from this list.
 */
interface BenchmarkChartDefinition {
  /** Used in the canvas id: canvas-<key>-<resultId>. */
  key: string;
  title: string;
  unit: string;
  value: (process: ProcessDetailedMetrics) => number;
  format: (value: number) => string;
}

const MEGABYTE = 1024 * 1024;
const megabytes = (value: number) => `${value.toFixed(value >= 100 ? 0 : 2)} MB`;

const BENCHMARK_CHARTS: BenchmarkChartDefinition[] = [
  { key: 'cpu-user', title: 'cpu-user', unit: 's', value: p => p.cpu_times_user, format: v => `${v.toFixed(3)} s` },
  { key: 'cpu-system', title: 'cpu-system', unit: 's', value: p => p.cpu_times_system, format: v => `${v.toFixed(3)} s` },
  { key: 'cpu-percent', title: 'cpu', unit: '%', value: p => p.cpu_percent, format: v => `${v.toFixed(1)}%` },
  { key: 'ram', title: 'ram', unit: 'MB', value: p => p.memory_rss / MEGABYTE, format: megabytes },
  { key: 'io-read', title: 'io-read', unit: 'MB', value: p => p.io_read_bytes / MEGABYTE, format: megabytes },
  { key: 'io-write', title: 'io-write', unit: 'MB', value: p => p.io_write_bytes / MEGABYTE, format: megabytes },
  { key: 'network-recv', title: 'network-recv', unit: 'MB', value: p => p.network_bytes_recv / MEGABYTE, format: megabytes },
  { key: 'network-sent', title: 'network-sent', unit: 'MB', value: p => p.network_bytes_sent / MEGABYTE, format: megabytes }
];

class BenchmarksResultDescriptionRow {
  active: boolean = false;
  checked: boolean = false;

  showSteps: boolean = false;
  showCharts: boolean = false;

  baseMeasurements: BenchmarkResultMeasurements | null = null;
  processedStepsCombinedMetrics: ProcessedCombinedMetrics[] = [];
  processedOverallCombinedMetrics: ProcessedCombinedMetrics | null = null;

  processedStepsIterationMetrics: ProcessedIterationMetrics[][] = [];
  processedOverallIterationMetrics: ProcessedIterationMetrics[] = [];

  iterationOptions: number[] = [0];
  selectedIteration: number = 0;
  iterationDropdownOpen: boolean = false;

  charts: Chart[] = [];
  /** Legend shared by all of this row's charts: one entry per iteration. */
  chartSeries: { label: string; visible: boolean }[] = [];
  /** Hovering one chart marks the same moment in the others. */
  crosshair: CrosshairGroup = createCrosshairGroup();

  constructor(public result: BenchmarkResultDescription) {}

  destroyAllCharts() {
    this.charts.forEach(chart => chart.destroy());
    this.charts = [];
  }
}

@Component({
  selector: 'app-benchmarks-run-results',
  templateUrl: './benchmarks-run-results.component.html',
  styleUrls: ['./benchmarks-run-results.component.css']
})
export class BenchmarksRunResultsComponent implements OnInit, AfterViewInit, OnDestroy {
  benchmarksRunId: string | null = null;

  benchmarksRunDetails: BenchmarksRunDetailsDescription | null = null;

  benchmarksResults: BenchmarkResultDescription[] = [];

  benchmarksResultsRows: BenchmarksResultDescriptionRow[] = [];
  filteredBenchmarksResultsRows: BenchmarksResultDescriptionRow[] = [];

  sortDirection: { [key: string]: 'asc' | 'desc' } = {};

  searchTerm: string = '';

  /** Benchmarks by state, for the ring in the Results island (first one is the headline). */
  statusSegments: StatusSegment[] = [];
  readonly benchmarkCharts = BENCHMARK_CHARTS;

  /** Why the last change of priority did not happen. */
  priorityError: string = '';

  showConfirmationDialog: boolean = false;
  confirmationMessage: string = '';
  /** Why the run could not be cancelled. */
  cancelError: string = '';
  private themeSubscription: Subscription | null = null;

  public iterationsViewPresets: { [key: string]: string } = {
    'combined': 'Show combined iterations results',
    'individual': 'Show individual iterations results'
  };
  public selectedIterationsView: string = 'combined';

  public profileViewPresets: { [key: string]: string } = {
    'general': 'General profile',
    'cpu': 'CPU profile',
    'memory-io-network': 'Memory, I/O, Network profile',
    'process': 'Process profile'
  };
  public selectedProfileView: string = 'general';

  public openHeaderFilter: 'iterations' | 'profile' | null = null;


  public metricsColumnsVisibility: { [key: string]: boolean } = {
    cpu_efficiency: false,
    cpu_avg_percent: false,
    cpu_max_percent: false,
    cpu_min_percent: false,
    cpu_total_time: false,
    cpu_total_system_time: false,
    cpu_total_user_time: false,

    io_total_read_bytes: false,
    io_total_read_mb: false,
    io_total_write_bytes: false,
    io_total_write_mb: false,

    mem_avg_percent: false,
    mem_avg_rss_bytes: false,
    mem_avg_rss_mb: false,
    mem_max_percent: false,
    mem_max_rss_bytes: false,
    mem_max_rss_mb: false,

    net_avg_connections: false,
    net_max_connections: false,
    net_total_bytes_recv: false,
    net_total_bytes_sent: false,
    net_total_recv_mb: false,
    net_total_sent_mb: false,

    proc_avg_connections: false,
    proc_avg_fd_handles: false,
    proc_avg_threads: false,
    proc_fd_handle_type: false,
    proc_max_connections: false,
    proc_max_fd_handles: false,
    proc_max_threads: false,
    proc_total_context_switches: false
  };

  constructor(
    private route: ActivatedRoute,
    private benchmarksApiHttpClientService: BenchmarksApiHttpClientService,
    private cdr: ChangeDetectorRef,
    private themeService: ThemeService
  ) {}

  ngOnInit() {
    this.benchmarksRunId = this.route.snapshot.paramMap.get('benchmarksRunId');
    console.log('Fetched benchmarksRunId:', this.benchmarksRunId);

    this.fetchBenchmarksRunDetails();
    this.fetchBenchmarksRunResults();

    this.changeProfileView();
  }

  ngAfterViewInit() {
    // A canvas cannot follow CSS variables: redraw the open line charts when the theme flips.
    this.themeSubscription = this.themeService.theme$.pipe(skip(1)).subscribe(() => {
      this.benchmarksResultsRows.filter(row => row.showCharts).forEach(row => this.createBenchmarkCharts(row));
    });
  }

  ngOnDestroy() {
    this.themeSubscription?.unsubscribe();
    this.benchmarksResultsRows.forEach(row => row.destroyAllCharts());
  }

  private fetchBenchmarksRunResults() {
    if (this.benchmarksRunId) {
      this.benchmarksApiHttpClientService
        .getAllBenchmarksRunResults(this.benchmarksRunId!)
        .subscribe({
          next: (data: BenchmarkResultDescription[]) => {
            this.benchmarksResults = data;
            this.benchmarksResultsRows = data.map(r => new BenchmarksResultDescriptionRow(r));
            this.filteredBenchmarksResultsRows = [...this.benchmarksResultsRows];

            // after fetching the list, get details for each benchmark
            this.benchmarksResultsRows.forEach(row => {
              this.benchmarksApiHttpClientService
                .getBenchmarkResultDetails(row.result.Id.toString())
                .subscribe({
                  next: (details) => {
                    row.baseMeasurements = this.unpackMeasurements(details.Results);
                    this.updateIterationOptions(row);
                    console.log(`Fetched details for benchmark ${row.result.Id}`);

                    if (row.baseMeasurements) {
                      const processedMetrics = calculateCombinedStepsMetrics(row.baseMeasurements);

                      row.processedStepsCombinedMetrics = processedMetrics.slice(0, processedMetrics.length - 1);
                      row.processedOverallCombinedMetrics = processedMetrics[processedMetrics.length - 1];

                      console.log(`Processed steps combined metrics for benchmark ${row.result.Id}:`, row.processedStepsCombinedMetrics);
                      console.log(`Processed overall combined metrics for benchmark ${row.result.Id}:`, row.processedOverallCombinedMetrics);

                      const processedIterationsMetrics = calculateCombinedStepsMetricsPerIteration(row.baseMeasurements);
                      processedIterationsMetrics.forEach(metric => {
                        if (!row.processedStepsIterationMetrics[metric.iteration_index]) {
                          row.processedStepsIterationMetrics[metric.iteration_index] = [];
                        }

                        if (metric.combined_iteration_metrics.step_index === -1) {
                          row.processedOverallIterationMetrics[metric.iteration_index] = metric;
                        } else {
                          row.processedStepsIterationMetrics[metric.iteration_index].push(metric);
                        }
                      });

                      console.log(`Processed steps iteration metrics for benchmark ${row.result.Id}:`, row.processedStepsIterationMetrics);
                      console.log(`Processed overall iteration metrics for benchmark ${row.result.Id}:`, row.processedOverallIterationMetrics);
                    }
                  },
                  error: (err) => {
                    console.error(`Error fetching details for benchmark ${row.result.Id}:`, err);
                  }
                });
            });
          },
          error: (error: any) => {
            console.error('Error fetching benchmarks run results data:', error);
          }
        });
    }
  }

  private fetchBenchmarksRunDetails() {
    if (this.benchmarksRunId) {
      this.benchmarksApiHttpClientService.getBenchmarksRunDetails(this.benchmarksRunId).subscribe(
        (data: BenchmarksRunDetailsDescription) => {
          this.benchmarksRunDetails = data;
          console.log('Fetched benchmarks run details:', this.benchmarksRunDetails);
          const canceledBenchmarks = data.CanceledBenchmarks ?? 0;
          this.statusSegments = canceledBenchmarks > 0
            // A cancelled run has nothing waiting or executing any more: what did not complete was
            // cancelled, and the ring says so instead of showing an empty rest.
            ? [
                { label: 'Completed', status: 'pass', value: data.CompletedBenchmarks },
                { label: 'Canceled', status: 'queue', value: canceledBenchmarks }
              ]
            : [
                { label: 'Completed', status: 'pass', value: data.CompletedBenchmarks },
                { label: 'Running', status: 'run', value: data.RunningBenchmarks },
                { label: 'Queued', status: 'queue', value: data.QueuedBenchmarks }
              ];
        },
        (error: any) => {
          console.error('Error fetching tests run details data:', error);
        }
      );
    }
  }

  toggleBenchmarkCharts(row: BenchmarksResultDescriptionRow) {
    // Toggle the visibility of the benchmark charts for the specified row
    row.showCharts = !row.showCharts;

    // Use setTimeout to allow the DOM to update and render the canvas element
    setTimeout(() => {
      if (row.showCharts) {
        this.createBenchmarkCharts(row);
      } else {
        row.destroyAllCharts();
      }
    }, 0);
  }

  /**
   * Draws every chart in BENCHMARK_CHARTS for one result: a line per iteration
   * over elapsed time, with the iteration's events marked on the line.
   */
  private createBenchmarkCharts(row: BenchmarksResultDescriptionRow) {
    const iterations = row.baseMeasurements?.iterations ?? [];
    row.destroyAllCharts();

    if (iterations.length === 0) {
      console.error('No measurements data available for benchmark charts - ' + row.result.Id);
      return;
    }

    // Keep the user's show / hide choices when the charts are redrawn (theme switch).
    const wasVisible = row.chartSeries.map(series => series.visible);
    row.chartSeries = iterations.map((iteration, index) => ({
      label: `Iteration ${iteration.id}`,
      visible: wasVisible[index] ?? true
    }));

    const theme = readChartTheme();

    // Where each iteration's events fall on its own elapsed-time axis
    const eventTimes = iterations.map(iteration => {
      const start = new Date(iteration.metrics_summary.summary.start_time).getTime() / 1000;
      return (iteration.events ?? [])
        .map(event => ({ event, elapsed: new Date(event.timestamp).getTime() / 1000 - start }))
        .filter(entry => entry.elapsed >= 0);
    });

    for (const definition of BENCHMARK_CHARTS) {
      const canvas = document.getElementById(`canvas-${definition.key}-${row.result.Id}`) as HTMLCanvasElement | null;
      if (!canvas) {
        console.error(`No canvas element found for chart ${definition.key} - ${row.result.Id}`);
        continue;
      }

      const series: TimeSeries[] = iterations.map((iteration, index) => {
        const samples = iteration.metrics_detailed ?? [];
        return {
          label: row.chartSeries[index].label,
          color: seriesColor(theme, index),
          hidden: !row.chartSeries[index].visible,
          points: samples.map(sample => ({ x: sample.elapsed_time, y: definition.value(sample.process) })),
          // An event sits on the line at the sample closest to it in time
          markers: samples.length === 0 ? [] : eventTimes[index].map(({ event, elapsed }) => {
            const closest = samples.reduce((best, sample) =>
              Math.abs(sample.elapsed_time - elapsed) < Math.abs(best.elapsed_time - elapsed) ? sample : best);
            return { x: elapsed, y: definition.value(closest.process), title: event.name, detail: event.subject };
          })
        };
      });

      row.charts.push(createTimeSeriesChart(canvas, { series, format: definition.format, group: row.crosshair }));
    }
  }

  toggleHeaderFilter(name: 'iterations' | 'profile'): void {
    this.openHeaderFilter = this.openHeaderFilter === name ? null : name;
    this.closeAllIterationDropdowns();
  }

  selectIterationsView(key: string): void {
    this.selectedIterationsView = key;
    this.openHeaderFilter = null;
  }

  selectProfileView(key: string): void {
    this.selectedProfileView = key;
    this.openHeaderFilter = null;
    this.changeProfileView();
  }

  toggleIterationDropdown(row: BenchmarksResultDescriptionRow): void {
    const wasOpen = row.iterationDropdownOpen;
    this.closeAllIterationDropdowns();
    this.openHeaderFilter = null;
    row.iterationDropdownOpen = !wasOpen;
  }

  selectIteration(row: BenchmarksResultDescriptionRow, opt: number): void {
    row.selectedIteration = opt;
    row.iterationDropdownOpen = false;
  }

  private closeAllIterationDropdowns(): void {
    this.benchmarksResultsRows.forEach(r => r.iterationDropdownOpen = false);
  }

  /** Legend click: show / hide one iteration in all of the row's charts. */
  toggleChartSeries(row: BenchmarksResultDescriptionRow, index: number) {
    const series = row.chartSeries[index];
    if (!series) {
      return;
    }
    series.visible = !series.visible;
    row.charts.forEach(chart => setTimeSeriesVisibility(chart, index, series.visible));
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent) {
    const target = event.target as HTMLElement;
    if (!target.closest('.tf-dropdown')) {
      this.openHeaderFilter = null;
      this.closeAllIterationDropdowns();
    }
  }

  renderAllRows(): void {
    // Use setTimeout to ensure DOM has been updated
    setTimeout(() => {
      // Get all table rows and update their styles based on current state
  const tableRows = document.querySelectorAll('#benchmarksRunResultsTable tbody tr#result');
      tableRows.forEach((rowElement, index) => {
        if (index < this.filteredBenchmarksResultsRows.length) {
          const row = this.filteredBenchmarksResultsRows[index];
          this.updateRowClass(rowElement as HTMLElement, row, false);
        }
      });
    }, 0);
  }

  updateRowClass(element: HTMLElement, row: BenchmarksResultDescriptionRow, isHovering: boolean): void {
    if (row.checked && row.active) {
      element.className = isHovering ? 'row-checked-and-active-hovering' : 'row-checked-and-active';
    } else if (row.checked && !row.active) {
      element.className = isHovering ? 'row-checked-hovering' : 'row-checked';
    } else if (!row.checked && row.active) {
      element.className = isHovering ? 'row-active-hovering' : 'row-active';
    } else {
      element.className = isHovering ? 'row-inactive-hovering' : 'row-inactive';
    }
  }

  sortTable(column: string): void {
    const isCurrentSort = this.sortDirection[column];
    const direction: 'asc' | 'desc' = isCurrentSort === 'asc' ? 'desc' : 'asc';
    this.sortDirection = { [column]: direction };

    this.filteredBenchmarksResultsRows.sort((a, b) => {
      let aValue: any;
      let bValue: any;

      // Get the values to compare based on column
      switch (column) {
        case 'name':
          aValue = a.result.BenchmarkName;
          bValue = b.result.BenchmarkName;
          break;
        case 'path':
          aValue = a.result.BenchmarkPath;
          bValue = b.result.BenchmarkPath;
          break;
        case 'status':
          aValue = a.result.Status;
          bValue = b.result.Status;
          break;
        default:
          aValue = '';
          bValue = '';
      }

      if (typeof aValue === 'string') {
        aValue = aValue.toLowerCase();
        bValue = bValue.toLowerCase();
      }

      if (aValue < bValue) return direction === 'asc' ? -1 : 1;
      if (aValue > bValue) return direction === 'asc' ? 1 : -1;
      return 0;
    });

    this.updateSortIndicators(column, direction);

    this.renderAllRows();
  }

  updateSortIndicators(activeColumn: string, direction: 'asc' | 'desc'): void {
  document.querySelectorAll('#benchmarksRunResultsTable .column-sortable svg').forEach(svg => {
      (svg as HTMLElement).style.opacity = '0.5';
      svg.innerHTML = '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M7 16V4m0 0L3 8m4-4l4 4m6 0v12m0 0l4-4m-4 4l-4-4"></path>';
    });

  const activeSortSvg = document.querySelector(`#benchmarksRunResultsTable [data-sort="${activeColumn}"] svg`);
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
      document.querySelectorAll('.column-sortable svg').forEach(svg => {
        (svg as HTMLElement).style.opacity = '0.5';
        svg.innerHTML = '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M7 16V4m0 0L3 8m4-4l4 4m6 0v12m0 0l4-4m-4 4l-4-4"></path>';
      });
    }, 0);
  }

  formatExecutionTime(duration: number | null): string {
    if (duration === null) {
      return 'N/A';
    }
    const seconds = Math.floor(duration % 60);
    const minutes = Math.floor((duration / 60) % 60);

    return `${minutes}m ${seconds}s`;
  }

  unpackMeasurements(compressedMeasurements: string): BenchmarkResultMeasurements | null {
    if (!compressedMeasurements || compressedMeasurements.length === 0) {
      return null;
    }
    try {
      // Base64 decode into binary string
      const binaryString = atob(compressedMeasurements);

      // Convert binary string to Uint8Array
      const len = binaryString.length;
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) {
        bytes[i] = binaryString.charCodeAt(i);
      }

      const decompressedMeasurements = pako.ungzip(bytes, { to: 'string' }) as string;
      return JSON.parse(decompressedMeasurements);
    } catch (error) {
      console.error('Error processing benchmark measurements:', error);
      return null;
    }
  }

  private buildIterationOptions(row: BenchmarksResultDescriptionRow): number[] {
    const len = row.baseMeasurements?.iterations?.length ?? 0;
    const numeric = Array.from({ length: (len - 1) + 1 }, (_, i) => i); // 0..len
    return numeric;
  }

  private updateIterationOptions(row: BenchmarksResultDescriptionRow): void {
    row.iterationOptions = this.buildIterationOptions(row);
    if (!row.iterationOptions.includes(row.selectedIteration)) {
      row.selectedIteration = 0;
    }
  }

  toggleBenchmarkSteps(row: BenchmarksResultDescriptionRow) {
    row.showSteps = !row.showSteps;
  }

  changeProfileView(): void {
    // reset all columns to hidden
    Object.keys(this.metricsColumnsVisibility).forEach(col => {
      this.metricsColumnsVisibility[col] = false;
    });

    let toShow: string[] = [];
    switch (this.selectedProfileView) {
      case 'cpu':
        toShow = [
          'cpu_efficiency',
          'cpu_avg_percent',
          'cpu_max_percent',
          'cpu_min_percent',
          'cpu_total_time',
          'cpu_total_system_time',
          'cpu_total_user_time'
        ];
        break;

      case 'memory-io-network':
        toShow = [
          'mem_avg_percent',
          'mem_avg_rss_mb',
          'mem_max_percent',
          'mem_max_rss_mb',
          'io_total_read_mb',
          'io_total_write_mb',
          'net_avg_connections',
          'net_max_connections',
          'net_total_recv_mb',
          'net_total_sent_mb'
        ];
        break;

      case 'process':
        toShow = [
          'proc_avg_connections',
          'proc_avg_fd_handles',
          'proc_avg_threads',
          'proc_fd_handle_type',
          'proc_max_connections',
          'proc_max_fd_handles',
          'proc_max_threads',
          'proc_total_context_switches'
        ];
        break;

      case 'general':
      default:
        toShow = [
          'cpu_total_time',
          'mem_avg_rss_mb',
          'mem_max_rss_mb',
          'io_total_read_mb',
          'io_total_write_mb',
          'net_avg_connections',
          'net_max_connections',
          'net_total_recv_mb',
          'net_total_sent_mb'
        ]
        break;
    }

    toShow.forEach(col => {
      if (col in this.metricsColumnsVisibility) {
        this.metricsColumnsVisibility[col] = true;
      }
    });
    this.rerenderTableStructure();
    // Re-render rows so any style logic depending on column schema is refreshed after structure changes
    setTimeout(() => this.renderAllRows(), 0);
  }

  private rerenderTableStructure(): void {
    // Trigger change detection so *ngIf-bound <th>/<td>/<tr> elements appear/disappear
    this.cdr.detectChanges();
  }

  /** The "!" beside the run's name changed the priority. */
  onPriorityChanged(priority: RunPriority): void {
    this.priorityError = '';
    if (this.benchmarksRunDetails) {
      this.benchmarksRunDetails = { ...this.benchmarksRunDetails, Priority: priority };
    }
  }

  /** The backend refused the change - usually because the run ended in the meantime: show it as it is now. */
  onPriorityRefused(reason: string): void {
    this.priorityError = reason;
    this.fetchBenchmarksRunDetails();
  }

  /** A run can be cancelled while it still has benchmarks waiting or executing. */
  enableCancelButton(): boolean {
    return !!this.benchmarksRunId && isRunActive(this.benchmarksRunDetails?.OverallStatus);
  }

  cancelBenchmarksRun(): void {
    if (this.enableCancelButton()) {
      this.cancelError = '';
      this.confirmationMessage = 'Are you sure you want to cancel this benchmarks run?';
      this.showConfirmationDialog = true;
    }
  }

  confirmCancel(): void {
    this.showConfirmationDialog = false;
    if (!this.benchmarksRunId || !this.enableCancelButton()) {
      return;
    }

    this.benchmarksApiHttpClientService.cancelBenchmarksRun(this.benchmarksRunId).subscribe({
      next: () => this.reloadRun(),
      error: (error) => {
        this.cancelError = error?.error?.message || 'The benchmarks run could not be cancelled.';
        // The usual reason is that the run ended in the meantime: show it as it is now.
        this.reloadRun();
      }
    });
  }

  dismissConfirmation(): void {
    this.showConfirmationDialog = false;
    this.confirmationMessage = '';
  }

  /** Reads the run again after it changed; charts of the rows that are replaced are let go first. */
  private reloadRun(): void {
    this.benchmarksResultsRows.forEach(row => row.destroyAllCharts());
    this.fetchBenchmarksRunDetails();
    this.fetchBenchmarksRunResults();
  }
}
