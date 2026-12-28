# TestFarm — Design System

This document describes how TestFarm's look is built, so visual changes stay
consistent and are made in one place. Read it before touching styling.

**Three rules**

1. **Colours, type, radii and shadows are defined once**, as `--tf-*` custom
   properties in `src/styles/_tokens.css` — light values on `:root`, dark values on
   `:root[data-theme="dark"]`. No other stylesheet or template contains a colour.
2. **Shared components live in `src/styles/_*.css`.** A component's own
   `.component.css` holds only what is unique to that page, and uses the same tokens.
3. **No inline `style="…"` in templates.** Use a class from the partials.

Because both themes are the same components reading different token values, there
is no dark-mode override layer: a new element is themed the moment it uses tokens.

---

## 1. Where things live

| File | Owns |
|------|------|
| `src/styles/_tokens.css`  | Every colour / font / size / radius / shadow, for both themes |
| `src/styles/_layout.css`  | Reset, page canvas, sidebar + brand + nav, breadcrumb / page title, `.toolbar`, `.sr-only` |
| `src/styles/_buttons.css` | `.btn` + variants, `.icon-button`, `.btn-toggle`, `.toggle-group` |
| `src/styles/_islands.css` | `.island*`, `.kv-value`, `.facts`, stat tiles, meter, `.empty-state`, `.spinner`, `.notice-*` |
| `src/styles/_tables.css`  | `.data-table`, `.subtable`, cell modifiers, `.row-detail`, `.row-sub`, row actions |
| `src/styles/_status.css`  | `.test-status` pills and `.status-*`, `.text-success/-warning/-danger` |
| `src/styles/_forms.css`   | Inputs, selects, `.tf-dropdown` / `.tf-menu`, dialogs, tags |
| `src/styles/_icons.css`   | `app-icon` host rules and size classes |
| `src/styles/_charts.css`  | Chart cards, legends, the donut, the chart tooltip |
| `src/styles/_auth.css`    | Sign-in / register / confirm-email pages, user profile dialog |
| `src/app/charts/`         | The chart kit (TypeScript) — see §7 |
| `src/app/services/theme.service.ts` | Theme state: sets `data-theme` on `<html>`, persists the choice |

---

## 2. Colour

Values are in `_tokens.css`; use the token, never the hex.

| Role | Tokens |
|------|--------|
| Page and surfaces | `--tf-canvas`, `--tf-surface-1` (islands, sidebar, dialogs), `-2`, `-3`, `--tf-surface-inset` (wells: console output, detail rows), `--tf-surface-raised` (menus, tooltips) |
| Text | `--tf-text`, `--tf-text-2`, `--tf-text-3` (labels, meta), `--tf-text-disabled` |
| Lines | `--tf-border`, `--tf-border-strong` |
| Accent (indigo) | `--tf-accent` (links, active nav, focus), `--tf-accent-solid` (+`-hover`, primary button fill), `--tf-accent-on` (text on the fill), `--tf-accent-soft` (tinted backgrounds), `--tf-accent-ring` |
| Status | `--tf-pass`, `--tf-fail`, `--tf-error`, `--tf-run`, `--tf-queue` — each with `-soft` (pill background) and `-mark` (chart fill). In dark, a `-mark` is deliberately calmer than its text colour: large fills glare on a dark surface long before text does |
| Charts | `--tf-chart-1` … `--tf-chart-8` (categorical series, fixed order) |
| Brand | `--tf-brand-spark` — the lit node in the logo, nowhere else |

**Status colours mean status and nothing else.** Green/red/plum/amber/slate are never
used for decoration or as "series 3". Queued is slate so the accent can be indigo
without being mistaken for a state. Table rows are never tinted by status — the
pill in the status column is the only indicator.

The chart palette was checked with the dataviz validator against both surfaces
(colour-blind separation of neighbouring series). When changing a `--tf-chart-*`
value, re-run it for light and dark.

---

## 3. Type

- **UI:** Instrument Sans Variable (`--tf-font-sans`).
- **Data:** JetBrains Mono Variable (`--tf-font-mono`) — ids, timestamps, paths,
  durations, measurements, console output. Add the `.mono` class to a cell or value.
  Not for labels or prose.
- Both are self-hosted through `@fontsource-variable/*` (registered in
  `angular.json`), so nothing is fetched from a CDN at runtime.
