const express = require('express');
const router = express.Router();

const { Sequelize, UniqueConstraintError } = require('sequelize');

const { Artifact, BenchmarkResult, Group, GroupRun, Repository, TestResult } = require('./database');
const { requireSession } = require('./auth-session');
const { DEFAULT_BRANCH, BranchError, normalizeBranchName, redactRepositorySecrets, newCloneDir, removeDir, cloneBranchSparse } = require('./tests-repository');
const {
  GroupError, normalizeGroupName, normalizeGroupDescription, normalizeGroupEntries, suitesOfEntries, describeEntryProblem,
  requireRunnableEntries, describeGroups
} = require('./groups');
const { RUN_KIND_SUITE, ScheduleError, normalizeArtifactIds, requireArtifactsExist, selectTestsOfSuite, createTestsRun } = require('./tests-scheduling');
const { selectBenchmarksOfSuite, createBenchmarksRun } = require('./benchmarks-scheduling');
const {
  GROUP_RUN_PENDING_STATUSES, MEMBER_KIND_TESTS, MEMBER_KIND_BENCHMARKS, runsOfGroupRuns, compareMembers, lastRunsOfGroups
} = require('./group-runs');
const { cancelTestsRun, PENDING_TEST_STATUSES } = require('./tests-completion');
const { cancelBenchmarksRun, PENDING_BENCHMARK_STATUSES } = require('./benchmarks-completion');
const { SUITE_KIND_BENCHMARKS } = require('./suites');
const { listBranches } = require('./repository-catalog');
const { wantsHiddenRuns } = require('./runs-visibility');

// Reading groups and their runs is open, like the rest of what the web shows; defining groups needs a
// login session. Running and cancelling a group run are open like running and cancelling a single run:
// they are what CI calls.

function answerError(res, error, what) {
  if (error instanceof GroupError || error instanceof BranchError || error instanceof ScheduleError) {
    return res.status(400).json({ error: error.message, ...(error.details || {}) });
  }
  if (error instanceof UniqueConstraintError) {
    return res.status(409).json({ error: 'A group with this name already exists.' });
  }
  console.error(`Error ${what}:`, error);
  return res.status(500).json({ error: 'Internal Server Error', details: error.message });
}

const findGroupByName = (name) => Group.findOne({ where: { Name: name, IsDeleted: false } });

// Groups, each with what it runs and its most recent run.
router.get('/groups', async (req, res) => {
  try {
    const groups = (await Group.findAll({ where: { IsDeleted: false } }))
      .sort((a, b) => String(a.Name).localeCompare(String(b.Name)));

    const lastRuns = await lastRunsOfGroups(groups.map(group => group.Id));

    res.status(200).json((await describeGroups(groups)).map(group => ({ ...group, LastRun: lastRuns.get(group.Id) || null })));
  } catch (error) {
    answerError(res, error, 'listing groups');
  }
});

router.get('/groups/:groupId', async (req, res) => {
  try {
    const group = await Group.findByPk(parseInt(req.params.groupId));
    if (!group || group.IsDeleted) {
      return res.status(404).json({ error: 'This group does not exist.' });
    }

    res.status(200).json((await describeGroups([group]))[0]);
  } catch (error) {
    answerError(res, error, 'reading a group');
  }
});

router.post('/groups', requireSession, async (req, res) => {
  try {
    const name = normalizeGroupName(req.body.Name);
    const description = normalizeGroupDescription(req.body.Description);
    const entries = normalizeGroupEntries(req.body.Entries);
    await requireRunnableEntries(entries);

    if (await findGroupByName(name)) {
      return res.status(409).json({ error: `There already is a group named "${name}".` });
    }

    const now = new Date();
    const group = await Group.create({
      Name: name, Description: description, Entries: entries, IsDeleted: false,
      CreatedBy: req.user.username, CreationTimestamp: now, UpdatedBy: req.user.username, UpdateTimestamp: now
    });

    res.status(201).json((await describeGroups([group]))[0]);
  } catch (error) {
    answerError(res, error, 'creating a group');
  }
});

router.put('/groups/:groupId', requireSession, async (req, res) => {
  try {
    const group = await Group.findByPk(parseInt(req.params.groupId));
    if (!group || group.IsDeleted) {
      return res.status(404).json({ error: 'This group does not exist.' });
    }

    const name = normalizeGroupName(req.body.Name);
    const description = normalizeGroupDescription(req.body.Description);
    const entries = normalizeGroupEntries(req.body.Entries);
    await requireRunnableEntries(entries);

    const sameName = await findGroupByName(name);
    if (sameName && sameName.Id !== group.Id) {
      return res.status(409).json({ error: `There already is a group named "${name}".` });
    }

    group.Name = name;
    group.Description = description;
    group.Entries = entries;
    group.UpdatedBy = req.user.username;
    group.UpdateTimestamp = new Date();
    await group.save();

    res.status(200).json((await describeGroups([group]))[0]);
  } catch (error) {
    answerError(res, error, 'updating a group');
  }
});

