import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, throwError } from 'rxjs';
import { catchError, retry } from 'rxjs/operators';
import { TestsRunDescription } from 'src/app/models/tests-run-description';
import { TestsRunResultDescription } from 'src/app/models/tests-run-result-description';
import { environment } from 'src/environments/environment';
import { TestHistoryResult } from 'src/app/models/test-history-result.description';
import { TestsRunResultDiffDescription } from '../models/tests-run-result-diff-description';
import { TestsRunDetailsDescription } from '../models/tests-run-details-description';
import { BenchmarkResultDescription } from '../models/benchmark-result-description';
import { BenchmarkResultDetailsDescription } from '../models/benchmark-result-details-description';
import { BenchmarksRunDescription } from '../models/benchmarks-run-description';
import { BenchmarksRunDetailsDescription } from '../models/benchmarks-run-details-description';
import { ScheduleBenchmarksRunRequest, ScheduleBenchmarksRunResponse } from '../models/schedule-run';
import { RunPriority } from '../models/run-priority';

@Injectable({
    providedIn: 'root'
  })
export class BenchmarksApiHttpClientService {
    constructor(private http: HttpClient) { }

    /** Schedules a benchmarks run of a suite on a grid. Refused with the reason when it can not be run as asked. */
    scheduleBenchmarksRun(request: ScheduleBenchmarksRunRequest): Observable<ScheduleBenchmarksRunResponse> {
        return this.http.post<ScheduleBenchmarksRunResponse>(`${environment.baseApiUrl}/schedule-benchmarks-run`, request);
    }

    getBenchmarksRunDetails(benchmarksRunId: string): Observable<BenchmarksRunDetailsDescription> {
        return this.http.get<BenchmarksRunDetailsDescription>(`${environment.baseApiUrl}/benchmarks-run-details/${benchmarksRunId}`);
    }

    /** Cancels a run: its benchmarks that have not finished are cancelled and leave the queue. */
    cancelBenchmarksRun(benchmarksRunId: string) {
        return this.http.get<{ message: string }>(`${environment.baseApiUrl}/cancel-benchmarks-run/${benchmarksRunId}`);
    }

    /** Changes the priority of a run that has not ended; its waiting jobs move in the queue of the grid. */
    setBenchmarksRunPriority(benchmarksRunId: string, priority: RunPriority) {
        return this.http.put<{ Id: number; Priority: RunPriority }>(`${environment.baseApiUrl}/benchmarks-run-priority/${benchmarksRunId}`, { Priority: priority });
    }

    getAllBenchmarksRunResults(benchmarksRunId: string): Observable<BenchmarkResultDescription[]> {
      return this.http.get<BenchmarkResultDescription[]>(`${environment.baseApiUrl}/benchmarks-run-results/${benchmarksRunId}`);
    }

    getBenchmarkResultDetails(benchmarkResultId: string): Observable<BenchmarkResultDetailsDescription> {
        return this.http.get<BenchmarkResultDetailsDescription>(`${environment.baseApiUrl}/benchmark-result-details/${benchmarkResultId}`);
    }

    /** Benchmarks runs, newest first. Hidden runs are left out unless `showHidden` asks for them. */
    getAllBenchmarksRuns(name: string, timespan: number, result: string, limit: number, showHidden = false) {
        return this.http.get<BenchmarksRunDescription[]>(`${environment.baseApiUrl}/benchmarks-runs`, {
            params: {
                name: name,
                timespan: timespan.toString(),
                result: result,
                limit: limit.toString(),
                showHidden: String(showHidden)
            }
        });
    }

    // getAllTestsRunResultsData(testsRunId: string) {
    //     return this.http.get<TestsRunResultDescription[]>(`${environment.baseApiUrl}/tests-run-results/${testsRunId}`);
    // }

    // getTestHistory(testId: string) {
    //     return this.http.get<TestHistoryResult[]>(`${environment.baseApiUrl}/test-history/${testId}`);
    // }

    // downloadTempDirArchive(testResultId: number) {
    //     return this.http.get(`${environment.baseApiUrl}/download-temp-dir-archive/${testResultId}`, { responseType: 'blob' });
    // }

    // getDiff(testResultDiffId: number) {
    //     return this.http.get<TestsRunResultDiffDescription>(`${environment.baseApiUrl}/diff/${testResultDiffId}`);
    // }
}