- **Sizes** are tokens: `--tf-fs-2xs` … `--tf-fs-xl`. Page title is the largest
  text on a page; island titles and dialog titles are one step below.
- Sentence-style labels, no all-caps. Numbers use tabular figures.

---

## 4. Layout and components

- **Sidebar**: brand (`<app-brand>`), nav, footer actions. Collapses to icons.
- **Page title**: the last breadcrumb item is promoted to the page title by CSS —
  a page needs no separate `<h1>` block.
- **Island** (`.island`, `.island-header`, `.island-title`): the standard panel.
  Key/value rows inside are `.test-item` with a `.test-name` label and a
  `.kv-value` value; a secondary detail after the value (the commit after a
  branch name) is a `.kv-note`.
- **Toolbar** (`.toolbar`): the row above a table — search grows
  (`.toolbar-grow`), filters and the primary action sit at the right. Buttons
  carry **no margin of their own**; the toolbar's gap spaces them.
- **Buttons**: one `.btn-primary` per view (the main action). `.btn-secondary`
  for the rest, `.btn-danger` for destructive actions, `.icon-button` for
  icon-only (always with `aria-label`), `.btn-toggle` for show/hide of a row
  section; put related toggles in a `.toggle-group`.
- **Dropdowns**: `.tf-dropdown` > `.tf-dropdown-trigger` + `.tf-menu`. Add
  `.as-select` to a trigger that shows a current value (fixed width, chevron at
  the end); leave it off for action menus.
- **Multi-select filter**: `<app-multi-select label [options] [selected]
  (selectedChange)>` — a dropdown of checkboxes with an "All" row, used for
  every "show these values" filter (tests branches, artifacts). All ticked means
  no filtering, nothing ticked means nothing to show. Pass `align="left"` when it
  sits at the start of a row.
- **Dialogs**: `.dialog-overlay` > `.dialog-container` (`.dialog-large` for
  charts) > `.dialog-header` / `.dialog-content` / `.dialog-actions`.
  Confirmations use `.confirmation-dialog`.
- **States**: `.empty-state` (add `.compact` inside a table or card), `.spinner`,
  `.notice notice-error | notice-success | notice-log`.

---

## 5. Tables

One alignment rule, everywhere:

| Content | Alignment | Class |
|---------|-----------|-------|
| Text | left | (default) |
| Numbers, durations, sizes | right | `.num` |
| Row controls | right | `.actions` |

