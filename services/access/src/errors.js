'use strict';

/** An error that is safe to show to the client: a status code and a short machine-readable code. */
class AppError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

module.exports = { AppError };
