'use strict';

// Client-server runs (experimental; see run-preparations.js): servers are installed on the hosts of one
// grid, clients on the hosts of another, and the tests start when every host has installed.
//
//   Suites.Topology                 'single' for every suite that exists: nothing becomes client-server
//                                   because of this migration.
//   TestsRuns.Topology              'single' for every run that exists.
//   TestsRuns.ServerGridName,
//   TestsRuns.ServerArtifacts       the servers' grid and builds; NULL for every run that exists.
//   Hosts.AgentFeatures             what the agent of a host says it can do; NULL until it registers again.
//   MicroJobsQueue.TargetHostname   the one host that may take a job; NULL - any host of the grid - for
//                                   every job that is in the queue now.
//   RunPreparations                 what each host of a client-server run has to install before its tests
//                                   may start.
//
// Safe to run more than once, and on a fresh database where sequelize.sync() has already created all of it.
const COLUMNS = [
  { table: 'Suites', column: 'Topology', definition: (Sequelize) => ({ type: Sequelize.STRING(16), allowNull: false, defaultValue: 'single' }) },
  { table: 'TestsRuns', column: 'Topology', definition: (Sequelize) => ({ type: Sequelize.STRING(16), allowNull: false, defaultValue: 'single' }) },
  { table: 'TestsRuns', column: 'ServerGridName', definition: (Sequelize) => ({ type: Sequelize.STRING, allowNull: true }) },
  { table: 'TestsRuns', column: 'ServerArtifacts', definition: (Sequelize) => ({ type: Sequelize.TEXT, allowNull: true }) },
  { table: 'Hosts', column: 'AgentFeatures', definition: (Sequelize) => ({ type: Sequelize.STRING(200), allowNull: true }) },
  { table: 'MicroJobsQueue', column: 'TargetHostname', definition: (Sequelize) => ({ type: Sequelize.STRING, allowNull: true }) }
];

const TABLE = 'RunPreparations';
const RUN_INDEX = 'IX_RunPreparations_TestRunId';

const tablesOf = async (queryInterface) =>
  (await queryInterface.showAllTables()).map(table => (typeof table === 'string' ? table : table.tableName));

module.exports = {
  up: async (queryInterface, Sequelize) => {
    for (const { table, column, definition } of COLUMNS) {
      const columns = await queryInterface.describeTable(table);

      if (!columns[column]) {
        await queryInterface.addColumn(table, column, definition(Sequelize));
      }
    }

    if (!(await tablesOf(queryInterface)).includes(TABLE)) {
      await queryInterface.createTable(TABLE, {
        Id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        TestRunId: {
          type: Sequelize.INTEGER, allowNull: false,
          references: { model: 'TestsRuns', key: 'Id' }, onDelete: 'CASCADE'
        },
        Role: { type: Sequelize.STRING(16), allowNull: false },
        Hostname: { type: Sequelize.STRING, allowNull: false },
        GridName: { type: Sequelize.STRING, allowNull: false },
        Status: { type: Sequelize.STRING(16), allowNull: false },
        StatusReason: { type: Sequelize.STRING(1000), allowNull: true },
        CreationTimestamp: { type: Sequelize.DATE, allowNull: false },
        StartTimestamp: { type: Sequelize.DATE, allowNull: true },
        EndTimestamp: { type: Sequelize.DATE, allowNull: true }
      });
    }

    const indexes = (await queryInterface.showIndex(TABLE)).map(index => index.name);

    if (!indexes.includes(RUN_INDEX)) {
      await queryInterface.addIndex(TABLE, { name: RUN_INDEX, fields: ['TestRunId'] });
    }
  },

  down: async (queryInterface, Sequelize) => {
    if ((await tablesOf(queryInterface)).includes(TABLE)) {
      await queryInterface.dropTable(TABLE);
    }

    for (const { table, column } of COLUMNS) {
      const columns = await queryInterface.describeTable(table);

      if (columns[column]) {
        await queryInterface.removeColumn(table, column);
      }
    }
  }
};
