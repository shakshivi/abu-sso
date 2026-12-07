'use strict';

/** An error that is safe to show to the client: a status code and a short machine-readable code. */
class AppError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

/** An event that cannot be stored. The consumer drops it instead of retrying forever. */
class InvalidEventError extends Error {
  constructor(reason) {
    super(reason);
    this.code = 'INVALID_EVENT';
  }
}

module.exports = { AppError, InvalidEventError };
