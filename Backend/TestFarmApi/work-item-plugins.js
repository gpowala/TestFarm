// Work item trackers as plugins.
//
// TestFarm links tests to work items - stories, bugs - that live in another system. Which system is a
// detail: the code of TestFarm talks to "a work item tracker", and each tracker is a plugin, one file in
// plugins/work-items/. Adding a tracker is adding a file there; nothing else changes, in the backend or
// in the web (the Integrations dialog draws a plugin's form from what the plugin says it needs).
//
// THE CONTRACT - what a plugin file exports:
//
//   id              short, stable, lower case ("azure-devops"). Stored with every link and with the
//                   settings, so it must never change.
//   name            what people call the system ("Azure DevOps").
//   description     one sentence for the Integrations dialog.
//   itemNoun        what one item is called in a sentence ("work item", "issue").
//   referenceHint   what to type to name an item ("Work item id (48213) or the address of its page").
//   settings        what has to be configured, in the order the form shows it:
//                     { key, label, type: 'text' | 'url' | 'secret', required, placeholder?, hint?,
//                       bindsSecrets? }
//                   A 'secret' is write-only: it is stored through secret-box.js, handed to the plugin's
//                   functions, and never sent to the web. A setting with bindsSecrets is the address the
//                   secrets belong to: when it changes, stored secrets are dropped rather than sent to
//                   the new address, and have to be entered again.
//   validateSettings(settings)          throws PluginError for a value that can not be right. Optional.
//   parseReference(reference, settings) what the user typed -> the key of the item (a string), or throws
//                                       PluginError. The key is what is stored.
//   labelOf(key)                        the key as it is shown ("#48213"). Optional; the key by default.
//   getItem(key, settings)              -> { key, label, title, type, state, assignedTo, url,
//                                       description, changedAt, fields: [{ label, value }] }, or null
//                                       when there is no such item. Throws PluginError({ unavailable })
//                                       when the tracker can not be asked.
//   testConnection(settings)            -> a sentence saying it works; throws PluginError when not.
//
// A plugin gets its settings as an object of plain values, secrets included, and keeps no state.
//
// What is configured is kept in the table PluginSettings, one row per plugin: whether it is switched on,
// and its settings as JSON with the secrets sealed.

const fs = require('fs');
const path = require('path');

const { PluginSettings } = require('./database');
const { PluginError } = require('./plugin-error');
const secretBox = require('./secret-box');

const PLUGIN_KIND_WORK_ITEMS = 'work-items';
const PLUGINS_DIR = path.join(__dirname, 'plugins', PLUGIN_KIND_WORK_ITEMS);

const PLUGIN_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
const SETTING_TYPES = ['text', 'url', 'secret'];
const MAX_SETTING_LENGTH = 2000;

let plugins = null;

// Checks that a file in the plugins folder is a plugin; a broken one is reported and left out, so that
// one bad file does not take the others (or the backend) down.
function checkPlugin(plugin, file) {
  const problems = [];

  if (!plugin || typeof plugin !== 'object') {
    return ['it exports nothing'];
  }
  if (typeof plugin.id !== 'string' || !PLUGIN_ID_PATTERN.test(plugin.id)) {
    problems.push('id must be lower case letters, digits and "-"');
  }
  if (typeof plugin.name !== 'string' || !plugin.name) {
    problems.push('name is missing');
  }
  if (!Array.isArray(plugin.settings)) {
    problems.push('settings must be a list');
  } else {
    for (const setting of plugin.settings) {
      if (!setting || typeof setting.key !== 'string' || typeof setting.label !== 'string' || !SETTING_TYPES.includes(setting.type)) {
        problems.push(`a setting needs key, label and a type of ${SETTING_TYPES.join(', ')}`);
        break;
      }
    }
  }
  for (const name of ['parseReference', 'getItem', 'testConnection']) {
    if (typeof plugin[name] !== 'function') {
      problems.push(`${name}() is missing`);
    }
  }

  return problems;
}

function loadPlugins() {
  const loaded = new Map();

  let files = [];
  try {
    files = fs.readdirSync(PLUGINS_DIR).filter(file => file.endsWith('.js')).sort();
  } catch (error) {
    console.error(`Work item plugins could not be listed in ${PLUGINS_DIR}:`, error.message);
  }

  for (const file of files) {
    try {
      const plugin = require(path.join(PLUGINS_DIR, file));
      const problems = checkPlugin(plugin, file);

      if (problems.length > 0) {
        console.error(`Work item plugin ${file} is not loaded: ${problems.join('; ')}.`);
      } else if (loaded.has(plugin.id)) {
        console.error(`Work item plugin ${file} is not loaded: another plugin already has the id "${plugin.id}".`);
      } else {
        loaded.set(plugin.id, plugin);
      }
    } catch (error) {
      console.error(`Work item plugin ${file} is not loaded:`, error.message);
    }
  }

  return loaded;
}

