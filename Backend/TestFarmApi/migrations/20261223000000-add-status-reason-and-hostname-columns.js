'use strict';

// Every test must end with a status that explains itself, and a test must not be lost with its agent:
//  - TestsResults.StatusReason    one-line explanation of the status, shown on hover in the results page
//                                 ("Test path does not exist", "Pre-step 2 of 3 failed (exit code 1)").
//                                 NULL for results that need none and for results from before this migration.
//  - MicroJobsQueue.Hostname      host that reserved the job. Lets the backend give the job back to the
//                                 queue, or close its test, when that host's agent restarts.
//  - TestsResults.Hostname        host that executed the test; kept after the job row is gone.
//
// Each column is added only when missing: on a fresh database sequelize.sync() creates the tables from the
// models (columns included) before migrations run, and a plain addColumn would then fail.
const COLUMNS = [
  { table: 'TestsResults', column: 'StatusReason', length: 1000 },
  { table: 'TestsResults', column: 'Hostname', length: 255 },
  { table: 'MicroJobsQueue', column: 'Hostname', length: 255 }
];

module.exports = {
  up: async (queryInterface, Sequelize) => {
    for (const { table, column, length } of COLUMNS) {
      const columns = await queryInterface.describeTable(table);

      if (!columns[column]) {
        await queryInterface.addColumn(table, column, {
          type: Sequelize.STRING(length),
          allowNull: true
        });
      }
    }
  },

  down: async (queryInterface, Sequelize) => {
    for (const { table, column } of [...COLUMNS].reverse()) {
      const columns = await queryInterface.describeTable(table);

      if (columns[column]) {
        await queryInterface.removeColumn(table, column);
      }
    }
  }
};
