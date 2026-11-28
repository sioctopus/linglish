/**
 * Error handling middleware
 * Maps error types to HTTP status codes
 */

function mapErrorToStatus(err, defaultStatus = 500) {
  if (!err || !err.message) return defaultStatus;
  if (
    err.message === 'UNAUTHORIZED'
    || err.message === 'TOKEN_EXPIRED'
    || err.message === 'INVALID_TOKEN'
    || err.message === 'GOOGLE_AUTHORIZATION_REVOKED'
    || err.message === 'SESSION_EXPIRED'
  ) {
    return 401;
  }
  if (err.message === 'FORBIDDEN' || err.message === 'BANNED' || err.status === 403) {
    return 403;
  }
  if (err.message === 'DATASTORE_UNAVAILABLE') {
    return 503;
  }
  if (err.message === 'AUTH_TOKEN_SECRET_REQUIRED') {
    return 503;
  }
  return defaultStatus;
}

/**
 * Bind legacy response headers without duplicating serialization or stream guards.
 * A writer returns true only when it writes. Defer headers when the response
 * middleware needs to inspect or change them at end(), such as for compression.
 */
function createJsonWriter(headers = { 'Content-Type': 'application/json' }, { deferHeaders = false } = {}) {
  return function writeJson(res, status, payload) {
    if (res.headersSent || res.writableEnded) return false;
    if (deferHeaders) {
      res.statusCode = status;
      for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
    } else {
      res.writeHead(status, headers);
    }
    res.end(JSON.stringify(payload));
    return true;
  };
}

const writeRouteJson = createJsonWriter({
  'Content-Type': 'application/json',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Linglish-Device',
  'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,OPTIONS',
});

function sendJson(res, status, payload) {
  if (!writeRouteJson(res, status, payload)) {
    console.warn('Attempted to send response after stream closed');
  }
  // Existing route handlers also use this value to indicate a route match.
  return true;
}

function sendError(res, status, message) {
  return sendJson(res, status, { code: status, message });
}

/**
 * Generic error handler for route controllers
 */
function handleError(res, err, defaultStatus = 500) {
  const status = mapErrorToStatus(err, defaultStatus);
  const message = err?.message || 'Internal Server Error';
  console.error('Request error:', { status, message, stack: err?.stack });
  sendError(res, status, message);
}

module.exports = {
  createJsonWriter,
  mapErrorToStatus,
  sendJson,
  sendError,
  handleError,
};
