// Secrets of integrations (an access token of a work item tracker) as they are stored in the database.
//
// With a key, a secret is encrypted before it is stored (AES-256-GCM), so that a copy of the database is
// not a copy of the tokens. The key is not in the database: it comes from the environment variable
// TESTFARM_SECRETS_KEY or from "secretsKey" in appsettings.json - any text, the longer the better.
//
// Without a key a secret is stored as it is, which is how the tokens of repositories have always been
// stored; the Integrations dialog says which of the two is the case.
//
// A stored value says how it was stored, so that turning the key on later does not strand what is there:
//
//   enc:v1:<iv>:<tag>:<ciphertext>    encrypted, each part base64
//   plain:<secret>                    as it is
//
// Changing or losing the key makes encrypted secrets unreadable: open() then throws, and the integration
// asks for the secret again.

const crypto = require('crypto');

const { appSettings } = require('./appsettings');

const ENCRYPTED_PREFIX = 'enc:v1:';
const PLAIN_PREFIX = 'plain:';

// Fixed on purpose: the key text is the secret, the salt only separates this use of it from any other.
const KEY_SALT = 'testfarm-secret-box';

let cachedKeyText = null;
let cachedKey = null;

function keyText() {
  return process.env.TESTFARM_SECRETS_KEY || (appSettings && appSettings.secretsKey) || '';
}

function key() {
  const text = keyText();
  if (!text) {
    return null;
  }

  if (text !== cachedKeyText) {
    cachedKey = crypto.scryptSync(text, KEY_SALT, 32);
    cachedKeyText = text;
  }

  return cachedKey;
}

// True when secrets are encrypted before they are stored.
function isEncrypting() {
  return key() !== null;
}

// The value to store for a secret.
function seal(secret) {
  const encryptionKey = key();
  if (!encryptionKey) {
    return PLAIN_PREFIX + secret;
  }

  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey, iv);
  const ciphertext = Buffer.concat([cipher.update(String(secret), 'utf8'), cipher.final()]);

  return ENCRYPTED_PREFIX + [iv, cipher.getAuthTag(), ciphertext].map(part => part.toString('base64')).join(':');
}

// The secret of a stored value. Throws when it is encrypted and can not be read with the key there is.
function open(stored) {
  if (typeof stored !== 'string') {
    throw new Error('Not a stored secret.');
  }

  if (stored.startsWith(PLAIN_PREFIX)) {
    return stored.slice(PLAIN_PREFIX.length);
  }

  if (!stored.startsWith(ENCRYPTED_PREFIX)) {
    throw new Error('Not a stored secret.');
  }

  const encryptionKey = key();
  if (!encryptionKey) {
    throw new Error('The secret is encrypted and no secrets key is configured.');
  }

  const [iv, tag, ciphertext] = stored.slice(ENCRYPTED_PREFIX.length).split(':').map(part => Buffer.from(part, 'base64'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey, iv);
  decipher.setAuthTag(tag);

  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

module.exports = {
  isEncrypting,
  seal,
  open
};
