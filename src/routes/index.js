'use strict';

const chatRoutes = require('./chat.routes');
const healthRoutes = require('./health.routes');
const docsRoutes = require('./docs.routes');
const directoryRoutes = require('./directory.routes');

module.exports = {
  chatRoutes,
  healthRoutes,
  docsRoutes,
  directoryRoutes,
};
