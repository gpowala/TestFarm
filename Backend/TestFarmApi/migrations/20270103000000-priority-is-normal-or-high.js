'use strict';

// The priority of a run is 'normal' or 'high'; the third one, 'low', is gone (see run-priority.js).
//
//   TestsRuns.Priority, BenchmarksRuns.Priority   'low' becomes 'normal';
//   MicroJobsQueue.Priority                       rank -1 becomes 0, so that the jobs of what was a low
//                                                 run wait their turn among the normal ones.
//
// The backend reads a leftover 'low' as normal anyway; this makes the data say what is meant.
//
// Safe to run more than once, and on a database that never had a low run. There is no way back: which
// runs were low is not kept.
const RUN_TABLES = ['TestsRuns', 'BenchmarksRuns'];
const QUEUE_TABLE = 'MicroJobsQueue';
const COLUMN = 'Priority';

module.exports = {
  up: async (queryInterface, Sequelize) => {
    for (const table of RUN_TABLES) {
      const columns = await queryInterface.describeTable(table);

      if (columns[COLUMN]) {
        await queryInterface.bulkUpdate(table, { [COLUMN]: 'normal' }, { [COLUMN]: 'low' });
      }
    }

    const queueColumns = await queryInterface.describeTable(QUEUE_TABLE);

    if (queueColumns[COLUMN]) {
      await queryInterface.bulkUpdate(QUEUE_TABLE, { [COLUMN]: 0 }, { [COLUMN]: -1 });
    }
  },

  down: async (queryInterface, Sequelize) => {
    // Nothing to undo: 'normal' is a priority the older code knows too.
  }
};
