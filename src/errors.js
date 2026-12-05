'use strict';

/** Erreur metier renvoyee telle quelle au client (status HTTP + code stable). */
class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

module.exports = { ApiError };