// Hides a group. Its runs keep its name and their link to it.
router.delete('/groups/:groupId', requireSession, async (req, res) => {
  try {
    const group = await Group.findByPk(parseInt(req.params.groupId));
    if (!group || group.IsDeleted) {
      return res.status(404).json({ error: 'This group does not exist.' });
    }

    group.IsDeleted = true;
    group.UpdatedBy = req.user.username;
    group.UpdateTimestamp = new Date();
    await group.save();

    res.status(200).json({ message: `Group "${group.Name}" was deleted.` });
  } catch (error) {
    answerError(res, error, 'deleting a group');
  }
});

// The branch a repository's suites of a group run on: the one given for that repository (Branches), else
// the one given for all (Branch), else the default branch.
function branchOfRepository(repositoryName, body) {
  const perRepository = body.Branches && typeof body.Branches === 'object' && !Array.isArray(body.Branches) ? body.Branches : {};
  const own = Object.keys(perRepository).find(name => name.toLowerCase() === String(repositoryName).toLowerCase());
  return normalizeBranchName(own !== undefined ? perRepository[own] : body.Branch);
}

// Runs a group: one run per suite of the group, on the grid the group gives it, all tied together in a
// group run with one status and one notification. A tests suite becomes a tests run, a benchmarks suite a
// benchmarks run.
//
//   GroupName | GroupId   the group;
//   GroupRunName          what the group run is listed under; each run is named "<GroupRunName> / <suite>";
//   Branch                optional: the tests branch, for every repository of the group (default: main);
//   Branches              optional: { "<repository>": "<branch>" } for repositories that need another one;
//   Artifacts             optional: ids of the builds every run installs first;
//   TeamsNotificationUrl  optional: told once, when the whole group run has finished.
//
// Branch and Branches are about tests: benchmarks have no branch of their own in TestFarm, so a benchmarks
// suite always runs on the default branch of its repository, as it does when it is scheduled on its own.
//
// All or nothing up to the point where runs are created: when a suite of the group is gone, a branch does
// not exist or a suite selects nothing on its branch, the request is refused with the reason per entry
// (`problems`) and nothing is created.
router.post('/schedule-group-run', async (req, res) => {
  console.log('Scheduling group run:', req.body);

  const groupRunName = typeof req.body.GroupRunName === 'string' ? req.body.GroupRunName.trim() : '';
  if (groupRunName === '') {
    return res.status(400).json({ error: 'GroupRunName is required: the name the group run is listed under.' });
  }

  const cloneDirs = [];

  try {
    const artifactIds = normalizeArtifactIds(req.body.Artifacts);

    const hasId = req.body.GroupId !== undefined && req.body.GroupId !== null && req.body.GroupId !== '';
    const group = hasId
      ? await Group.findByPk(parseInt(req.body.GroupId))
      : (typeof req.body.GroupName === 'string' && req.body.GroupName.trim() !== '' ? await findGroupByName(req.body.GroupName.trim()) : null);

    if (!group || group.IsDeleted) {
      return res.status(404).json({ error: hasId || req.body.GroupName ? 'This group does not exist.' : 'Nothing to run: send GroupName or GroupId.' });
    }

    await requireArtifactsExist(artifactIds);

    const entries = group.Entries;
    const suitesById = await suitesOfEntries(entries);

    // Everything an entry needs before its run can be created, gathered first: a problem with any entry
    // refuses the whole group run.
    const plans = [];
    const problems = [];
    const repositories = new Map();     // name -> Repository | null
    const defaultBranches = new Map();  // name -> { branch } | { error }
    const clones = new Map();           // "repository|branch" -> { dir, revision } | { error }

    const refuse = (entry, suite, error) => problems.push({
      suiteId: entry.SuiteId, suiteName: suite ? suite.Name : null, repositoryName: suite ? suite.RepositoryName : null,
      kind: suite ? suite.Kind : null, gridName: entry.GridName, error
    });

    for (const entry of entries) {
      const suite = suitesById.get(entry.SuiteId);

      const problem = describeEntryProblem(entry, suite);
      if (problem) {
        refuse(entry, suite, problem);
        continue;
      }

      if (!repositories.has(suite.RepositoryName)) {
        repositories.set(suite.RepositoryName, await Repository.findOne({ where: { Name: suite.RepositoryName } }));
      }
      const repository = repositories.get(suite.RepositoryName);
      if (!repository) {
        refuse(entry, suite, `Repository "${suite.RepositoryName}" is not registered in TestFarm.`);
        continue;
      }

      const isBenchmarks = suite.Kind === SUITE_KIND_BENCHMARKS;

      let branch;
      if (isBenchmarks) {
        // Asked once per repository, however many benchmarks suites of it the group has.
        if (!defaultBranches.has(suite.RepositoryName)) {
          try {
            defaultBranches.set(suite.RepositoryName, { branch: (await listBranches(repository)).defaultBranch || DEFAULT_BRANCH });
          } catch (error) {
            defaultBranches.set(suite.RepositoryName, { error: `The branches of ${suite.RepositoryName} could not be read: ${redactRepositorySecrets(error, repository)}` });
          }
        }
        const defaultBranch = defaultBranches.get(suite.RepositoryName);
        if (defaultBranch.error) {
          refuse(entry, suite, defaultBranch.error);
          continue;
        }
        branch = defaultBranch.branch;
      } else {
        try {
          branch = branchOfRepository(suite.RepositoryName, req.body);
        } catch (error) {
          if (!(error instanceof BranchError)) throw error;
          refuse(entry, suite, error.message);
          continue;
        }
      }

      // One clone per repository and branch, however many suites of the group - of either kind - read
      // from it.
      const cloneKey = `${suite.RepositoryName}|${branch}`;
      if (!clones.has(cloneKey)) {
        const dir = newCloneDir('group', repository);
        cloneDirs.push(dir);
        try {
          clones.set(cloneKey, { dir, revision: cloneBranchSparse(repository, branch, dir) });
        } catch (error) {
          // A failed git command carries the clone URL (with the repository token) in its message.
          clones.set(cloneKey, { error: error instanceof BranchError ? error.message : `Branch ${branch} of ${suite.RepositoryName} could not be read: ${redactRepositorySecrets(error, repository)}` });
        }
      }
      const clone = clones.get(cloneKey);
      if (clone.error) {
        refuse(entry, suite, clone.error);
        continue;
      }

      const paths = isBenchmarks ? selectBenchmarksOfSuite(suite, clone.dir) : await selectTestsOfSuite(suite, clone.dir);
      if (paths.length === 0) {
        refuse(entry, suite, `Suite "${suite.Name}" selects no ${isBenchmarks ? 'benchmark' : 'test'} on branch ${branch}.`);
        continue;
      }

      plans.push({ entry, suite, isBenchmarks, branch, clone, paths });
    }

    if (problems.length > 0) {
      return res.status(400).json({
        error: `${problems.length} of the ${entries.length} ${entries.length === 1 ? 'suite' : 'suites'} of group "${group.Name}" can not be run; no run was created.`,
        problems
      });
    }

    const groupRun = await GroupRun.create({
      GroupId: group.Id,
      GroupName: group.Name,
      Name: groupRunName,
      Artifacts: artifactIds.length > 0 ? artifactIds : null,
      TeamsNotificationUrl: typeof req.body.TeamsNotificationUrl === 'string' && req.body.TeamsNotificationUrl.trim() !== '' ? req.body.TeamsNotificationUrl.trim() : null,
      OverallStatus: 'queued',
      OverallCreationTimestamp: new Date(),
      OverallEndTimestamp: null
    });

    // A suite that is in the group on several grids gets the grid in the name of each of its runs.
    const occurrences = new Map();
    plans.forEach(plan => occurrences.set(plan.suite.Id, (occurrences.get(plan.suite.Id) || 0) + 1));

    const runs = [];
    const failedRuns = [];

    for (const plan of plans) {
      const { suite, entry, isBenchmarks } = plan;
      const runName = `${groupRunName} / ${suite.Name}${occurrences.get(suite.Id) > 1 ? ` (${entry.GridName})` : ''}`;

      // What both kinds of run are created from.
      const common = {
        RepositoryName: suite.RepositoryName,
        SuiteName: suite.Name,
        SuiteId: suite.Id,
        GridName: entry.GridName,
        Name: runName,
        // One notification for the whole group run, sent from the group run.
        TeamsNotificationUrl: null,
        Artifacts: artifactIds.length > 0 ? artifactIds : null,
        GroupRunId: groupRun.Id
      };

      let run;
      let failedRegistrations;

      if (isBenchmarks) {
        ({ benchmarksRun: run, failedRegistrations } = await createBenchmarksRun(common, plan.paths, plan.clone.dir));
      } else {
        ({ testsRun: run, failedRegistrations } = await createTestsRun({
          ...common, Kind: RUN_KIND_SUITE, Branch: plan.branch, Revision: plan.clone.revision, Parallel: Boolean(suite.Parallel)
        }, plan.paths, plan.clone.dir));
      }

      const kind = isBenchmarks ? MEMBER_KIND_BENCHMARKS : MEMBER_KIND_TESTS;

      if (!run) {
        failedRuns.push({
          suiteId: suite.Id, suiteName: suite.Name, repositoryName: suite.RepositoryName, kind, gridName: entry.GridName,
          error: `None of its ${isBenchmarks ? 'benchmarks' : 'tests'} could be queued.`, failedRegistrations
        });
        continue;
      }

      runs.push({
        Kind: kind, Id: run.Id, Name: run.Name, RepositoryName: suite.RepositoryName, SuiteName: suite.Name, SuiteId: suite.Id,
        Branch: plan.branch, Revision: plan.clone.revision, GridName: entry.GridName, failedRegistrations
      });
    }

    if (runs.length === 0) {
      await groupRun.destroy();
      return res.status(500).json({ error: 'Failed to queue anything for the group run', failedRuns });
    }

    res.status(201).json({ ...groupRun.toJSON(), Runs: runs, failedRuns });
  } catch (error) {
    answerError(res, error, 'scheduling a group run');
  } finally {
    cloneDirs.forEach(removeDir);
  }
});