function allPlugins() {
  if (plugins === null) {
    plugins = loadPlugins();
  }
  return plugins;
}

function listPlugins() {
  return [...allPlugins().values()];
}

function findPlugin(pluginId) {
  return allPlugins().get(String(pluginId || '')) || null;
}

function requirePlugin(pluginId) {
  const plugin = findPlugin(pluginId);
  if (!plugin) {
    throw new PluginError(`There is no integration "${pluginId}".`, { notFound: true });
  }
  return plugin;
}

function labelOf(pluginId, key) {
  const plugin = findPlugin(pluginId);
  return plugin && typeof plugin.labelOf === 'function' ? plugin.labelOf(key) : String(key);
}

// --- What is stored -------------------------------------------------------------------------------

async function storedRow(plugin) {
  return PluginSettings.findOne({ where: { PluginId: plugin.id } });
}

// The stored settings as they are in the database: secrets still sealed.
function storedValues(row) {
  return row ? row.Settings || {} : {};
}

// The settings a plugin works with: plain values, secrets opened. A secret that can not be opened (the
// secrets key changed) is left out, which makes the plugin "not configured" rather than broken.
function openSettings(plugin, sealed) {
  const settings = {};

  for (const setting of plugin.settings) {
    const value = sealed[setting.key];
    if (value === undefined || value === null || value === '') {
      continue;
    }

    if (setting.type === 'secret') {
      try {
        settings[setting.key] = secretBox.open(value);
      } catch (error) {
        console.error(`The stored ${setting.label} of ${plugin.name} can not be read: ${error.message}`);
      }
    } else {
      settings[setting.key] = value;
    }
  }

  return settings;
}

function missingSettings(plugin, settings) {
  return plugin.settings.filter(setting => setting.required && !settings[setting.key]);
}

// --- Reading --------------------------------------------------------------------------------------

// A plugin as the Integrations dialog shows it. Secrets are represented by whether there is one.
function describePlugin(plugin, row) {
  const sealed = storedValues(row);
  const settings = openSettings(plugin, sealed);

  return {
    id: plugin.id,
    name: plugin.name,
    description: plugin.description || '',
    itemNoun: plugin.itemNoun || 'work item',
    referenceHint: plugin.referenceHint || '',
    enabled: !!(row && row.Enabled),
    // Everything it needs is there; only then can it be used, switched on or not.
    configured: missingSettings(plugin, settings).length === 0,
    updatedBy: row ? row.UpdatedBy : null,
    updateTimestamp: row ? row.UpdateTimestamp : null,
    settings: plugin.settings.map(setting => ({
      key: setting.key,
      label: setting.label,
      type: setting.type,
      required: !!setting.required,
      placeholder: setting.placeholder || '',
      hint: setting.hint || '',
      ...(setting.type === 'secret'
        ? { hasValue: !!settings[setting.key] }
        : { value: settings[setting.key] || '' })
    }))
  };
}

async function describePlugins() {
  const rows = await PluginSettings.findAll({ where: { Kind: PLUGIN_KIND_WORK_ITEMS } });
  const rowByPluginId = new Map(rows.map(row => [row.PluginId, row]));

  return listPlugins().map(plugin => describePlugin(plugin, rowByPluginId.get(plugin.id) || null));
}

// The trackers that can be used right now: switched on and completely configured.
async function activePlugins() {
  const described = await describePlugins();
  return described.filter(plugin => plugin.enabled && plugin.configured).map(plugin => findPlugin(plugin.id));
}

// The settings of a plugin that is in use. Throws PluginError when it is switched off or incomplete.
async function settingsInUse(plugin) {
  const row = await storedRow(plugin);
  if (!row || !row.Enabled) {
    throw new PluginError(`The integration with ${plugin.name} is switched off.`, { unavailable: true });
  }

  const settings = openSettings(plugin, storedValues(row));
  const missing = missingSettings(plugin, settings);
  if (missing.length > 0) {
    throw new PluginError(`The integration with ${plugin.name} is not configured: ${missing.map(setting => setting.label).join(', ')} missing.`, { unavailable: true });
  }

  return settings;
}

