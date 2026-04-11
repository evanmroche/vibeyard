#!/usr/bin/env node
const fs = require('fs');
const path = require('path');

const nm = path.join(process.cwd(), 'node_modules');
let stat;
try {
  stat = fs.lstatSync(nm);
} catch {
  console.error('[check-packaging-env] node_modules is missing — run `npm install` first.');
  process.exit(1);
}

if (stat.isSymbolicLink()) {
  const target = fs.readlinkSync(nm);
  console.error(
    '[check-packaging-env] node_modules is a symlink (-> ' + target + ').\n' +
    '  electron-builder skips symlinked roots when collecting production deps,\n' +
    '  which silently omits native modules (node-pty, etc.) from the .app.\n' +
    '  This directory is a Vibeyard session worktree — run the packaging\n' +
    '  command from the main project root (which has a real node_modules).'
  );
  process.exit(1);
}