// A run of a group run, as it is sent: what it is (a tests run or a benchmarks run), what it ran and how
// it stands. A benchmarks run has no branch of its own.
function describeMember(kind, run) {
  return {
    Kind: kind, Id: run.Id, Name: run.Name, RepositoryName: run.RepositoryName, SuiteName: run.SuiteName, SuiteId: run.SuiteId,
    Branch: kind === MEMBER_KIND_TESTS ? run.Branch : null, Revision: kind === MEMBER_KIND_TESTS ? run.Revision : null,
    GridName: run.GridName, OverallStatus: run.OverallStatus, OverallCreationTimestamp: run.OverallCreationTimestamp,
    Hidden: Boolean(run.Hidden)
  };
}

// The runs of the given group runs, described, by group run id - each list in the order of the group's lines.
async function membersOfGroupRuns(groupRunIds) {
  const { testsRuns, benchmarksRuns } = await runsOfGroupRuns(groupRunIds);
  const membersByGroupRunId = new Map(groupRunIds.map(id => [id, []]));

  for (const run of testsRuns) {
    membersByGroupRunId.get(run.GroupRunId).push({ ...describeMember(MEMBER_KIND_TESTS, run), GroupRunId: run.GroupRunId });
  }
  for (const run of benchmarksRuns) {
    membersByGroupRunId.get(run.GroupRunId).push({ ...describeMember(MEMBER_KIND_BENCHMARKS, run), GroupRunId: run.GroupRunId });
  }

  for (const members of membersByGroupRunId.values()) {
    members.sort(compareMembers);
  }

  return membersByGroupRunId;
}

