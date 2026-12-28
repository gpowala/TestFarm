'use strict';

// Tests picked on the results page of a run can be run again. That creates a new run (kind 'temp'):
//  - TestsRuns.SourceTestsRunId   the run the tests were picked from. NULL for every run that is not a rerun.
//
// The results of the source run are never touched by a rerun; the link is what ties the two together, in
// both directions (a run's page names the run it is a rerun of, and lists its own reruns).
//
// No foreign key on purpose: deleting an old run must not be blocked by - or cascade into - its reruns.
//
// The column is added only when missing: on a fresh database sequelize.sync() creates the table from the
// model (column included) before migrations run, and a plain addColumn would then fail.
module.exports = {
  up: async (queryInterface, Sequelize) => {
    const columns = await queryInterface.describeTable('TestsRuns');

    if (!columns.SourceTestsRunId) {
      await queryInterface.addColumn('TestsRuns', 'SourceTestsRunId', {
        type: Sequelize.INTEGER,
        allowNull: true
      });
    }
  },

  down: async (queryInterface, Sequelize) => {
    const columns = await queryInterface.describeTable('TestsRuns');

    if (columns.SourceTestsRunId) {
      await queryInterface.removeColumn('TestsRuns', 'SourceTestsRunId');
    }
  }
};
