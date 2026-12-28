// Work item tracker plugin: Azure DevOps (Boards), in the cloud or as Azure DevOps Server.
//
// Everything TestFarm knows about Azure DevOps is in this file. The contract it fulfils is described in
// work-item-plugins.js; nothing outside this file names Azure DevOps.
//
// It reads work items with a personal access token (PAT) through the REST API, and only reads: the scope
// "Work Items (Read)" is all the token needs.

const axios = require('axios');

const { PluginError } = require('../../plugin-error');

const API_VERSION = '7.0';
const REQUEST_TIMEOUT_MS = 10000;
const MAX_DESCRIPTION_LENGTH = 700;

// Hosts a plain http address is accepted for: a tracker on the same machine, as in a test setup.
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

function organizationUrlOf(settings) {
  return String(settings.organizationUrl || '').trim().replace(/\/+$/, '');
}

function validateSettings(settings) {
  const address = organizationUrlOf(settings);
  if (!address) {
    return;
  }

  let url;
  try {
    url = new URL(address);
  } catch (error) {
    throw new PluginError('The organization URL is not an address. It looks like https://dev.azure.com/your-organization.');
  }

  if (url.username || url.password) {
    throw new PluginError('The organization URL must not contain a user name or a password; the token has its own field.');
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOCAL_HOSTS.includes(url.hostname))) {
    throw new PluginError('The organization URL must start with https://, so that the token is not sent in the clear.');
  }
  if (url.search || url.hash) {
    throw new PluginError('The organization URL must end with the organization (or collection), without "?" or "#".');
  }
}

// A work item as people refer to it: 48213, #48213, AB#48213, or the address of its page.
function parseReference(reference) {
  const text = String(reference || '').trim();

  const fromUrl = /\/_workitems\/edit\/(\d+)/i.exec(text) || /[?&](?:id|workitem)=(\d+)/i.exec(text);
  const plain = /^(?:[A-Za-z]{1,4})?#?(\d+)$/.exec(text);
  const id = fromUrl ? fromUrl[1] : plain ? plain[1] : null;

  if (!id || Number(id) <= 0 || id.length > 10) {
    throw new PluginError('Give the id of a work item (48213) or the address of its page in Azure DevOps.');
  }

  return String(Number(id));
}

function labelOf(key) {
  return `#${key}`;
}

function authorization(settings) {
  return 'Basic ' + Buffer.from(':' + String(settings.personalAccessToken || '')).toString('base64');
}

async function request(settings, path, params) {
  let response;
  try {
    response = await axios.get(organizationUrlOf(settings) + path, {
      params: { 'api-version': API_VERSION, ...params },
      headers: { Authorization: authorization(settings), Accept: 'application/json' },
      timeout: REQUEST_TIMEOUT_MS,
      // The token goes to the address that was configured and nowhere else.
      maxRedirects: 0,
      validateStatus: () => true
    });
  } catch (error) {
    throw new PluginError(`Azure DevOps could not be reached (${error.code || error.message}).`, { unavailable: true });
  }

  // A token that is not accepted is answered with the sign-in page (203 or a redirect), not with 401.
  const isJson = response.data !== null && typeof response.data === 'object';
  if (response.status === 401 || response.status === 203 || response.status === 302 || (response.status === 200 && !isJson)) {
    throw new PluginError('Azure DevOps did not accept the personal access token. It may have expired, or it lacks the scope Work Items (Read).', { unavailable: true });
  }
  if (response.status === 403) {
    throw new PluginError('The personal access token is not allowed to read this.', { unavailable: true });
  }

  return response;
}

// "<div>Steps:<br>1. Open</div>" -> "Steps: 1. Open"
function htmlToText(html) {
  if (!html) {
    return '';
  }

  const text = String(html)
    .replace(/<(?:br|\/p|\/div|\/li|\/h[1-6])\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();

  return text.length > MAX_DESCRIPTION_LENGTH ? `${text.slice(0, MAX_DESCRIPTION_LENGTH - 1).trimEnd()}\u2026` : text;
}

function nameOf(identity) {
  if (!identity) {
    return null;
  }
  return typeof identity === 'string' ? identity : identity.displayName || identity.uniqueName || null;
}

// The work item with the given id, or null when there is none the token can see.
async function getItem(key, settings) {
  const response = await request(settings, `/_apis/wit/workitems/${encodeURIComponent(key)}`, { '$expand': 'links' });

  if (response.status === 404) {
    return null;
  }
  if (response.status !== 200) {
    throw new PluginError(`Azure DevOps answered ${response.status} for work item ${key}.`, { unavailable: true });
  }

  const fields = response.data.fields || {};
  const links = response.data._links || {};
  const extra = [];
  if (fields['System.IterationPath']) {
    extra.push({ label: 'Iteration', value: fields['System.IterationPath'] });
  }
  if (fields['System.AreaPath']) {
    extra.push({ label: 'Area', value: fields['System.AreaPath'] });
  }

  return {
    key: String(response.data.id || key),
    label: labelOf(response.data.id || key),
    title: fields['System.Title'] || '',
    type: fields['System.WorkItemType'] || null,
    state: fields['System.State'] || null,
    assignedTo: nameOf(fields['System.AssignedTo']),
    url: (links.html && links.html.href) || `${organizationUrlOf(settings)}/_workitems/edit/${encodeURIComponent(key)}`,
    description: htmlToText(fields['System.Description']),
    changedAt: fields['System.ChangedDate'] || null,
    fields: extra
  };
}

// Asks for something only a token that can read work items gets. Returns what to tell the user.
async function testConnection(settings) {
  const response = await request(settings, '/_apis/wit/fields', {});

  if (response.status !== 200) {
    throw new PluginError(`Azure DevOps answered ${response.status}. Check the organization URL.`, { unavailable: true });
  }

  return `Connected to ${new URL(organizationUrlOf(settings)).host}: the token can read work items.`;
}

module.exports = {
  id: 'azure-devops',
  name: 'Azure DevOps',
  description: 'Link tests to work items of Azure DevOps Boards: user stories, bugs, tasks.',
  itemNoun: 'work item',
  referenceHint: 'Work item id (48213) or the address of its page',
  settings: [
    {
      key: 'organizationUrl',
      label: 'Organization URL',
      type: 'url',
      required: true,
      placeholder: 'https://dev.azure.com/your-organization',
      hint: 'For Azure DevOps Server: the address of the collection.',
      // The token belongs to this address: when the address changes, the token has to be entered again.
      bindsSecrets: true
    },
    {
      key: 'personalAccessToken',
      label: 'Personal access token',
      type: 'secret',
      required: true,
      hint: 'Created in Azure DevOps under User settings, Personal access tokens. The scope Work Items (Read) is enough.'
    }
  ],
  validateSettings,
  parseReference,
  labelOf,
  getItem,
  testConnection
};
