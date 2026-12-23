'use strict';

// A tests run is no longer always "a suite":
//  - 'suite'  the run was scheduled from a suite of tests.testfarm; TestsRuns.SuiteName says which one.
//  - 'temp'   an ad-hoc list of tests picked for this run only; it has no suite, SuiteName is NULL.
//
// The kind is stored explicitly instead of being read off a NULL SuiteName: runs created by the old result
// upload endpoints have no suite either and are not ad-hoc lists.
//
// Every run that exists when this runs came from a suite (or predates the distinction), so existing rows
// are backfilled with 'suite' by the column default.
//
// The column is added only when missing: on a fresh database sequelize.sync() creates the table from the
// model (column included) before migrations run, and a plain addColumn would then fail.
module.exports = {
  up: async (queryInterface, Sequelize) => {
    const columns = await queryInterface.describeTable('TestsRuns');

    if (!columns.Kind) {
      await queryInterface.addColumn('TestsRuns', 'Kind', {
        type: Sequelize.STRING(16),
        allowNull: false,
        defaultValue: 'suite'
      });
    }
  },

  down: async (queryInterface, Sequelize) => {
    const columns = await queryInterface.describeTable('TestsRuns');

    if (columns.Kind) {
      await queryInterface.removeColumn('TestsRuns', 'Kind');
    }
  }
};
