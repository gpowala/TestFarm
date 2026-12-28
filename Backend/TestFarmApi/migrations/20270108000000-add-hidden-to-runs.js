'use strict';

// A tests run, a benchmarks run and a group run can be hidden from the lists of runs (see
// runs-visibility.js).
//
//   TestsRuns.Hidden, BenchmarksRuns.Hidden, GroupRuns.Hidden   false for every run that exists: nothing
//                                                               disappears because of this migration.
//
// The column is NOT NULL with a default, so code that knows nothing about hidden runs keeps working.
//
// Safe to run on a fresh database, where sequelize.sync() has already created the columns from the models.
const TABLES = ['TestsRuns', 'BenchmarksRuns', 'GroupRuns'];
const COLUMN = 'Hidden';

module.exports = {
  up: async (queryInterface, Sequelize) => {
    for (const table of TABLES) {
      const columns = await queryInterface.describeTable(table);

      if (!columns[COLUMN]) {
        await queryInterface.addColumn(table, COLUMN, {
          type: Sequelize.BOOLEAN,
          allowNull: false,
          defaultValue: false
        });
      }
    }
  },

  down: async (queryInterface, Sequelize) => {
    for (const table of TABLES) {
      const columns = await queryInterface.describeTable(table);

      if (columns[COLUMN]) {
        await queryInterface.removeColumn(table, COLUMN);
      }
    }
  }
};
