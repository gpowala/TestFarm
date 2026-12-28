// Work items linked to tests: "this test covers story 48213".
//
// A link (TestWorkItems) says which test, which tracker (the id of a plugin, see work-item-plugins.js) and
// which item there (its key, as the plugin names it). The item itself stays where it lives: its title and
// state are asked of the tracker when somebody wants to see them, and remembered here for a few minutes.
// A link keeps the title the item had when it was last seen, so that a list can say what a link is about
// without asking the tracker for every row.
//
// A link belongs to the test, not to a branch or a run - like a tag.

const { UniqueConstraintError } = require('sequelize');

const { Test, TestWorkItem } = require('./database');
const { PluginError } = require('./plugin-error');
const { findPlugin, requirePlugin, labelOf, settingsInUse } = require('./work-item-plugins');

// Ids per query: SQL Server accepts at most 2100 parameters in one statement.
const ID_CHUNK = 1000;

const MAX_TITLE_LENGTH = 400;

// How long what a tracker said about an item is repeated without asking again.
const ITEM_CACHE_MS = 5 * 60 * 1000;
const MAX_CACHED_ITEMS = 500;

// `${pluginId}:${key}` -> { item, fetchedAt }
const itemCache = new Map();

function cacheKey(pluginId, key) {
  return `${pluginId}:${key}`;
}

function rememberItem(pluginId, key, item) {
  if (itemCache.size >= MAX_CACHED_ITEMS) {
    itemCache.delete(itemCache.keys().next().value);
  }
  itemCache.set(cacheKey(pluginId, key), { item, fetchedAt: new Date() });
}

// Forgets what trackers said, so that the next question is asked of them: after the settings of an
// integration changed.
function forgetItems() {
  itemCache.clear();
}

function cutTitle(title) {
  const text = String(title || '').trim();
  return text.length > MAX_TITLE_LENGTH ? `${text.slice(0, MAX_TITLE_LENGTH - 1)}\u2026` : text;
}

function formatLink(row) {
  const plugin = findPlugin(row.PluginId);

  return {
    Id: row.Id,
    TestId: row.TestId,
    PluginId: row.PluginId,
    // Null when the plugin of the link is no longer installed: the link is shown, but leads nowhere.
    PluginName: plugin ? plugin.name : null,
    Key: row.ItemKey,
    Label: labelOf(row.PluginId, row.ItemKey),
    Title: row.Title,
    CreatedBy: row.CreatedBy,
    CreationTimestamp: row.CreationTimestamp
  };
}

// The work items of the given tests, as a Map from test id to its links in the order they were made. A
// test without links is not in the map.
async function workItemsOfTests(testIds) {
  const linksByTestId = new Map();
  const ids = [...new Set(testIds.filter(id => id !== null && id !== undefined))];

  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const rows = await TestWorkItem.findAll({ where: { TestId: ids.slice(i, i + ID_CHUNK) }, order: [['Id', 'ASC']], raw: true });

    for (const row of rows) {
      if (!linksByTestId.has(row.TestId)) {
        linksByTestId.set(row.TestId, []);
      }
      linksByTestId.get(row.TestId).push(formatLink(row));
    }
  }

  return linksByTestId;
}

// Links a test to the item the user named. The item is looked up in the tracker first: a link to
// something that does not exist is a typo, and it is caught here rather than found out on hover.
async function linkWorkItem(testId, pluginId, reference, username) {
  const id = Number(testId);
  const test = Number.isInteger(id) && id > 0 ? await Test.findByPk(id, { attributes: ['Id'] }) : null;
  if (!test) {
    throw new PluginError('This test does not exist.', { notFound: true });
  }

  const plugin = requirePlugin(pluginId);
  const settings = await settingsInUse(plugin);
  const key = String(plugin.parseReference(reference, settings));

  const item = await plugin.getItem(key, settings);
  if (!item) {
    throw new PluginError(`${plugin.name} has no ${plugin.itemNoun || 'work item'} ${labelOf(plugin.id, key)}, or the token can not see it.`, { notFound: true });
  }
  rememberItem(plugin.id, key, item);

  let row;
  try {
    row = await TestWorkItem.create({
      TestId: test.Id,
      PluginId: plugin.id,
      ItemKey: key,
      Title: cutTitle(item.title),
      CreatedBy: username || null,
      CreationTimestamp: new Date()
    });
  } catch (error) {
    // Linked already - by this user a moment ago or by somebody else: that is the outcome wanted.
    if (!(error instanceof UniqueConstraintError)) {
      throw error;
    }
    row = await TestWorkItem.findOne({ where: { TestId: test.Id, PluginId: plugin.id, ItemKey: key } });
  }

  return { link: formatLink(row), item };
}

// Removes a link. Returns it as it was, or null when there was none.
async function unlinkWorkItem(linkId) {
  const id = Number(linkId);
  const row = Number.isInteger(id) && id > 0 ? await TestWorkItem.findByPk(id) : null;
  if (!row) {
    return null;
  }

  const link = formatLink(row);
  await row.destroy();
  return link;
}

// What the tracker says about the item of a link: { link, item, fetchedAt }. Only items that are linked
// to a test can be asked for - the backend is not a way to read the whole tracker.
async function workItemDetails(linkId) {
  const id = Number(linkId);
  const row = Number.isInteger(id) && id > 0 ? await TestWorkItem.findByPk(id) : null;
  if (!row) {
    throw new PluginError('This link no longer exists.', { notFound: true });
  }

  const plugin = findPlugin(row.PluginId);
  if (!plugin) {
    throw new PluginError(`The integration "${row.PluginId}" this link was made with is no longer installed.`, { unavailable: true });
  }

  const cached = itemCache.get(cacheKey(plugin.id, row.ItemKey));
  if (cached && Date.now() - cached.fetchedAt.getTime() < ITEM_CACHE_MS) {
    return { link: formatLink(row), item: cached.item, fetchedAt: cached.fetchedAt };
  }

  const settings = await settingsInUse(plugin);
  const item = await plugin.getItem(row.ItemKey, settings);
  if (!item) {
    throw new PluginError(`${plugin.name} no longer has ${labelOf(plugin.id, row.ItemKey)}, or the token can not see it.`, { notFound: true });
  }
  rememberItem(plugin.id, row.ItemKey, item);

  // The title a list shows follows the item.
  const title = cutTitle(item.title);
  if (title && title !== row.Title) {
    await row.update({ Title: title });
  }

  return { link: formatLink(row), item, fetchedAt: new Date() };
}

module.exports = {
  workItemsOfTests,
  linkWorkItem,
  unlinkWorkItem,
  workItemDetails,
  forgetItems
};
