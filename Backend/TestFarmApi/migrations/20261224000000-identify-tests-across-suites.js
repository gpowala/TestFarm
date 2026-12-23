'use strict';

// A test used to be identified by repository + SUITE + path + NAME, so the same test.testfarm had one Tests
// row per suite it was scheduled with (and another one each time it was renamed), each with its own
// history. From now on:
//   - a test is identified by RepositoryName + Path;
//   - a child test (ParentTestId set) by ParentTestId + Name.
// See tests-identity.js.
//
// This migration brings existing data to that rule and then makes the database enforce it:
//   1. rows that are the same test are merged into the OLDEST of them: results and child tests move to it,
//      it takes the name, owner and type of the NEWEST row (the latest test.testfarm that was seen), and
//      the other rows are deleted;
//   2. merging parents can leave one parent with several children of the same name - those are merged
//      the same way;
//   3. two unique indexes are created.
// Rows without a repository or a path (results uploaded by the old behave/specflow endpoints) are not
// tests of a repository and are left alone.
//
// "The same" is decided by the database (DENSE_RANK over the columns), so it follows the collation of the
// columns - exactly what the unique indexes will enforce afterwards.
//
// Everything runs in one transaction. It is safe to run on a fresh database (nothing to merge, indexes
// are created) and to run again (nothing to merge, indexes exist).
//
// THE MERGE CAN NOT BE UNDONE: which suite a merged row came from is not kept. `down` only removes the
// indexes. Back up the database before running this.

const TOP_LEVEL_INDEX = 'UX_Tests_RepositoryName_Path';
const CHILD_INDEX = 'UX_Tests_ParentTestId_Name';

// Scratch table: one row per Tests row that is merged away, pointing at the row that stays.
const MERGE_TABLE = 'TestsIdentityMerge';

const INSERT_BATCH = 500;

// Rows of one group are the same test. Returns the rows to merge away with the row each goes into, and
// for every group with duplicates the row that stays together with the newest row of the group.
function planMerge(rows) {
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
    const newest = group[group.length - 1];

    for (const duplicate of group.slice(1)) {
      mapping.push({ DuplicateId: Number(duplicate.Id), SurvivorId: Number(survivor.Id) });
    }
    merged.push({ survivor, newest });
  }

  return { mapping, merged };
}

module.exports = {
  up: async (queryInterface, Sequelize) => {
    const { Op, QueryTypes } = Sequelize;
    const sequelize = queryInterface.sequelize;

    await sequelize.transaction(async (transaction) => {
      const select = (sql) => sequelize.query(sql, { type: QueryTypes.SELECT, transaction });
      const run = (sql, replacements) => sequelize.query(sql, { transaction, replacements });

      await queryInterface.createTable(MERGE_TABLE, {
        DuplicateId: { type: Sequelize.INTEGER, allowNull: false, primaryKey: true },
        SurvivorId: { type: Sequelize.INTEGER, allowNull: false }
      }, { transaction });

      // Moves everything that points at a merged-away row to the row that stays, then deletes the former.
      const applyMerge = async (mapping) => {
        for (let i = 0; i < mapping.length; i += INSERT_BATCH) {
          await queryInterface.bulkInsert(MERGE_TABLE, mapping.slice(i, i + INSERT_BATCH), { transaction });
        }

        await run(`UPDATE TestsResults SET TestId = (SELECT m.SurvivorId FROM ${MERGE_TABLE} m WHERE m.DuplicateId = TestsResults.TestId) WHERE TestId IN (SELECT DuplicateId FROM ${MERGE_TABLE})`);
        await run(`UPDATE Tests SET ParentTestId = (SELECT m.SurvivorId FROM ${MERGE_TABLE} m WHERE m.DuplicateId = Tests.ParentTestId) WHERE ParentTestId IN (SELECT DuplicateId FROM ${MERGE_TABLE})`);
        await run(`DELETE FROM Tests WHERE Id IN (SELECT DuplicateId FROM ${MERGE_TABLE})`);
        await run(`DELETE FROM ${MERGE_TABLE}`);
      };

      // 1. Tests of a repository: one row per RepositoryName + Path.
      const topLevelRows = await select(
        'SELECT Id, Name, Owner, Type, DENSE_RANK() OVER (ORDER BY RepositoryName, Path) AS GroupNo ' +
        'FROM Tests WHERE ParentTestId IS NULL AND RepositoryName IS NOT NULL AND Path IS NOT NULL');

      const topLevel = planMerge(topLevelRows);

      if (topLevel.mapping.length > 0) {
        await applyMerge(topLevel.mapping);

        for (const { survivor, newest } of topLevel.merged) {
          if (survivor.Name !== newest.Name || survivor.Owner !== newest.Owner || survivor.Type !== newest.Type) {
            await run('UPDATE Tests SET Name = :name, Owner = :owner, Type = :type WHERE Id = :id',
              { name: newest.Name, owner: newest.Owner, type: newest.Type, id: Number(survivor.Id) });
          }
        }
      }

      // 2. Child tests: one row per ParentTestId + Name. Repeated because merging children moves their own
      //    children (if a runner ever nests them) under one parent, which can pair those up in turn.
      let mergedChildren = 0;
      for (let pass = 0; pass < 20; pass++) {
        const childRows = await select(
          'SELECT Id, DENSE_RANK() OVER (ORDER BY ParentTestId, Name) AS GroupNo FROM Tests WHERE ParentTestId IS NOT NULL');

        const children = planMerge(childRows);
        if (children.mapping.length === 0) {
          break;
        }

        await applyMerge(children.mapping);
        mergedChildren += children.mapping.length;
      }

      await queryInterface.dropTable(MERGE_TABLE, { transaction });

      // 3. From here on the database refuses a second row for the same test.
      const existingIndexes = (await queryInterface.showIndex('Tests', { transaction })).map(index => index.name);

      if (!existingIndexes.includes(TOP_LEVEL_INDEX)) {
        await queryInterface.addIndex('Tests', {
          name: TOP_LEVEL_INDEX,
          unique: true,
          fields: ['RepositoryName', 'Path'],
          where: { ParentTestId: null, RepositoryName: { [Op.ne]: null }, Path: { [Op.ne]: null } },
          transaction
        });
      }

      if (!existingIndexes.includes(CHILD_INDEX)) {
        await queryInterface.addIndex('Tests', {
          name: CHILD_INDEX,
          unique: true,
          fields: ['ParentTestId', 'Name'],
          where: { ParentTestId: { [Op.ne]: null } },
          transaction
        });
      }

      console.log(`Tests identified across suites: merged ${topLevel.mapping.length} duplicate test row(s) into ${topLevel.merged.length} test(s) and ${mergedChildren} duplicate child test row(s).`);
    });
  },

  down: async (queryInterface, Sequelize) => {
    // Only the indexes: the merged rows can not be told apart again.
    const existingIndexes = (await queryInterface.showIndex('Tests')).map(index => index.name);

    for (const name of [CHILD_INDEX, TOP_LEVEL_INDEX]) {
      if (existingIndexes.includes(name)) {
        await queryInterface.removeIndex('Tests', name);
      }
    }
  }
};
