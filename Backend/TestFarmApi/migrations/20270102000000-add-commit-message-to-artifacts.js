'use strict';

// An artifact carries the message of the commit it was built from.
//
//   Artifacts.CommitMessage: what whoever registers the build (POST /artifact) says the last commit of
//   Revision was about; NULL for artifacts registered before this, or without it.
//
// Safe to run on a fresh database, where sequelize.sync() has already created the column from the model.
const TABLE = 'Artifacts';
const COLUMN = 'CommitMessage';

module.exports = {
  up: async (queryInterface, Sequelize) => {
    const columns = await queryInterface.describeTable(TABLE);

    if (!columns[COLUMN]) {
      await queryInterface.addColumn(TABLE, COLUMN, {
        type: Sequelize.TEXT,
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
