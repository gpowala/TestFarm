'use strict';

// Work item trackers as plugins, and the work items tests are linked to (see work-item-plugins.js and
// work-items.js).
//
//   PluginSettings: what is configured for a plugin, one row per plugin.
//     PluginId         the id the plugin gives itself ("azure-devops"); unique.
//     Kind             what the plugin is for; 'work-items'.
//     Enabled          switched on or off.
//     Settings         { <key>: <value> } as JSON; secrets are sealed (see secret-box.js).
//     UpdatedBy, UpdateTimestamp
//
//   TestWorkItems: one row per work item linked to a test.
//     TestId           the test (Tests.Id).
//     PluginId         the plugin of the tracker the item lives in.
//     ItemKey          the item as its tracker names it.
//     Title            the title the item had when it was last looked up.
//     CreatedBy, CreationTimestamp
//
// A test is linked to an item at most once - enforced by a unique index, which also serves "the work
// items of these tests".
//
// Safe to run on a fresh database, where sequelize.sync() has already created the tables from the models:
// each table and each index is created only when missing.
const SETTINGS_TABLE = 'PluginSettings';
const SETTINGS_INDEX = 'UX_PluginSettings_PluginId';
const LINKS_TABLE = 'TestWorkItems';
const LINKS_INDEX = 'UX_TestWorkItems_TestId_PluginId_ItemKey';

const tableNames = async (queryInterface) =>
  (await queryInterface.showAllTables()).map(table => (typeof table === 'string' ? table : table.tableName));

// A unique column that sequelize.sync() created has an index of its own, under a name the dialect chose.
const hasUniqueIndexOn = (indexes, column) => indexes.some(index =>
  index.unique && index.fields && index.fields.length === 1 && (index.fields[0].attribute || index.fields[0].name) === column);

module.exports = {
  up: async (queryInterface, Sequelize) => {
    const tables = await tableNames(queryInterface);

    if (!tables.includes(SETTINGS_TABLE)) {
      await queryInterface.createTable(SETTINGS_TABLE, {
        Id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        PluginId: { type: Sequelize.STRING(40), allowNull: false },
        Kind: { type: Sequelize.STRING(20), allowNull: false },
        Enabled: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
        Settings: { type: Sequelize.TEXT, allowNull: true },
        UpdatedBy: { type: Sequelize.STRING, allowNull: true },
        UpdateTimestamp: { type: Sequelize.DATE, allowNull: false }
      });
    }

    const settingsIndexes = await queryInterface.showIndex(SETTINGS_TABLE);

    if (!settingsIndexes.some(index => index.name === SETTINGS_INDEX) && !hasUniqueIndexOn(settingsIndexes, 'PluginId')) {
      await queryInterface.addIndex(SETTINGS_TABLE, { name: SETTINGS_INDEX, unique: true, fields: ['PluginId'] });
    }

    if (!tables.includes(LINKS_TABLE)) {
      await queryInterface.createTable(LINKS_TABLE, {
        Id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        TestId: { type: Sequelize.INTEGER, allowNull: false, references: { model: 'Tests', key: 'Id' }, onDelete: 'CASCADE' },
        PluginId: { type: Sequelize.STRING(40), allowNull: false },
        ItemKey: { type: Sequelize.STRING(100), allowNull: false },
        Title: { type: Sequelize.STRING(400), allowNull: true },
        CreatedBy: { type: Sequelize.STRING, allowNull: true },
        CreationTimestamp: { type: Sequelize.DATE, allowNull: false }
      });
    }

    const linksIndexes = (await queryInterface.showIndex(LINKS_TABLE)).map(index => index.name);

    if (!linksIndexes.includes(LINKS_INDEX)) {
      await queryInterface.addIndex(LINKS_TABLE, { name: LINKS_INDEX, unique: true, fields: ['TestId', 'PluginId', 'ItemKey'] });
    }
  },

  down: async (queryInterface, Sequelize) => {
    const tables = await tableNames(queryInterface);

    for (const table of [LINKS_TABLE, SETTINGS_TABLE]) {
      if (tables.includes(table)) {
        await queryInterface.dropTable(table);
      }
    }
  }
};
