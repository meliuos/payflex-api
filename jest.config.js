'use strict';

module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/tests/unit'],
  collectCoverageFrom: ['src/**/*.js', '!src/server.js'],
  coverageDirectory: 'coverage',
  // json-summary est lu par le Quality Gate, lcov par SonarQube
  coverageReporters: ['text', 'text-summary', 'lcov', 'json-summary'],
};