// Group runs, newest first, each with the runs it consists of. Filters, as for the lists of runs:
//   name      part of the name of the group run;
//   result    a status (queued, running, passed, failed, canceled), or 'all';
//   timespan  scheduled within the last N hours (-1: any time);
//   group     id of the group;
//   showHidden  'true' to list hidden group runs too (see runs-router.js);
//   limit     how many (default 100, at most 500).
router.get('/group-runs', async (req, res) => {
  try {
    const { name, timespan, result } = req.query;
    const where = {};

    if (!wantsHiddenRuns(req.query.showHidden)) {
      where.Hidden = false;
    }

    if (req.query.group) {
      where.GroupId = parseInt(req.query.group);
    }
    if (name) {
      where.Name = { [Sequelize.Op.like]: `%${name}%` };
    }
    if (result && result !== 'all') {
      where.OverallStatus = result;
    }
    if (timespan && timespan !== '-1' && Number.isFinite(parseInt(timespan))) {
      where.OverallCreationTimestamp = { [Sequelize.Op.gte]: new Date(Date.now() - parseInt(timespan) * 60 * 60 * 1000) };
    }

    const limit = Math.min(parseInt(req.query.limit) || 100, 500);
    const groupRuns = await GroupRun.findAll({ where, order: [['Id', 'DESC']], limit });
    const members = await membersOfGroupRuns(groupRuns.map(groupRun => groupRun.Id));

    res.status(200).json(groupRuns.map(groupRun => ({
      Id: groupRun.Id, GroupId: groupRun.GroupId, GroupName: groupRun.GroupName, Name: groupRun.Name,
      OverallStatus: groupRun.OverallStatus, OverallCreationTimestamp: groupRun.OverallCreationTimestamp, OverallEndTimestamp: groupRun.OverallEndTimestamp,
      Hidden: Boolean(groupRun.Hidden),
      Runs: members.get(groupRun.Id).map(({ GroupRunId, ...member }) => member)
    })));
  } catch (error) {
    answerError(res, error, 'listing group runs');
  }
});

