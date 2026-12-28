'use strict';

// A benchmark used to be identified by repository + SUITE + path + NAME, so the same benchmark.testfarm had
// one Benchmarks row per suite it was scheduled with (and another one each time it was renamed), each with
// its own history. From now on a benchmark is identified by RepositoryName + Path, as a test is. See
// benchmarks-identity.js.
//
// This migration brings existing data to that rule and then makes the database enforce it:
//   1. rows that are the same benchmark are merged into the OLDEST of them: results move to it, it takes
//      the name and owner of the NEWEST row (the latest benchmark.testfarm that was seen), and the other
//      rows are deleted;
//   2. a unique index is created;
//   3. BenchmarksRuns gets SuiteId: the suite a run was scheduled with, when that suite is defined in the
//      web (Suites, kind 'benchmarks'); NULL for a suite that still lives in benchmarks.testfarm. No
//      foreign key on purpose, as for TestsRuns.SuiteId.
// Rows without a repository or a path are left alone.
//
// "The same" is decided by the database (DENSE_RANK over the columns), so it follows the collation of the
// columns - exactly what the unique index will enforce afterwards.
//
// Everything runs in one transaction. It is safe to run on a fresh database (nothing to merge) and to run
// again (nothing to merge, index and column exist).
//
// THE MERGE CAN NOT BE UNDONE: which suite a merged row came from is not kept. `down` only removes the
// index and the column. Back up the database before running this.

const UNIQUE_INDEX = 'UX_Benchmarks_RepositoryName_Path';

// Scratch table: one row per Benchmarks row that is merged away, pointing at the row that stays.
const MERGE_TABLE = 'BenchmarksIdentityMerge';

const INSERT_BATCH = 500;

module.exports = {
  up: async (queryInterface, Sequelize) => {
    const { Op, QueryTypes } = Sequelize;
    const sequelize = queryInterface.sequelize;

    await sequelize.transaction(async (transaction) => {
      const select = (sql) => sequelize.query(sql, { type: QueryTypes.SELECT, transaction });
      const run = (sql, replacements) => sequelize.query(sql, { transaction, replacements });

      const rows = await select(
        'SELECT Id, Name, Owner, DENSE_RANK() OVER (ORDER BY RepositoryName, Path) AS GroupNo ' +
        'FROM Benchmarks WHERE RepositoryName IS NOT NULL AND Path IS NOT NULL');

      // Rows of one group are the same benchmark.
      const groups = new Map();
      for (const row of rows) {
        const key = String(row.GroupNo);
        if (!groups.has(key)) {
          groups.set(key, []);
        }
        groups.get(key).push(row);
      }

      const mapping = [];
      const merged = [];
      for (const group of groups.values()) {
        if (group.length < 2) {
          continue;
        }
        group.sort((a, b) => Number(a.Id) - Number(b.Id));
        const survivor = group[0];
        for (const duplicate of group.slice(1)) {
          mapping.push({ DuplicateId: Number(duplicate.Id), SurvivorId: Number(survivor.Id) });
        }
        merged.push({ survivor, newest: group[group.length - 1] });
      }

      if (mapping.length > 0) {
        await queryInterface.createTable(MERGE_TABLE, {
          DuplicateId: { type: Sequelize.INTEGER, allowNull: false, primaryKey: true },
          SurvivorId: { type: Sequelize.INTEGER, allowNull: false }
        }, { transaction });

        for (let i = 0; i < mapping.length; i += INSERT_BATCH) {
          await queryInterface.bulkInsert(MERGE_TABLE, mapping.slice(i, i + INSERT_BATCH), { transaction });
        }

        await run(`UPDATE BenchmarksResults SET BenchmarkId = (SELECT m.SurvivorId FROM ${MERGE_TABLE} m WHERE m.DuplicateId = BenchmarksResults.BenchmarkId) WHERE BenchmarkId IN (SELECT DuplicateId FROM ${MERGE_TABLE})`);
        await run(`DELETE FROM Benchmarks WHERE Id IN (SELECT DuplicateId FROM ${MERGE_TABLE})`);

        await queryInterface.dropTable(MERGE_TABLE, { transaction });

        for (const { survivor, newest } of merged) {
          if (survivor.Name !== newest.Name || survivor.Owner !== newest.Owner) {
            await run('UPDATE Benchmarks SET Name = :name, Owner = :owner WHERE Id = :id',
              { name: newest.Name, owner: newest.Owner, id: Number(survivor.Id) });
          }
        }
      }

      // From here on the database refuses a second row for the same benchmark.
      const existingIndexes = (await queryInterface.showIndex('Benchmarks', { transaction })).map(index => index.name);

      if (!existingIndexes.includes(UNIQUE_INDEX)) {
        await queryInterface.addIndex('Benchmarks', {
          name: UNIQUE_INDEX,
          unique: true,
          fields: ['RepositoryName', 'Path'],
          where: { RepositoryName: { [Op.ne]: null }, Path: { [Op.ne]: null } },
          transaction
        });
      }

      const runColumns = await queryInterface.describeTable('BenchmarksRuns', { transaction });

      if (!runColumns.SuiteId) {
        await queryInterface.addColumn('BenchmarksRuns', 'SuiteId', { type: Sequelize.INTEGER, allowNull: true }, { transaction });
      }

      console.log(`Benchmarks identified across suites: merged ${mapping.length} duplicate benchmark row(s) into ${merged.length} benchmark(s).`);
    });
  },

  down: async (queryInterface, Sequelize) => {
    // Only the index and the column: the merged rows can not be told apart again.
    const runColumns = await queryInterface.describeTable('BenchmarksRuns');

    if (runColumns.SuiteId) {
      await queryInterface.removeColumn('BenchmarksRuns', 'SuiteId');
    }

    const existingIndexes = (await queryInterface.showIndex('Benchmarks')).map(index => index.name);

    if (existingIndexes.includes(UNIQUE_INDEX)) {
      await queryInterface.removeIndex('Benchmarks', UNIQUE_INDEX);
    }
  }
};