// --- Changing -------------------------------------------------------------------------------------

function cleanValue(setting, value) {
  if (value === undefined || value === null) {
    return '';
  }
  if (typeof value !== 'string') {
    throw new PluginError(`${setting.label} must be text.`);
  }

  // A secret is taken as it was pasted, except for the blanks around it; anything else is one line.
  const text = value.trim();
  if (text.length > MAX_SETTING_LENGTH) {
    throw new PluginError(`${setting.label} is longer than ${MAX_SETTING_LENGTH} characters.`);
  }
  // An address is the same with and without the slash at its end; it is kept without.
  return setting.type === 'url' ? text.replace(/\/+$/, '') : text;
}

// What the settings become when the form's values are put over the stored ones.
//
//   - a setting the form does not send keeps its stored value;
//   - a secret the form sends empty keeps its stored value: the form never has it, so "empty" is
//     "unchanged" - unless the address the secrets belong to changed. Then the stored secrets are
//     dropped: a token is never sent to another address than the one it was entered for.
function mergeSettings(plugin, row, provided) {
  const current = openSettings(plugin, storedValues(row));
  const given = provided && typeof provided === 'object' ? provided : {};
  const merged = {};

  const has = key => Object.prototype.hasOwnProperty.call(given, key);

  const addressChanged = plugin.settings.some(setting => setting.bindsSecrets && has(setting.key)
    && cleanValue(setting, given[setting.key]) !== (current[setting.key] || ''));

  for (const setting of plugin.settings) {
    const sent = has(setting.key) ? cleanValue(setting, given[setting.key]) : null;

    if (setting.type === 'secret') {
      if (sent) {
        merged[setting.key] = sent;
      } else if (!addressChanged && current[setting.key]) {
        merged[setting.key] = current[setting.key];
      }
    } else if (sent !== null) {
      if (sent) {
        merged[setting.key] = sent;
      }
    } else if (current[setting.key]) {
      merged[setting.key] = current[setting.key];
    }
  }

  if (typeof plugin.validateSettings === 'function') {
    plugin.validateSettings(merged);
  }

  return { settings: merged, addressChanged };
}

function requireComplete(plugin, settings, addressChanged) {
  const missing = missingSettings(plugin, settings);
  if (missing.length === 0) {
    return;
  }

  const secretsDropped = addressChanged && missing.some(setting => setting.type === 'secret');
  throw new PluginError(secretsDropped
    ? `Enter the ${missing.map(setting => setting.label.toLowerCase()).join(' and ')} again: it was saved for another address and is not sent to this one.`
    : `${missing.map(setting => setting.label).join(', ')} ${missing.length === 1 ? 'is' : 'are'} required.`);
}

// Saves what the Integrations dialog sends: { Enabled, Settings }. A plugin can be saved incomplete while
// it is switched off; switching it on needs everything it requires.
async function savePlugin(plugin, change, username) {
  const row = await storedRow(plugin);
  const { settings, addressChanged } = mergeSettings(plugin, row, change ? change.Settings : null);
  const enabled = change && typeof change.Enabled === 'boolean' ? change.Enabled : !!(row && row.Enabled);

  if (enabled) {
    requireComplete(plugin, settings, addressChanged);
  }

  const sealed = {};
  for (const setting of plugin.settings) {
    if (settings[setting.key]) {
      sealed[setting.key] = setting.type === 'secret' ? secretBox.seal(settings[setting.key]) : settings[setting.key];
    }
  }

  const values = { Kind: PLUGIN_KIND_WORK_ITEMS, Enabled: enabled, Settings: sealed, UpdatedBy: username || null, UpdateTimestamp: new Date() };
  const saved = row ? await row.update(values) : await PluginSettings.create({ PluginId: plugin.id, ...values });

  return describePlugin(plugin, saved);
}

// Tries the settings as the form has them, without saving them. Returns the plugin's sentence.
async function testPlugin(plugin, provided) {
  const row = await storedRow(plugin);
  const { settings, addressChanged } = mergeSettings(plugin, row, provided);

  requireComplete(plugin, settings, addressChanged);

  return plugin.testConnection(settings);
}

module.exports = {
  PLUGIN_KIND_WORK_ITEMS,
  listPlugins,
  findPlugin,
  requirePlugin,
  labelOf,
  describePlugins,
  activePlugins,
  settingsInUse,
  savePlugin,
  testPlugin
};
