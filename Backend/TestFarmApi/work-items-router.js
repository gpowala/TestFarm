// Integrations with work item trackers, and the links between tests and work items.
//
// The trackers are plugins (work-item-plugins.js); this file names none of them.
//
// Everything here except the list of trackers in use needs a login session. Configuring an integration
// stores a credential of another system, and asking for a work item uses that credential - neither is
// something for a caller nobody knows. No answer ever contains a stored secret.

const express = require('express');
const router = express.Router();

const { requireSession } = require('./auth-session');
const { PluginError } = require('./plugin-error');
const secretBox = require('./secret-box');
const { requirePlugin, describePlugins, activePlugins, savePlugin, testPlugin } = require('./work-item-plugins');
const { linkWorkItem, unlinkWorkItem, workItemDetails, forgetItems } = require('./work-items');

function answerError(res, error, what) {
  if (error instanceof PluginError) {
    return res.status(error.httpStatus).json({ error: error.message });
  }
  console.error(what, error.message);
  res.status(500).json({ error: 'Internal Server Error' });
}

// GET /work-item-trackers
//
// The trackers tests can be linked to right now: switched on and configured. Open, like what the pages
// read: it says which systems are connected, not how.
router.get('/work-item-trackers', async (req, res) => {
  try {
    const plugins = await activePlugins();

    res.status(200).json(plugins.map(plugin => ({
      id: plugin.id,
      name: plugin.name,
      itemNoun: plugin.itemNoun || 'work item',
      referenceHint: plugin.referenceHint || ''
    })));
  } catch (error) {
    answerError(res, error, 'Error listing work item trackers:');
  }
});

// GET /integrations
//
// Every installed plugin with what the Integrations dialog needs to draw its form: the settings it asks
// for and their values. A secret is only ever reported as "there is one".
router.get('/integrations', requireSession, async (req, res) => {
  try {
    res.status(200).json({
      // Whether secrets are encrypted before they are stored (see secret-box.js).
      secretsEncrypted: secretBox.isEncrypting(),
      plugins: await describePlugins()
    });
  } catch (error) {
    answerError(res, error, 'Error listing integrations:');
  }
});

// PUT /integrations/:pluginId  { Enabled, Settings: { <key>: <value> } }
//
// Saves the settings of a plugin. A secret that is sent empty keeps its stored value. Answers with the
// plugin as /integrations describes it.
router.put('/integrations/:pluginId', requireSession, async (req, res) => {
  try {
    const plugin = requirePlugin(req.params.pluginId);
    const described = await savePlugin(plugin, req.body || {}, req.user.username);

    // What was read with the old settings may not be what the new ones would read.
    forgetItems();

    res.status(200).json(described);
  } catch (error) {
    answerError(res, error, 'Error saving an integration:');
  }
});

// POST /integrations/:pluginId/test  { Settings }
//
// Tries the settings as the form has them, without saving: { ok, message }.
router.post('/integrations/:pluginId/test', requireSession, async (req, res) => {
  try {
    const plugin = requirePlugin(req.params.pluginId);
    const message = await testPlugin(plugin, req.body ? req.body.Settings : null);

    res.status(200).json({ ok: true, message });
  } catch (error) {
    if (error instanceof PluginError && !error.notFound) {
      // The test ran and says no: that is an answer, not a failed request.
      return res.status(200).json({ ok: false, message: error.message });
    }
    answerError(res, error, 'Error testing an integration:');
  }
});

// POST /test-work-items  { TestId, PluginId, Reference }
//
// Links a test to a work item, named as the user typed it (an id, an address). The item is looked up in
// the tracker first. Answers { link, item }.
router.post('/test-work-items', requireSession, async (req, res) => {
  try {
    const { TestId, PluginId, Reference } = req.body || {};
    if (typeof Reference !== 'string' || Reference.trim() === '') {
      return res.status(400).json({ error: 'Say which work item: its id or the address of its page.' });
    }

    const linked = await linkWorkItem(TestId, PluginId, Reference, req.user.username);

    res.status(201).json(linked);
  } catch (error) {
    answerError(res, error, 'Error linking a work item:');
  }
});

// DELETE /test-work-items/:linkId
router.delete('/test-work-items/:linkId', requireSession, async (req, res) => {
  try {
    const link = await unlinkWorkItem(req.params.linkId);
    if (!link) {
      return res.status(404).json({ error: 'This link no longer exists.' });
    }

    res.status(200).json(link);
  } catch (error) {
    answerError(res, error, 'Error removing a work item link:');
  }
});

// GET /work-items/:linkId
//
// What the tracker says about the work item of a link: { link, item, fetchedAt }. Only linked items can
// be asked for.
router.get('/work-items/:linkId', requireSession, async (req, res) => {
  try {
    res.status(200).json(await workItemDetails(req.params.linkId));
  } catch (error) {
    answerError(res, error, 'Error fetching a work item:');
  }
});

module.exports = router;
