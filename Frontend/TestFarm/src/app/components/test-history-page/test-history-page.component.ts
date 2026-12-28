import { Component, OnDestroy, OnInit } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { Title } from '@angular/platform-browser';
import { Subscription, combineLatest } from 'rxjs';
import { TestDetails } from '../../models/test-history-result.description';
import { TestsApiHttpClientService } from '../../services/tests-api-http-cient-service';

/**
 * The history of one test as a page of its own (/test-history/<test id>).
 *
 * It is what the icon in a history's toolbar opens in a separate window, to be kept beside the run it
 * came from - so the page has no menu: the window is the history. On top it says which test this is, with
 * its tags, its description and its work items; below is the same history component the tables show in a row,
 * with its search. `?result=<id>` names the result the window was opened from, which is marked.
 */
@Component({
  selector: 'app-test-history-page',
  templateUrl: './test-history-page.component.html',
  styleUrls: ['./test-history-page.component.css']
})
export class TestHistoryPageComponent implements OnInit, OnDestroy {
  testId: number | null = null;
  currentResultId: number | null = null;

  test: TestDetails | null = null;
  error = '';

  /** What the window was called before this page named it after its test. */
  private readonly previousTitle: string;

  private subscriptions = new Subscription();
  private detailsSubscription: Subscription | null = null;

  constructor(
    private route: ActivatedRoute,
    private title: Title,
    private testsApiHttpClientService: TestsApiHttpClientService
  ) {
    this.previousTitle = this.title.getTitle();
  }

  ngOnInit(): void {
    this.subscriptions.add(combineLatest([this.route.paramMap, this.route.queryParamMap]).subscribe(([params, query]) => {
      const testId = Number(params.get('testId'));
      const resultId = Number(query.get('result'));

      this.currentResultId = Number.isInteger(resultId) && resultId > 0 ? resultId : null;

      if (testId !== this.testId) {
        this.testId = Number.isInteger(testId) && testId > 0 ? testId : null;
        this.fetchTest();
      }
    }));
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
    this.detailsSubscription?.unsubscribe();
    // Following a link from the history leaves this page in the same window: it is TestFarm again.
    this.title.setTitle(this.previousTitle);
  }

  private fetchTest(): void {
    this.detailsSubscription?.unsubscribe();
    this.test = null;
    this.error = '';

    if (this.testId === null) {
      this.error = 'This address names no test.';
      return;
    }

    this.detailsSubscription = this.testsApiHttpClientService.getTestDetails(this.testId).subscribe({
      next: test => {
        this.test = test;
        // What the window is called in the task bar, among the other windows of TestFarm.
        this.title.setTitle(`${test.Name} \u2013 history \u2013 TestFarm`);
      },
      error: error => {
        console.error('Error fetching test details:', error);
        this.error = error?.status === 404 ? 'This test does not exist.' : 'The test could not be read.';
      }
    });
  }

  /** Where the test belongs: its path, or - for a child test - the runner that reports it. */
  get where(): string {
    if (!this.test) {
      return '';
    }
    return this.test.ParentTest ? `${this.test.ParentTest.Path || this.test.ParentTest.Name}` : (this.test.Path || '');
  }
}
