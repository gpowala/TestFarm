'use strict';

// A tests run and a benchmarks run have a priority: normal or high.
//
//   TestsRuns.Priority, BenchmarksRuns.Priority   the word; 'normal' for every run that exists.
//   MicroJobsQueue.Priority                       the rank of the run's priority (0 normal, 1 high) on each
//                                                 of its jobs; 0 for every job that is in the queue now.
//                                                 The next job of a grid is the one with the highest rank,
//                                                 the oldest first within a rank.
//
// The run keeps a word and the job a number so that the queue can be ordered by rank without a join, and
// so that a further level would need no change to the columns. The values themselves are not constrained
// here: run-priority.js decides which ones are accepted.
//
// The columns are NOT NULL with a default, so rows that exist get the normal priority and code that knows
// nothing about priorities keeps working.
//
// Safe to run on a fresh database, where sequelize.sync() has already created the columns from the models.
const RUN_TABLES = ['TestsRuns', 'BenchmarksRuns'];
const QUEUE_TABLE = 'MicroJobsQueue';
const COLUMN = 'Priority';

module.exports = {
  up: async (queryInterface, Sequelize) => {
    for (const table of RUN_TABLES) {
      const columns = await queryInterface.describeTable(table);

      if (!columns[COLUMN]) {
        await queryInterface.addColumn(table, COLUMN, {
          type: Sequelize.STRING(16),
          allowNull: false,
          defaultValue: 'normal'
        });
      }
    }

    const queueColumns = await queryInterface.describeTable(QUEUE_TABLE);

    if (!queueColumns[COLUMN]) {
      await queryInterface.addColumn(QUEUE_TABLE, COLUMN, {
        type: Sequelize.INTEGER,
        allowNull: false,
        defaultValue: 0
      });
    }
  },

  down: async (queryInterface, Sequelize) => {
    for (const table of [...RUN_TABLES, QUEUE_TABLE]) {
      const columns = await queryInterface.describeTable(table);

      if (columns[COLUMN]) {
        await queryInterface.removeColumn(table, COLUMN);
      }
    }
  }
};
