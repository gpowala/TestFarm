// What makes two results "the same benchmark": the PATH of the benchmark in its repository.
//
// The suite a run was scheduled with is not part of it - a benchmark listed in two suites is one benchmark
// with one history - and neither is the name written in benchmark.testfarm: renaming a benchmark keeps its
// history, the row simply shows the new name. This is the rule tests follow (tests-identity.js); the
// database enforces it with a unique index (see the migration that merges the rows the old rule - suite
// and name included - had created for one benchmark). Benchmarks.SuiteName is a leftover of that rule and
// is no longer read or written.

const { UniqueConstraintError } = require('sequelize');

const { Benchmark } = require('./database');

// Returns the Benchmarks row of the benchmark at `path` of the repository, creating it when it is seen for
// the first time. `description` is what benchmark.testfarm says about it: { name, owner }; an existing row
// is brought up to date with it (benchmarks run on the default branch only, so there is no branch whose
// renames should be kept away from the name everybody sees).
async function findOrCreateBenchmark(repositoryName, path, description) {
  const where = { RepositoryName: repositoryName, Path: path };
  const values = { Name: description.name, Owner: description.owner ?? null };

  // Oldest first: on a database whose duplicates are not merged yet this is the row the merge keeps.
  let benchmark = await Benchmark.findOne({ where, order: [['Id', 'ASC']] });

  if (!benchmark) {
    try {
      return await Benchmark.create({ ...where, ...values, SuiteName: null, CreationTimestamp: new Date() });
    } catch (error) {
      // Two requests registering the same new benchmark at the same moment: the unique index lets one of
      // them create the row and the other one finds it here.
      if (!(error instanceof UniqueConstraintError)) {
        throw error;
      }
      benchmark = await Benchmark.findOne({ where, order: [['Id', 'ASC']] });
      if (!benchmark) {
        throw error;
      }
    }
  }

  if (benchmark.Name !== values.Name || (benchmark.Owner ?? null) !== values.Owner) {
    benchmark.Name = values.Name;
    benchmark.Owner = values.Owner;
    await benchmark.save();
  }

  return benchmark;
}

module.exports = {
  findOrCreateBenchmark
};
