'use strict';

// Suites defined in the web instead of in tests.testfarm.
//
//   Suites: one row per suite.
//     RepositoryName      the repository whose tests (or benchmarks) the suite selects.
//     Kind                'tests' or 'benchmarks'; the two are never mixed in one suite.
//     Name                what a run is scheduled with (SuiteName); unique per repository and kind.
//     Description         free text.
//     Rules               the rules that select the suite's tests, as JSON (see suite-rules.js):
//                         ALL, PATH+ <path>, PATH- <path>, TAG+ <tag>, TAG- <tag>.
//     IsDeleted           a deleted suite is hidden, not removed: runs that were made with it keep
//                         pointing at it.
//     CreatedBy/-Timestamp, UpdatedBy/-Timestamp   who and when.
//
//   TestsRuns.SuiteId: the suite a run was scheduled with; NULL for a TEMP run and for a suite that still
//   lives in tests.testfarm. The run's SuiteName stays the name the suite had at that moment. No foreign
//   key on purpose, as for SourceTestsRunId.
//
// The name is unique among suites that are NOT deleted (a filtered unique index), so the name of a deleted
// suite can be used again.
//
// Safe to run on a fresh database, where sequelize.sync() has already created the table from the model:
// the table, the index and the column are created only when missing.
const TABLE = 'Suites';
const UNIQUE_INDEX = 'UX_Suites_RepositoryName_Kind_Name';

module.exports = {
  up: async (queryInterface, Sequelize) => {
    const tables = (await queryInterface.showAllTables()).map(table => (typeof table === 'string' ? table : table.tableName));

    if (!tables.includes(TABLE)) {
      await queryInterface.createTable(TABLE, {
        Id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        RepositoryName: { type: Sequelize.STRING, allowNull: false },
        Kind: { type: Sequelize.STRING(16), allowNull: false, defaultValue: 'tests' },
        Name: { type: Sequelize.STRING(100), allowNull: false },
        Description: { type: Sequelize.STRING(1000), allowNull: true },
        Rules: { type: Sequelize.TEXT, allowNull: false },
        IsDeleted: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
        CreatedBy: { type: Sequelize.STRING, allowNull: true },
        CreationTimestamp: { type: Sequelize.DATE, allowNull: false },
        UpdatedBy: { type: Sequelize.STRING, allowNull: true },
        UpdateTimestamp: { type: Sequelize.DATE, allowNull: false }
      });
    }

    const indexes = (await queryInterface.showIndex(TABLE)).map(index => index.name);

    if (!indexes.includes(UNIQUE_INDEX)) {
      await queryInterface.addIndex(TABLE, {
        name: UNIQUE_INDEX,
        unique: true,
        fields: ['RepositoryName', 'Kind', 'Name'],
        where: { IsDeleted: false }
      });
    }

    const runColumns = await queryInterface.describeTable('TestsRuns');

    if (!runColumns.SuiteId) {
      await queryInterface.addColumn('TestsRuns', 'SuiteId', {
        type: Sequelize.INTEGER,
        allowNull: true
      });
    }
  },

  down: async (queryInterface, Sequelize) => {
    const runColumns = await queryInterface.describeTable('TestsRuns');

    if (runColumns.SuiteId) {
      await queryInterface.removeColumn('TestsRuns', 'SuiteId');
    }

    const tables = (await queryInterface.showAllTables()).map(table => (typeof table === 'string' ? table : table.tableName));

    if (tables.includes(TABLE)) {
      await queryInterface.dropTable(TABLE);
    }
  }
};
