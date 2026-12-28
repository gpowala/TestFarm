'use strict';

// Groups: several suites that are run together, each on the grid that executes it.
//
//   Groups: one row per group.
//     Name                unique among groups that are not deleted.
//     Description         free text.
//     Entries             what the group runs, as JSON: [{ SuiteId, GridName }]. A grid is referenced by
//                         name - its row is removed when its last host unregisters.
//     IsDeleted           a deleted group is hidden, not removed: its runs keep pointing at it.
//     CreatedBy/-Timestamp, UpdatedBy/-Timestamp   who and when.
//
//   GroupRuns: one row per run of a group - what ties the runs of its suites together.
//     GroupId, GroupName  the group, and the name it had at that moment. No foreign key on purpose.
//     Name                what the group run is listed under.
//     Artifacts           ids of the builds every run of the group run installs, as JSON.
//     TeamsNotificationUrl  told once, when the last run has finished.
//     OverallStatus       queued, running, passed, failed or canceled - derived from the runs.
//     OverallCreationTimestamp, OverallEndTimestamp
//
//   TestsRuns.GroupRunId: the group run a run is part of; NULL for a run scheduled on its own.
//
// Safe to run on a fresh database, where sequelize.sync() has already created the tables from the models:
// tables, index and column are created only when missing.
const GROUPS = 'Groups';
const GROUP_RUNS = 'GroupRuns';
const UNIQUE_INDEX = 'UX_Groups_Name';

module.exports = {
  up: async (queryInterface, Sequelize) => {
    const tables = (await queryInterface.showAllTables()).map(table => (typeof table === 'string' ? table : table.tableName));

    if (!tables.includes(GROUPS)) {
      await queryInterface.createTable(GROUPS, {
        Id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        Name: { type: Sequelize.STRING(100), allowNull: false },
        Description: { type: Sequelize.STRING(1000), allowNull: true },
        Entries: { type: Sequelize.TEXT, allowNull: false },
        IsDeleted: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
        CreatedBy: { type: Sequelize.STRING, allowNull: true },
        CreationTimestamp: { type: Sequelize.DATE, allowNull: false },
        UpdatedBy: { type: Sequelize.STRING, allowNull: true },
        UpdateTimestamp: { type: Sequelize.DATE, allowNull: false }
      });
    }

    const indexes = (await queryInterface.showIndex(GROUPS)).map(index => index.name);

    if (!indexes.includes(UNIQUE_INDEX)) {
      await queryInterface.addIndex(GROUPS, {
        name: UNIQUE_INDEX,
        unique: true,
        fields: ['Name'],
        where: { IsDeleted: false }
      });
    }

    if (!tables.includes(GROUP_RUNS)) {
      await queryInterface.createTable(GROUP_RUNS, {
        Id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        GroupId: { type: Sequelize.INTEGER, allowNull: true },
        GroupName: { type: Sequelize.STRING(100), allowNull: false },
        Name: { type: Sequelize.STRING, allowNull: false },
        Artifacts: { type: Sequelize.TEXT, allowNull: true },
        TeamsNotificationUrl: { type: Sequelize.STRING(1000), allowNull: true },
        OverallStatus: { type: Sequelize.STRING, allowNull: false },
        OverallCreationTimestamp: { type: Sequelize.DATE, allowNull: false },
        OverallEndTimestamp: { type: Sequelize.DATE, allowNull: true }
      });
    }

    const runColumns = await queryInterface.describeTable('TestsRuns');

    if (!runColumns.GroupRunId) {
      await queryInterface.addColumn('TestsRuns', 'GroupRunId', {
        type: Sequelize.INTEGER,
        allowNull: true
      });
    }
  },

  down: async (queryInterface, Sequelize) => {
    const runColumns = await queryInterface.describeTable('TestsRuns');

    if (runColumns.GroupRunId) {
      await queryInterface.removeColumn('TestsRuns', 'GroupRunId');
    }

    const tables = (await queryInterface.showAllTables()).map(table => (typeof table === 'string' ? table : table.tableName));

    if (tables.includes(GROUP_RUNS)) {
      await queryInterface.dropTable(GROUP_RUNS);
    }
    if (tables.includes(GROUPS)) {
      await queryInterface.dropTable(GROUPS);
    }
  }
};
