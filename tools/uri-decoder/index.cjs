// Expo Router 57 uses query-string 7, which calls require('decode-uri-component') directly.
// The patched decoder is ESM-only. Keep the original CommonJS call shape.
module.exports = require('uri-decoder-esm').default;