Nothing is centred. Other cell modifiers: `.cell-strong` (the row's name),
`.cell-muted` (secondary), `.mono` (data), `.fit-content` (shrink the column to
its content), `.cell-inline` (items on one line with a gap), `.cell-clip` (a
value of unpredictable length such as a branch name: one line, clipped, full
text in `title`).

A status that needs explaining carries its reason in the pill's `title`
(`TestsResults.StatusReason`: "Test path does not exist", "Pre-step 2 of 3 failed
(exit code 1)", "1 of 4 comparisons failed"). Such a pill gets `.has-reason` — a
dotted underline and a help cursor — so it is visible which pills say more. The
long version is the test's output.

A run that is an ad-hoc list of tests has no suite (`TestsRun.Kind` is `temp`,
`SuiteName` is null). Wherever a run's suite is shown, use
`<app-suite-label [suiteName] [kind]>`: it prints the suite name, or the TEMP
tag (a `.tag-chip` with the explanation in its `title`) for such a run. For
sorting, searching and plain text use `describeRunSuite()` from
`models/tests-run-kind.ts`. Suite statistics are offered only for runs that
have a suite.

A repository's name in the Repositories list opens its page
(`/repositories/:name`, `RepositoryTestsComponent`): the tests on one of its
branches with the last result of each. The branch is in the address
(`?branch=`); the branch picker is a `.tf-dropdown` whose menu lists every
branch with its short commit. Tests that never ran say "Not run yet" and have
no History or statistics; a `test.testfarm` that cannot be executed is listed
with a warning icon whose `title` says what is wrong. A sorted column shows a
chevron (down = ascending) set from the template, not by rewriting the SVG.

Suites defined in the web live under "Suites" in the sidebar: the list
(`SuitesComponent`) and the editor (`SuiteEditorComponent`, at `/suites/new`
and `/suites/:id`). A rule is always written as its keyword and value in
monospace ("PATH+ tests/regression"): as a `.rule-chip` in the list and in the
preview. Rules that take tests out differ by shape, not by a status colour -
an outlined chip in the list, a dotted bar on the rule row in the editor. The
editor is two islands: the definition on the left and "Selected tests" on the
right, which re-applies the rules to a branch 400 ms after the last change and
leads with the count. A suite that selects nothing shows its zero in the
warning tint with a warning icon, because a run of it would be refused.

A page that defines one thing is an `.editor-grid` (`_forms.css`): the form in
the left island, what it amounts to in the right one, and `.editor-actions` at
the foot of the form with the reason the main action is unavailable in
`.editor-actions-hint`. A list of tests inside an island is a `.tests-list` of
`.tests-list-item`s (path in `.tests-list-path`, a quiet explanation in
`.tests-list-note`) under a `.tests-summary` that leads with the count
(`_islands.css`). The suite editor and the scheduling page are both built this
way.

A tests run is scheduled on "New run" (`ScheduleRunComponent`, `/runs/new`),
reached from Tests Runs, from a suite's Run action and from "Run selected" in a
repository's tests view. Query parameters preset it (`repository`, `branch`,
`suite`, `grid`); picked tests arrive as navigation state. What to run is a
`.choice`: a suite (the right island lists what it selects on the branch) or
individual tests (the right island is the list to pick from, a test that can
not be executed is listed but disabled). The run name follows the form until
it is typed by hand. Builds to install are chosen with
`<app-artifacts-picker (selectedChange) (incompleteChange)>`, one row per
artifact definition with its latest build preselected.

Groups live under "Groups" in the sidebar. A group is suites with the grid
that executes each - tests suites and benchmarks suites side by side; in the
list (`GroupsComponent`) an entry is an `.entry-chip` of two halves - the
suite, and joined to it the grid in monospace - because neither means anything
without the other. Wherever the two kinds stand together, `<app-run-kind
[kind]>` says which a line is, with the picture the kind has in the sidebar
(add `[labelled]="true"` to write the word beside it). The editor
(`GroupEditorComponent`, `/groups/new`, `/groups/:id`) and the page that runs a
group (`ScheduleGroupRunComponent`, `/group-runs/new?group=`) are
`.editor-grid`s whose right island is `<app-group-plan [entries] [suites]
[grids] [branches]>`: one line per run the group would make, with the number of
tests or benchmarks its suite selects on its branch and its grid (hollow when
no host is registered there). A line that could not run - the suite is gone, or
selects nothing - says why in the warning tint, and the page blocks the run. A
branch is chosen per repository for tests only; benchmarks suites always run on
the default branch.

The sidebar has two sections, parted by a line (`.nav-section-start` on the
first item of the second): what is defined - artifacts, grids, repositories,
suites, groups - and what was run - Tests Runs, Benchmarks Runs, Group Runs.

Group runs have their own list (`GroupRunsComponent`, `/group-runs`): one line
per group run with its one status, its group and how many runs of each kind it
consists of; the line opens (`.row-detail`) to those runs, each linked to its
own page. The name leads to the group run's page (`GroupRunComponent`,
`/group-runs/:id`), which shows the runs with their share of passed tests - or,
for a benchmarks run, of completed benchmarks - refreshes every ten seconds
while the group run is under way, and is where it is cancelled.

The runs of a group run are ordinary runs and stay in Tests Runs and Benchmarks
Runs. There each is marked with `<app-group-run-chip [groupRun]>`: the group's
name on the accent tint, leading to the group run. It is the one accent-coloured
chip in those lists; do not use the tint for anything else there. A run that is
part of a group run also names it in its details ("Group run"); a suite that a
group runs says so beside its name in Suites.

A tests run and a benchmarks run are of normal or of high priority; a high run's
waiting jobs go to the grid first. `<app-run-priority-toggle>` is a "!" beside
the run's name - in Tests Runs, in Benchmarks Runs and in the "Name" row of a
run's details: grey for a normal run, a solid red square for a high one. While
the run has not ended it is a switch (`aria-pressed`), and one click changes the
priority; the component makes the call itself and tells the page through
`priorityChange` and `refused`. A run that has ended keeps the red mark as a
fact, and shows nothing when it was normal. This is the one use of red outside a
status, asked for as such; it is a solid square so that it is not read as the
soft pill of a failed run.