// A group run with the runs it consists of, each with its numbers: a tests run with how its tests ended, a
// benchmarks run with how many of its benchmarks have completed.
router.get('/group-run-details/:groupRunId', async (req, res) => {
  try {
    const groupRun = await GroupRun.findByPk(parseInt(req.params.groupRunId));
    if (!groupRun) {
      return res.status(404).json({ error: 'This group run does not exist.' });
    }

    const members = (await membersOfGroupRuns([groupRun.Id])).get(groupRun.Id);

    const describedRuns = [];
    for (const { GroupRunId, ...member } of members) {
      if (member.Kind === MEMBER_KIND_BENCHMARKS) {
        const results = await BenchmarkResult.findAll({ where: { BenchmarksRunId: member.Id }, attributes: ['Id', 'Status'] });
        const count = (status) => results.filter(result => String(result.Status).toLowerCase() === status).length;

        describedRuns.push({
          ...member,
          TotalBenchmarks: results.length, CompletedBenchmarks: count('completed'),
          QueuedBenchmarks: count('queued'), RunningBenchmarks: count('running'), CanceledBenchmarks: count('canceled')
        });
        continue;
      }

      const results = await TestResult.findAll({ where: { TestRunId: member.Id }, attributes: ['Id', 'Status'] });
      const count = (status) => results.filter(result => String(result.Status).toLowerCase() === status).length;

      describedRuns.push({
        ...member,
        TotalTests: results.length, PassedTests: count('passed'), FailedTests: count('failed'), ErrorTests: count('error'),
        QueuedTests: count('queued'), RunningTests: count('running'), CanceledTests: count('canceled')
      });
    }

    const artifactIds = groupRun.Artifacts || [];
    const artifacts = artifactIds.length === 0 ? [] : await Artifact.findAll({ where: { Id: artifactIds } });

    res.status(200).json({
      Id: groupRun.Id, GroupId: groupRun.GroupId, GroupName: groupRun.GroupName, Name: groupRun.Name,
      TeamsNotificationUrl: groupRun.TeamsNotificationUrl,
      OverallStatus: groupRun.OverallStatus, OverallCreationTimestamp: groupRun.OverallCreationTimestamp, OverallEndTimestamp: groupRun.OverallEndTimestamp,
      Hidden: Boolean(groupRun.Hidden),
      Artifacts: artifacts,
      Runs: describedRuns
    });
  } catch (error) {
    answerError(res, error, 'reading a group run');
  }
});

// Cancels a group run: every run of it that has not finished - tests run or benchmarks run - is cancelled.
// A GET, like /cancel-tests-run.
router.get('/cancel-group-run/:groupRunId', async (req, res) => {
  try {
    const groupRun = await GroupRun.findByPk(parseInt(req.params.groupRunId));
    if (!groupRun) {
      return res.status(404).json({ error: 'This group run does not exist.' });
    }

    if (!GROUP_RUN_PENDING_STATUSES.includes(groupRun.OverallStatus)) {
      return res.status(400).json({ error: `This group run has already ${groupRun.OverallStatus === 'canceled' ? 'been canceled' : 'finished'}.` });
    }

    // The group run is marked first: cancelling its runs refreshes its status, and a cancelled group run
    // is left alone by that (and announces nothing).
    groupRun.OverallStatus = 'canceled';
    groupRun.OverallEndTimestamp = new Date();
    await groupRun.save();

    const { testsRuns, benchmarksRuns } = await runsOfGroupRuns([groupRun.Id]);
    let canceledRuns = 0;

    for (const run of testsRuns) {
      if (PENDING_TEST_STATUSES.includes(run.OverallStatus)) {
        await cancelTestsRun(run);
        canceledRuns++;
      }
    }
    for (const run of benchmarksRuns) {
      if (PENDING_BENCHMARK_STATUSES.includes(run.OverallStatus)) {
        await cancelBenchmarksRun(run);
        canceledRuns++;
      }
    }

    res.status(200).json({ message: 'Group run canceled successfully', canceledRuns });
  } catch (error) {
    answerError(res, error, 'canceling a group run');
  }
});

module.exports = router;
