// What a plugin (and the code around plugins) raises for a problem the user can do something about: a
// setting that is wrong, a reference that names nothing, a tracker that does not answer.
//
//   unavailable   the other system could not be asked or refused - HTTP 502 rather than 400;
//   notFound      what was asked for does not exist - HTTP 404.
//
// The message is shown to the user as it is, so it is written for them. It must never contain a secret.
class PluginError extends Error {
  constructor(message, { unavailable = false, notFound = false } = {}) {
    super(message);
    this.unavailable = unavailable;
    this.notFound = notFound;
  }

  get httpStatus() {
    return this.notFound ? 404 : this.unavailable ? 502 : 400;
  }
}

module.exports = {
  PluginError
};