A tests run, a benchmarks run and a group run can be hidden from their list.
`<app-run-hidden-toggle kind runId [(hidden)]>` is the mark beside the run's
name: an eye with a stroke hides the run, a lit eye on a hidden run shows it
again; the component makes the call itself. A list leaves hidden runs out
unless its `.toolbar-check` "Show hidden" is on, and then lists them as
`tr.row-hidden` (dimmed until pointed at) with a `hidden` chip. A run that was
just hidden leaves the list, so the list says so in a `.notice-info` with the
way back beside it (`[labelled]="true"`: "Show again"). Hiding a group run
hides its runs with it. Nothing else changes for a hidden run: its page opens
and says that it is hidden.

Small actions that stand beside a name in a row - the tags of a test, its
description, its work items - are `.inline-action` buttons (`_buttons.css`):
22px, quiet until the row is pointed at or the button is focused, so a table is
not a column of icons. `.on` lights one that has something to show (a note that
exists).

What such a mark shows on hover is drawn by the one hover card of the app:
`PopoverService.show(anchor, template)` and `<app-popover-host>` at the root. A
component declares its card as an `<ng-template>`; the host places it with
`position: fixed` under its mark (above when there is no room), so it is not
cut off by a table's scroll frame, and keeps it open while the pointer travels
into it. Do not hang a card beside its mark with `position: absolute` inside a
table.

Notes can be written on an artifact and a test result; the same thing on a test
is called its description - a note says what happened, a description says what
the test is. `<app-note-mark subjectType subjectId subjectTitle [(note)]>` is
the mark for all three: lit with a text (the text in the hover card), quiet
without one. A click opens the note dialog - one `<app-note-dialog>` at the
root, opened through `NoteDialogService` - where the text is edited and every
version it had is listed with who wrote it and when; "Use this text" brings an
older one back into the field. What differs for a test is only words and icon,
and they come from one table (`NOTE_WORDING` in `models/note.ts`): a page never
writes "note" or "description" itself. The mark of a test's description stands
after the test's name (results of a run, tests of a repository, the head of the
history page); the mark of a result's note stands after the result's status
(results of a run, each entry of a history); the mark of an artifact's note
stands after the build's name (artifacts page, the builds in a run's details).
The lists carry the current text of each row, so nothing is fetched until the
dialog opens.

A client-server run (experimental) has two sides, and every page that shows
one names both: "Clients grid" and "Servers grid", "Client artifacts" and
"Server artifacts" in place of the single "Grid" and "Artifacts". Its page has
a Preparation island - one row per host with its side and the status of its
installation, in the status colours every status uses (a server that is ready
reads "serving") - which reads the run again every few seconds while a host is
still installing. In the list of runs the servers' grid follows the grid as a
chip (`+ grid-srv`).

A yes/no setting of a form that needs a sentence of explanation is a
`.check-field` (`_forms.css`): the box, a title and a `.form-hint` under it -
the parallel switch of a suite. A radio `.choice` that carries a field of its
own (the branch of "Another branch" in the rerun dialog) puts its text in a
`.choice-body`, so the field can fill the width. `<app-artifacts-picker>`
starts empty when a run is scheduled and from the builds of a run
(`[initial]`) when tests are run again; a row that no longer holds the build it
started with is outlined in the accent colour.

The history of a test (`<app-test-history [testId] [currentResultId]>`) is the
same component in a row of a table and on a page of its own
(`/test-history/<id>`, `[standalone]="true"`, no menu), which the icon in its
toolbar opens as a separate window. It has a search over what a result is known
by (run, suite, branch, commit, status, reason, hash, host, date, note); every
word must be found. A failed result carries the start of its failure hash as a
`.hash-chip`; results that failed in the same way have the same hash, and a
hash that occurs more than once gets one of six colours - on the chip and on
the left edge of its rows - taken from the series colours of the charts
(`--tf-chart-*`), never from the status colours. The chip always carries the
hash text, so the colour is not the only sign. The repeated failures are listed
above the table; a click on one, or on a chip, shows its results alone. In a
row the history stands in a `.row-detail-sticky`, so a wide history scrolls in
its own frame and does not widen the table it is in. The output of a result is
fetched when it is opened.

