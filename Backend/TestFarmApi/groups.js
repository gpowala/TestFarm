// Groups: several suites that are run together, each on the grid that executes it.
//
// A group is a named list of entries { SuiteId, GridName }. The suites can belong to different
// repositories and be of either kind - tests suites and benchmarks suites side by side; the same suite can
// be in a group more than once, on different grids. Running a group (/schedule-group-run) makes one run per
// entry - a tests run for a tests suite, a benchmarks run for a benchmarks suite - and ties them together
// in a group run.

const { Group, Suite } = require('./database');

const MAX_GROUP_NAME_LENGTH = 100;
const MAX_GROUP_DESCRIPTION_LENGTH = 1000;
const MAX_GROUP_ENTRIES = 50;
const MAX_GRID_NAME_LENGTH = 255;

// Raised for input the caller can fix; the router translates it to HTTP 400.
class GroupError extends Error {}

function normalizeGroupName(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new GroupError('A group needs a name.');
  }

  const name = value.trim();

  if (name.length > MAX_GROUP_NAME_LENGTH) {
    throw new GroupError(`The name of a group can be at most ${MAX_GROUP_NAME_LENGTH} characters long.`);
  }
  if (/[\u0000-\u001f]/.test(name)) {
    throw new GroupError('The name of a group must be a single line of text.');
  }

  return name;
}

function normalizeGroupDescription(value) {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new GroupError('The description of a group must be text.');
  }

  const description = value.trim();
  if (description.length > MAX_GROUP_DESCRIPTION_LENGTH) {
    throw new GroupError(`The description of a group can be at most ${MAX_GROUP_DESCRIPTION_LENGTH} characters long.`);
  }

  return description === '' ? null : description;
}

// The entries of a group as sent by a caller: [{ SuiteId, GridName }]. Returns them clean - ids as
// numbers, grid names trimmed - in the order given. The same suite on the same grid twice is refused:
// it would be the same run twice.
function normalizeGroupEntries(input) {
  if (!Array.isArray(input) || input.length === 0) {
    throw new GroupError('A group needs at least one suite with the grid that executes it.');
  }
  if (input.length > MAX_GROUP_ENTRIES) {
    throw new GroupError(`A group can hold at most ${MAX_GROUP_ENTRIES} suites; ${input.length} were given.`);
  }

  const entries = [];
  const seen = new Set();

  input.forEach((entry, index) => {
    const position = `Entry ${index + 1}`;

    if (entry === null || typeof entry !== 'object') {
      throw new GroupError(`${position} must be a suite and a grid: { SuiteId, GridName }.`);
    }

    const suiteId = Number(entry.SuiteId);
    if (!Number.isInteger(suiteId) || suiteId <= 0) {
      throw new GroupError(`${position} names no suite.`);
    }

    const gridName = typeof entry.GridName === 'string' ? entry.GridName.trim() : '';
    if (gridName === '') {
      throw new GroupError(`${position} names no grid: every suite of a group needs the grid that executes it.`);
    }
    if (gridName.length > MAX_GRID_NAME_LENGTH) {
      throw new GroupError(`${position}: the name of a grid can be at most ${MAX_GRID_NAME_LENGTH} characters long.`);
    }

    const key = `${suiteId}|${gridName.toLowerCase()}`;
    if (seen.has(key)) {
      throw new GroupError(`${position} repeats a suite on the same grid (${gridName}).`);
    }
    seen.add(key);

    entries.push({ SuiteId: suiteId, GridName: gridName });
  });

  return entries;
}

// The suites the entries name, by id - deleted ones included, so an entry can say what it pointed at.
async function suitesOfEntries(entries) {
  const suiteIds = [...new Set(entries.map(entry => entry.SuiteId))];
  const suites = suiteIds.length === 0 ? [] : await Suite.findAll({ where: { Id: suiteIds } });
  return new Map(suites.map(suite => [Number(suite.Id), suite]));
}

// What keeps an entry from being run, or null. A group can outlive its suites: one of them may have been
// deleted since the group was saved.
function describeEntryProblem(entry, suite) {
  if (!suite) {
    return `Suite #${entry.SuiteId} does not exist.`;
  }
  if (suite.IsDeleted) {
    return `Suite "${suite.Name}" of ${suite.RepositoryName} was deleted.`;
  }
  // A group gives a suite one grid and all its suites the same builds; a client-server suite needs a grid
  // and builds for each side (see run-preparations.js).
  if (suite.Topology === 'client-server') {
    return `Suite "${suite.Name}" of ${suite.RepositoryName} is a client-server suite, which can not be part of a group yet.`;
  }
  return null;
}

// Refuses entries that name a suite that can not be part of a group, when a group is saved.
async function requireRunnableEntries(entries) {
  const suitesById = await suitesOfEntries(entries);

  for (const entry of entries) {
    const problem = describeEntryProblem(entry, suitesById.get(entry.SuiteId));
    if (problem) {
      throw new GroupError(problem);
    }
  }
}

// How a group is sent to a caller: each entry with the suite it stands for.
async function describeGroups(groups) {
  const suitesById = await suitesOfEntries(groups.flatMap(group => group.Entries));

  return groups.map(group => ({
    Id: group.Id,
    Name: group.Name,
    Description: group.Description,
    Entries: group.Entries.map(entry => {
      const suite = suitesById.get(entry.SuiteId);
      return {
        SuiteId: entry.SuiteId,
        GridName: entry.GridName,
        SuiteName: suite ? suite.Name : null,
        RepositoryName: suite ? suite.RepositoryName : null,
        // 'tests' or 'benchmarks': what the entry makes when the group is run.
        Kind: suite ? suite.Kind : null,
        // Why the entry can not be run right now; null when it can.
        Problem: describeEntryProblem(entry, suite)
      };
    }),
    CreatedBy: group.CreatedBy,
    CreationTimestamp: group.CreationTimestamp,
    UpdatedBy: group.UpdatedBy,
    UpdateTimestamp: group.UpdateTimestamp
  }));
}

// The groups each of the given suites is part of: Map(suiteId -> [{ Id, Name }]). There are few groups,
// so they are simply read and looked through.
async function groupsUsingSuites(suiteIds) {
  const wanted = new Set(suiteIds.map(Number));
  const groupsBySuiteId = new Map();

  if (wanted.size === 0) {
    return groupsBySuiteId;
  }

  const groups = await Group.findAll({ where: { IsDeleted: false } });

  for (const group of [...groups].sort((a, b) => String(a.Name).localeCompare(String(b.Name)))) {
    for (const suiteId of new Set(group.Entries.map(entry => Number(entry.SuiteId)))) {
      if (wanted.has(suiteId)) {
        groupsBySuiteId.set(suiteId, [...(groupsBySuiteId.get(suiteId) || []), { Id: group.Id, Name: group.Name }]);
      }
    }
  }

  return groupsBySuiteId;
}

module.exports = {
  MAX_GROUP_ENTRIES,
  GroupError,
  normalizeGroupName,
  normalizeGroupDescription,
  normalizeGroupEntries,
  suitesOfEntries,
  describeEntryProblem,
  requireRunnableEntries,
  describeGroups,
  groupsUsingSuites
};
