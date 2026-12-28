'use strict';

// The failure hash of a test result: one value for "what went wrong", so that results that failed in the
// same way can be recognised in the history of a test (see failure-hash.js).
//
//   TestsResults.FailureHash        the hash; NULL for a result that did not fail.
//   TestsResultsDiffs.ReportHash    the hash of a comparison's report, taken when the report is uploaded;
//                                   the failure hash of a result is made of these.
//
// Results that exist keep NULL in both: their hash is not computed afterwards (it would mean unpacking
// every stored report). They show without a hash in the history.
//
// Safe to run on a fresh database, where sequelize.sync() has already created the columns from the models.
const COLUMNS = [
  { table: 'TestsResults', column: 'FailureHash' },
  { table: 'TestsResultsDiffs', column: 'ReportHash' }
];

module.exports = {
  up: async (queryInterface, Sequelize) => {
    for (const { table, column } of COLUMNS) {
      const columns = await queryInterface.describeTable(table);

      if (!columns[column]) {
        await queryInterface.addColumn(table, column, { type: Sequelize.STRING(64), allowNull: true });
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
