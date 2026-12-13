'use strict';

// Tests can be scheduled from any branch of the tests repository:
//  - Branch   is the branch the run was scheduled for. Runs created before this migration all came from
//             the default branch, so existing rows are backfilled with 'main' by the column default.
//  - Revision is the commit the branch pointed at when the run was scheduled. Executors check out exactly
//             this commit, so every test of a run executes on the same sources. It stays NULL for runs
//             created before this migration - the commit they ran on was never recorded.
//
// Each column is added only when missing: on a fresh database sequelize.sync() creates the table from the
// model (columns included) before migrations run, and a plain addColumn would then fail.
module.exports = {
  up: async (queryInterface, Sequelize) => {
    const columns = await queryInterface.describeTable('TestsRuns');

    if (!columns.Branch) {
      await queryInterface.addColumn('TestsRuns', 'Branch', {
        type: Sequelize.STRING,
        allowNull: false,
        defaultValue: 'main'
      });
    }

    if (!columns.Revision) {
      await queryInterface.addColumn('TestsRuns', 'Revision', {
        type: Sequelize.STRING(40),
        allowNull: true
      });
    }
  },

  down: async (queryInterface, Sequelize) => {
    const columns = await queryInterface.describeTable('TestsRuns');

    if (columns.Revision) {
      await queryInterface.removeColumn('TestsRuns', 'Revision');
    }

    if (columns.Branch) {
      await queryInterface.removeColumn('TestsRuns', 'Branch');
    }
  }
};
