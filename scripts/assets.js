'use strict';
// Files from node_modules that the website needs, by the URL they are served at.
module.exports.STATIC = {
  '/vendor/globe.gl.min.js': 'node_modules/globe.gl/dist/globe.gl.min.js',
  '/vendor/topojson-client.min.js': 'node_modules/topojson-client/dist/topojson-client.min.js',
  '/data/countries-110m.json': 'node_modules/world-atlas/countries-110m.json',
};
