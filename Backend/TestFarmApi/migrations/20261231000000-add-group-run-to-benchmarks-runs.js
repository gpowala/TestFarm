'use strict';

// A group can run benchmarks suites as well as tests suites.
//
//   BenchmarksRuns.GroupRunId: the group run a benchmarks run is part of; NULL for a run scheduled on its
//   own. Not a foreign key, like TestsRuns.GroupRunId.
//
// Safe to run on a fresh database, where sequelize.sync() has already created the column from the model.
const TABLE = 'BenchmarksRuns';
const COLUMN = 'GroupRunId';

module.exports = {
  up: async (queryInterface, Sequelize) => {
    const columns = await queryInterface.describeTable(TABLE);

    if (!columns[COLUMN]) {
      await queryInterface.addColumn(TABLE, COLUMN, {
        type: Sequelize.INTEGER,
        allowNull: true
      });
    }
  },

  down: async (queryInterface, Sequelize) => {
    const columns = await queryInterface.describeTable(TABLE);

    if (columns[COLUMN]) {
      await queryInterface.removeColumn(TABLE, COLUMN);
    }
  }
};
