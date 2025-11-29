'use strict';

const patterns = require('./patterns');
const driver = require('./driver');
const context = require('./context');

module.exports = {
  ...patterns,
  ...driver,
  ...context,
};
