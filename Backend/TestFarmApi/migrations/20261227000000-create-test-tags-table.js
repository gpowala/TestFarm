'use strict';

// Tags people put on tests in the web ("smoke", "flaky", "slow") so that suites can select tests by them.
//
//   TestTags: one row per tag on a test.
//     TestId             the test (Tests.Id). Only tests of a repository are tagged, not child tests.
//     Tag                the tag, lower case (see tests-tags.js for what a tag may look like).
//     CreatedBy          user name of whoever added it.
//     CreationTimestamp  when.
//
// A tag belongs to the test, not to a branch: it is the same wherever the test runs.
//
// A test carries a tag at most once - enforced by a unique index, which also serves "the tags of these
// tests". The second index serves the other direction: "the tests carrying this tag".
//
// Safe to run on a fresh database, where sequelize.sync() has already created the table from the model:
// the table and each index are created only when missing.
const TABLE = 'TestTags';
const UNIQUE_INDEX = 'UX_TestTags_TestId_Tag';
const TAG_INDEX = 'IX_TestTags_Tag';

module.exports = {
  up: async (queryInterface, Sequelize) => {
    const tables = (await queryInterface.showAllTables()).map(table => (typeof table === 'string' ? table : table.tableName));

    if (!tables.includes(TABLE)) {
      await queryInterface.createTable(TABLE, {
        Id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        TestId: { type: Sequelize.INTEGER, allowNull: false, references: { model: 'Tests', key: 'Id' }, onDelete: 'CASCADE' },
        Tag: { type: Sequelize.STRING(40), allowNull: false },
        CreatedBy: { type: Sequelize.STRING, allowNull: true },
        CreationTimestamp: { type: Sequelize.DATE, allowNull: false }
      });
    }

    const indexes = (await queryInterface.showIndex(TABLE)).map(index => index.name);

    if (!indexes.includes(UNIQUE_INDEX)) {
      await queryInterface.addIndex(TABLE, { name: UNIQUE_INDEX, unique: true, fields: ['TestId', 'Tag'] });
    }

    if (!indexes.includes(TAG_INDEX)) {
      await queryInterface.addIndex(TABLE, { name: TAG_INDEX, fields: ['Tag'] });
    }
  },

  down: async (queryInterface, Sequelize) => {
    const tables = (await queryInterface.showAllTables()).map(table => (typeof table === 'string' ? table : table.tableName));

    if (tables.includes(TABLE)) {
      await queryInterface.dropTable(TABLE);
    }
  }
};
