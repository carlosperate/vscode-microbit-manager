// The debug adapter's web build imports `url` for the global the worker already has.
module.exports = { URL: globalThis.URL };
