const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

let cachedPythonCmd = null;

function clearPythonCommandCache() {
  cachedPythonCmd = null;
}

function getKnownPythonCandidates() {
  const candidates = [];
  if (process.env.FX_FREEPLAY_PYTHON) {
    candidates.push({ cmd: process.env.FX_FREEPLAY_PYTHON, prefixArgs: [] });
  }
  candidates.push({ cmd: 'python', prefixArgs: [] });
  candidates.push({ cmd: 'py', prefixArgs: ['-3'] });
  candidates.push({ cmd: 'python3', prefixArgs: [] });

  // Scan standard Windows per-user and system install folders so a Python installed
  // during this session is detected immediately without restarting Electron.
  const localAppData = process.env.LOCALAPPDATA || '';
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const versions = ['Python312', 'Python311', 'Python313', 'Python310', 'Python314'];
  for (const ver of versions) {
    if (localAppData) {
      const userExe = path.join(localAppData, 'Programs', 'Python', ver, 'python.exe');
      if (fs.existsSync(userExe)) {
        candidates.push({ cmd: userExe, prefixArgs: [] });
      }
    }
    const sysExe = path.join(programFiles, ver, 'python.exe');
    if (fs.existsSync(sysExe)) {
      candidates.push({ cmd: sysExe, prefixArgs: [] });
    }
  }

  return candidates;
}

function resolvePythonCommand(options = {}) {
  const useCache = Boolean(options.useCache);
  if (useCache && cachedPythonCmd) {
    return Promise.resolve(cachedPythonCmd);
  }

  const candidates = getKnownPythonCandidates();

  return new Promise((resolve) => {
    let idx = 0;
    const tryNext = () => {
      if (idx >= candidates.length) {
        resolve(null);
        return;
      }
      const cand = candidates[idx++];
      execFile(
        cand.cmd,
        [...cand.prefixArgs, '--version'],
        { timeout: 3000, windowsHide: true },
        (err, stdout) => {
          if (!err && String(stdout || '').trim().toLowerCase().includes('python')) {
            cachedPythonCmd = cand;
            resolve(cand);
          } else {
            tryNext();
          }
        }
      );
    };
    tryNext();
  });
}

function resolvePythonCommandCached() {
  return resolvePythonCommand({ useCache: true });
}

module.exports = {
  resolvePythonCommand,
  resolvePythonCommandCached,
  clearPythonCommandCache,
  getKnownPythonCandidates,
};
