#!/usr/bin/env node
// Runs every formal check in verify/ and sums up.   npm run verify
// Exit 0 if all pass, 1 if a rule breaks, 2 if a check couldn't run (see each check's own output above).
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const CHECKS = ['orders', 'stock', 'payments', 'staff', 'restart', 'credit', 'split', 'conversion', 'giftcards'];
const results = CHECKS.map((c) => {
  const t0 = Date.now();
  console.log(`\n=== verify:${c} ===`);
  const r = spawnSync(process.execPath, [path.join(__dirname, c, 'run.js')], { stdio: 'inherit', env: process.env });
  return { c, code: r.status, s: ((Date.now() - t0) / 1000).toFixed(1) };
});
console.log('\n=== summary ===');
for (const r of results) console.log(`  ${r.code === 0 ? 'PASS' : r.code === 1 ? 'FAIL' : 'ERROR'}  verify:${r.c}  (${r.s}s)`);
process.exit(Math.max(...results.map((r) => r.code ?? 2)));
