'use strict';

// Notes people write in the web on an artifact, a test or a test result (see notes.js).
//
//   Notes: one row per VERSION of a note. Rows are only ever added.
//     SubjectType        'artifact', 'test' or 'test-result';
//     SubjectId          the id of that artifact, test or test result. Not a foreign key: it points at
//                        three tables.
//     Text               the note; empty for a version that cleared it.
//     CreatedBy          user name of whoever wrote this version.
//     CreationTimestamp  when.
//
// The note of a subject is its row with the highest Id; the rest is its history. The index serves both
// "the newest version of each of these subjects" and "every version of this one".
//
// Safe to run on a fresh database, where sequelize.sync() has already created the table from the model:
// the table and the index are created only when missing.
const TABLE = 'Notes';
const SUBJECT_INDEX = 'IX_Notes_Subject';

module.exports = {
  up: async (queryInterface, Sequelize) => {
    const tables = (await queryInterface.showAllTables()).map(table => (typeof table === 'string' ? table : table.tableName));

    if (!tables.includes(TABLE)) {
      await queryInterface.createTable(TABLE, {
        Id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        SubjectType: { type: Sequelize.STRING(20), allowNull: false },
        SubjectId: { type: Sequelize.INTEGER, allowNull: false },
        Text: { type: Sequelize.TEXT, allowNull: false },
        CreatedBy: { type: Sequelize.STRING, allowNull: true },
        CreationTimestamp: { type: Sequelize.DATE, allowNull: false }
      });
    }

    const indexes = (await queryInterface.showIndex(TABLE)).map(index => index.name);

    if (!indexes.includes(SUBJECT_INDEX)) {
      await queryInterface.addIndex(TABLE, { name: SUBJECT_INDEX, fields: ['SubjectType', 'SubjectId', 'Id'] });
    }
  },

  down: async (queryInterface, Sequelize) => {
    const tables = (await queryInterface.showAllTables()).map(table => (typeof table === 'string' ? table : table.tableName));

    if (tables.includes(TABLE)) {
      await queryInterface.dropTable(TABLE);
    }
  }
};