Work items of a tracker a test is linked to are `<app-work-item-chips [testId]
[(items)]>`: an outlined mono chip per item with the link glyph, so it is not
read as a tag. Pointing at one opens the hover card with what the tracker says
about the item and "Open in <tracker>"; a click opens the links of the test
(`<app-work-items-dialog>` at the root, through `WorkItemsDialogService`). The
web knows no tracker by name: chips, cards and the Integrations dialog (the
plug in the menu's bottom row) show what the backend's plugin sent, and the
form of an integration is drawn from the settings the plugin says it needs.
Without a tracker switched on, and without links, nothing about work items is
shown.

A benchmarks run is cancelled from its page like a tests run: the danger button
at the end of the toolbar, the confirmation dialog, then the page reads the run
again. Its ring shows "Canceled" in place of "Running" and "Queued", which a
cancelled run no longer has.

The builds of a run are listed in its details by `<app-artifact-links
[artifacts]>`: each build name leads to its artifact
(`/artifacts/<definition>?artifact=<id>`), and pointing at it opens a card with
the repository, branch and commit of the build and the message of that commit.
The card hangs under the row (`.test-item` is its positioned ancestor) and stays
long enough for the pointer to travel into it. On the artifacts page a build
shows the subject of its commit (`.commit-subject`: one line, the whole message
in its title) and opens to its details - the message in full, the links, the
tags - in a `.row-detail`; the artifact named in the address arrives opened,
marked as the current row and scrolled into view.

Small pieces shared by the lists live in the shared styles: `.nowrap`,
`.last-run`, `.never-ran`, `.quiet-link`, `.matches` (a number of tests; zero in
the warning tint), `.notice.with-action` (a notice with "Try again" at its
end), `.problem-list` inside a notice, `.empty-state-note`, `.island-note`,
`.dialog-lead`. A column sorted from the template marks its `.icon-sort` with
`.sorted` and `.descending`.

Suites come in two kinds that are never mixed: tests suites and benchmarks
suites. The Suites page shows one kind at a time, chosen with a `.segmented`
switch (`_buttons.css`: buttons with `aria-pressed`) and kept in the address
(`?kind=benchmarks`). The same editor serves both; for a benchmarks suite it
offers no rules by tag (benchmarks carry none), has no branch select
(benchmarks run on the default branch only) and says "benchmarks" wherever it
said "tests" - `suiteItemsWord()` and `suiteRuleTypesFor()` in
`models/suite.ts` carry the wording. A benchmarks run is scheduled on its own
page (`ScheduleBenchmarksRunComponent`, `/benchmarks-runs/new`): the same
`.editor-grid` as "New run", without a branch and without picking one by one.

Tags on tests (`TestTags`) are shown as `.tag-chip`s: in their own column on
the repository page, after the name on a run's results page. They are edited
only through `<app-tags-dialog [repositoryName] [tests] [branch]>`, which makes
the change itself (it needs the login session) and emits `changed` with the new
tags. In it a chip marked for removal is struck through on the fail tint
(`.tag-removed`) and a chip about to be added sits on the accent tint
(`.tag-added`); "3 of 5" after a tag means only some of the selected tests
carry it. Child tests have no tags and no Tags action.

A rerun (tests picked on a run's page and run again) is a TEMP run with
`SourceTestsRunId` set. The run page shows "Rerun of" with a link to the source
run, and the source run lists its "Reruns"; pass `[sourceRunId]` to
`<app-suite-label>` so the TEMP tag says what it is a rerun of.

Radio options that each need a line of explanation are a `.choice` list
(`_forms.css`): a `<label class="choice">` with the radio, a `.choice-title`
and a `.choice-hint`. The checked option is outlined in the accent colour.

"Branch" on a tests run always means the branch of the **tests repository**
(`TestsRun.Branch`, with the pinned commit in `Revision`). The tested build has
its own branch on the artifact — label the run's one "Tests branch" wherever
both can appear.

A share inside a cell ("2 of 4 diffs passed") is a `.progress-bar-container`:
the count (`.progress-bar-count`, denominator in `.of`) and the percentage
(`.progress-bar-share`) sit on the two ends of a 4px `.progress-bar-track`, so
the numbers and the bar read as one unit. No bar when there is nothing to
measure — `.progress-bar-none`.

```html
<div class="data-table-wrap">
  <table class="data-table">
    <thead><tr>
      <th class="column-sortable" (click)="sort('name')">Name <app-icon name="sort" class="icon-sort"></app-icon></th>
      <th class="column fit-content num">Duration</th>
      <th class="column actions"><span class="sr-only">Actions</span></th>
    </tr></thead>
    <tbody>
      <tr>
        <td class="cell cell-strong">…</td>
        <td class="cell num">…</td>
        <td class="cell actions">…</td>
      </tr>
    </tbody>
  </table>
</div>
```

- **Expanded content** goes in `<tr class="row-detail">` (a well under the row).
  Inner tables use `.subtable` in `.subtable-wrap`. Console output uses
  `.execution-output`.
- **Sub-rows** that break a row down and keep its columns (benchmark steps) use
  `<tr class="row-sub">` with `.row-sub-name` on the name cell.
- **Wide tables** scroll sideways inside `.data-table-wrap`. Content of a detail
  row that must stay in view while scrolling (the benchmark charts) is wrapped in
  `.row-detail-sticky`.
- Row actions are `.row-action-link` icons with `data-tooltip` and `aria-label`.

---

## 6. Icons — `<app-icon>`

All SVG icons are rendered by `IconComponent`
(`src/app/components/shared/icon/`); each is one `*ngSwitchCase` in
`icon.component.html`.

```html
<app-icon name="add" class="icon-btn"></app-icon>
```

The host element carries size and colour; the inner `<svg>` fills the host and
inherits `currentColor`. Size classes: `.icon-sort` (12), `.icon-sm`,
`.icon-btn` (16), `.icon-md`, `.icon-action` (18), `.icon-lg`, `.nav-icon`,
`.island-icon`. Icons that carry a fixed meaning (warning, check) take their
fill from a status token inside `icon.component.html`.

A component's CSS cannot style the `<svg>` inside `<app-icon>` (view
encapsulation) — target the host: `.thing app-icon { … }`.

---

## 7. Charts — `src/app/charts`

A thin kit over Chart.js. Components describe **what** to plot; the kit decides
how it looks, so every chart in the app shares one appearance.

| Function | For |
|----------|-----|
| `<app-status-donut [segments] caption label>` | Share of results by status (run pages). An SVG component, not a canvas: one stroked circle per state, so the curves stay smooth at any zoom and the colours are plain tokens. The first segment is the headline in the middle; pointing at an arc or a list row shows that state instead |
| `createTrendChart(canvas, options)` | A value per run: bars or lines (statistics dialogs). Series with the same `stack` stack |
| `createTimeSeriesChart(canvas, options)` | Samples over elapsed time, with event markers (benchmark metrics) |
| `createCrosshairGroup()` | Pass the same group to several time-series charts and their crosshairs move together |
| `readChartTheme()` | The current token values, for choosing series colours |

What the kit provides:

- **Theme**: colours and fonts are read from the CSS tokens when a chart is
  created. A canvas cannot follow CSS variables, so components re-create their
  charts when `ThemeService.theme$` emits.
- **Tooltip**: HTML (`.tf-chart-tooltip`), same fonts as the app, values in a
  right-aligned mono column, optional title and footer lines.
- **Legend**: HTML (`.chart-legend`), not drawn on the canvas. Keys are
  `.chart-key` with `.key-pass | -fail | -run | -queue` or `.key-s1 … -s8`. A
  legend item can be a button that shows/hides its series (`.off` when hidden).
- **Marks**: 2px lines, bars capped in width with rounded data ends, hairline
  grid, quiet axes.

Rules:

- Status colours only for pass/fail/error/running/queued. Anything else takes series
  colours in order (`theme.series[0]`, `[1]`, …) and keeps its colour when a
  filter hides its neighbours.
- One y-axis per chart. Two measures with different units are two charts
  (as in the suite statistics dialog: percentages above, duration below).
- A chart with two or more series has a legend. The unit goes in the card
  header (`.chart-card-unit`), not on a rotated axis title.

```html
<div class="chart-card">
  <div class="chart-card-head">
    <span class="chart-card-title">Run Duration</span>
    <span class="chart-card-unit">minutes</span>
  </div>
  <div class="chart-box"><canvas #chart></canvas></div>
</div>
```

---

## 8. Theme

`ThemeService` holds the theme (`theme$`, `toggle()`), writes
`data-theme="light|dark"` on `<html>` and saves the choice in
`localStorage['tf-theme']`. With nothing saved it follows the operating system's
preference.

To check a change: look at it in both themes. If something stays light in dark
mode, it has a hard-coded colour — replace it with a token.
