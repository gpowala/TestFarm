// Who is asking: the login session of a request.
//
// Logging in (auth-router.js) puts a signed token in the httpOnly cookie `auth_token`. Most of the API
// predates logins and checks nothing - executors and build pipelines call it without a session. Endpoints
// through which PEOPLE change what the farm does (tags, suites, groups) use `requireSession`: they answer
// 401 without a valid session, and know who made the change.

const jwt = require('jsonwebtoken');

const { User } = require('./database');

// JWT secret (in production, use environment variable)
const JWT_SECRET = process.env.JWT_SECRET || 'testfarm-secret-key-change-in-production';

const AUTH_COOKIE = 'auth_token';

// Express middleware: lets the request through only with a valid session and sets req.user to
// { id, username, email }. Needs cookie-parser, which server.js installs for every route.
async function requireSession(req, res, next) {
  try {
    const token = req.cookies ? req.cookies[AUTH_COOKIE] : null;
    if (!token) {
      return res.status(401).json({ error: 'You must be logged in to do this.' });
    }

    let decoded;
    try {
      decoded = jwt.verify(token, JWT_SECRET);
    } catch (error) {
      return res.status(401).json({ error: 'Your session is no longer valid. Log in again.' });
    }

    const user = await User.findByPk(decoded.userId);
    if (!user) {
      return res.status(401).json({ error: 'Your session is no longer valid. Log in again.' });
    }

    req.user = { id: user.Id, username: user.Username, email: user.Email };
    next();
  } catch (error) {
    console.error('Error checking the login session:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
}

module.exports = {
  JWT_SECRET,
  AUTH_COOKIE,
  requireSession
};
