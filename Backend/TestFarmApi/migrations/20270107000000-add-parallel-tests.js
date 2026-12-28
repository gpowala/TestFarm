'use strict';

// Several tests of one run on one host at the same time (see parallel-tests.js).
//
//   Hosts.MaxParallelTests   how many tests the host may execute at once, as its agent reports when it
//                            registers; 1 for every host that exists - one test at a time, as until now.
//   Suites.Parallel          whether the tests of the suite may share a host; false for every suite that
//                            exists, so nothing starts running in parallel because of this migration.
//   TestsRuns.Parallel       what the suite said when the run was scheduled; false for every run that
//                            exists.
//
// The columns are NOT NULL with a default, so rows that exist get the value that changes nothing and code
// that knows nothing about parallel tests keeps working.
//
// Safe to run on a fresh database, where sequelize.sync() has already created the columns from the models.
const COLUMNS = [
  { table: 'Hosts', column: 'MaxParallelTests', definition: (Sequelize) => ({ type: Sequelize.INTEGER, allowNull: false, defaultValue: 1 }) },
  { table: 'Suites', column: 'Parallel', definition: (Sequelize) => ({ type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false }) },
  { table: 'TestsRuns', column: 'Parallel', definition: (Sequelize) => ({ type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false }) }
];

module.exports = {
  up: async (queryInterface, Sequelize) => {
    for (const { table, column, definition } of COLUMNS) {
      const columns = await queryInterface.describeTable(table);

      if (!columns[column]) {
        await queryInterface.addColumn(table, column, definition(Sequelize));
      }
    }
  },

  down: async (queryInterface, Sequelize) => {
    for (const { table, column } of COLUMNS) {
      const columns = await queryInterface.describeTable(table);

      if (columns[column]) {
        await queryInterface.removeColumn(table, column);
      }
    }
  }
};
