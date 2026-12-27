const fs = require('fs');
const path = require('path');

/**
 * Resolves a path relative to `baseDir` so packaged Electron builds point external
 * processes (like Python) to `app.asar.unpacked` instead of inside `app.asar`.
 * In development (no `app.asar` segment), returns the normal joined path.
 */
function resolveUnpackedPath(baseDir, ...segments) {
  const resolved = path.join(baseDir, ...segments);
  const unpacked = resolved.replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
  if (unpacked === resolved) {
    return resolved;
  }
  return fs.existsSync(unpacked) ? unpacked : resolved;
}

module.exports = { resolveUnpackedPath };
