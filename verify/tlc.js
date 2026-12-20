// Shared by verify/<flow>/run.js (stock, payments, staff, restart). verify/orders/run.js predates it and has its own copy.
//
// Each check:
// 1. Looks for each guard its model depends on in src/, by exact text inside the function it belongs to.
// 2. Writes a TLC config with each G_* constant TRUE only if its guard is still in the code.
// 3. Runs TLC over every interleaving of the model. If a rule breaks, prints the steps that break it.
//
// Exit 0: every rule holds. 1: a rule breaks. 2: the model no longer matches the code, or TLC can't run.
// Needs Java 11+ and tla2tools.jar 1.7.4 (set TLA2TOOLS, or it uses ~/.cache/capeify-tla/tla2tools-1.7.4.jar).
// VERIFY_DROP=G_A,G_B runs as if those guards were gone from the code (for proving a guard still matters).
// VERIFY_FIRST=1 on a failure prints only the first broken rule instead of re-checking each rule alone.
// VERIFY_RULES=A,B checks only those rules.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const JAR = process.env.TLA2TOOLS || path.join(os.homedir(), '.cache', 'capeify-tla', 'tla2tools-1.7.4.jar');
const JAR_SHA256 = '936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88';
const JAR_URL = 'https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar';

/**
 * The text of the function whose first line matches `start`, up to its closing brace at the same indent.
 * With `n`, just that many lines from the start (for one-liners and SQL triggers).
 */
function body(file, start, n) {
  const lines = fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n');
  const i = lines.findIndex((l) => start.test(l));
  if (i < 0) return null;
  if (n) return lines.slice(i, i + n).join('\n');
  const indent = lines[i].match(/^\s*/)[0];
  const end = lines.findIndex((l, j) => j > i && l.startsWith(`${indent}}`));
  return lines.slice(i, end < 0 ? undefined : end + 1).join('\n');
}

function jarOk() {
  if (!fs.existsSync(JAR)) return false;
  const sum = require('node:crypto').createHash('sha256').update(fs.readFileSync(JAR)).digest('hex');
  return sum === JAR_SHA256;
}

function tlc(dir, module, cfg) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-tlc-'));
  try {
    fs.copyFileSync(path.join(dir, `${module}.tla`), path.join(tmp, `${module}.tla`));
    fs.writeFileSync(path.join(tmp, `${module}.cfg`), cfg);
    const r = spawnSync(process.env.JAVA || 'java', ['-XX:+UseParallelGC', '-cp', JAR, 'tlc2.TLC', '-config', `${module}.cfg`, '-workers', 'auto', '-metadir', path.join(tmp, 'meta'), `${module}.tla`],
      { cwd: tmp, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    if (r.error) { console.error(`Can't run java: ${r.error.message}. Install Java 11+ (Ubuntu: sudo apt install openjdk-21-jre-headless).`); process.exit(2); }
    return r.stdout + r.stderr;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Parses a TLC value: numbers, strings, model values, TRUE/FALSE, <<tuples>>, [records], {sets}, (a :> b @@ ...). */
function parse(text) {
  let i = 0;
  const ws = () => { while (/\s/.test(text[i])) i++; };
  function val() {
    ws();
    if (text.startsWith('<<', i)) { i += 2; return list('>>'); }
    if (text[i] === '{') { i++; return list('}'); }
    if (text[i] === '[') {
      i++;
      const o = {};
      for (;;) {
        ws();
        if (text[i] === ']') { i++; return o; }
        const k = text.slice(i).match(/^(\w+) \|-> /);
        i += k[0].length;
        o[k[1]] = val();
        ws();
        if (text[i] === ',') i++;
      }
    }
    if (text[i] === '(') {   // a function over model values: (o1 :> v1 @@ o2 :> v2)
      i++;
      const o = {};
      for (;;) {
        ws();
        if (text[i] === ')') { i++; return o; }
        const k = val();
        ws();
        i += 2; // :>
        o[k] = val();
        ws();
        if (text.startsWith('@@', i)) i += 2;
      }
    }
    if (text[i] === '"') { const j = text.indexOf('"', i + 1); const s = text.slice(i + 1, j); i = j + 1; return s; }
    const m = text.slice(i).match(/^(TRUE|FALSE|-?\d+|[A-Za-z]\w*)/);
    i += m[0].length;
    return m[1] === 'TRUE' ? true : m[1] === 'FALSE' ? false : /^-?\d/.test(m[1]) ? Number(m[1]) : m[1];
  }
  function list(close) {
    const out = [];
    for (;;) {
      ws();
      if (text.startsWith(close, i)) { i += close.length; return out; }
      out.push(val());
      ws();
      if (text[i] === ',') i++;
    }
  }
  return val();
}
/** The variables of one TLC trace state, parsed. */
function stateVars(s) {
  const out = {};
  for (const part of s.split(/\n\/\\ /).map((p) => p.replace(/^\/\\ /, ''))) {
    const m = part.match(/^(\w+) = ([\s\S]*)$/);
    if (m) { try { out[m[1]] = parse(m[2].trim()); } catch { /* not a value we read */ } }
  }
  return out;
}

const broke = (out) => /is violated|Temporal properties were violated/.test(out);

/**
 * spec: { name, dir, module, FN, GUARDS, RULES, LIVE, scope, extra, SAY, describe }
 *   FN       name -> [file, regex for the function's first line, optional line count]
 *   GUARDS   G_* -> [[fn name, exact text], ...] all present; [fn name, text a, text b]: a comes before b
 *   RULES    invariant -> plain words; LIVE: temporal property -> plain words
 *   scope    CONSTANTS line(s) for the TLC config; extra: more config lines
 *   SAY      step name -> plain words (x is the step's order/code/payment); describe(vars) -> short text for a trace line
 */
function run(spec) {
  const drop = new Set((process.env.VERIFY_DROP || '').split(',').filter(Boolean));
  const bodies = {};
  for (const [name, [file, start, n]] of Object.entries(spec.FN)) {
    bodies[name] = body(file, start, n);
    if (!bodies[name]) {
      console.error(`MODEL OUT OF DATE: can't find ${name} in ${file}. It was renamed or moved: update FN in verify/${path.basename(spec.dir)}/run.js and check ${spec.module}.tla still describes it.`);
      process.exit(2);
    }
  }
  const present = {};
  for (const [g, checks] of Object.entries(spec.GUARDS)) {
    // [fn, text] must be in the function; [fn, a, b] means text a comes before text b in it.
    const has = ([fn, a, b]) => (b ? bodies[fn].includes(a) && bodies[fn].indexOf(b) > bodies[fn].indexOf(a) : bodies[fn].includes(a));
    const missing = checks.filter((c) => !has(c));
    present[g] = !missing.length && !drop.has(g);
    const say = ([fn, a, b]) => (b ? `${fn}() no longer does \`${a}\` before \`${b}\`` : `${fn}() has no \`${a.replace(/\n\s*/g, ' ')}\``);
    if (missing.length) console.log(`guard ${g} NOT FOUND: ${missing.map(say).join('; ')}`);
    else if (drop.has(g)) console.log(`guard ${g} dropped by VERIFY_DROP`);
  }
  if (!jarOk()) {
    console.error(`tla2tools.jar 1.7.4 not found at ${JAR} (or its checksum is wrong). Get it with:\n  mkdir -p ~/.cache/capeify-tla && curl -sSL -o ~/.cache/capeify-tla/tla2tools-1.7.4.jar ${JAR_URL}\nand Java 11+ (Ubuntu: sudo apt install openjdk-21-jre-headless).`);
    process.exit(2);
  }
  const only = new Set((process.env.VERIFY_RULES || '').split(',').filter(Boolean));
  const pick = (o) => (only.size ? Object.fromEntries(Object.entries(o).filter(([r]) => only.has(r))) : o);
  spec = { ...spec, RULES: pick(spec.RULES), LIVE: pick(spec.LIVE || {}) };
  const LIVE = spec.LIVE;
  const config = (rules, live) => [spec.scope, ...Object.keys(spec.GUARDS).map((g) => `  ${g} = ${present[g] ? 'TRUE' : 'FALSE'}`),
    'SPECIFICATION Spec', ...(spec.extra || []), rules.length ? `INVARIANTS ${rules.join(' ')}` : '', live.length ? `PROPERTIES ${live.join(' ')}` : '', 'CHECK_DEADLOCK FALSE', ''].join('\n');

  const trace = (out) => out.split(/\nState \d+: /).slice(1).map((s, i) => {
    const back = s.match(/^Back to state:? ?(\d+)/);
    if (back) return `  ${i + 1}. ...and from here it goes back to step ${back[1]} and repeats forever`;
    if (/^Stuttering/.test(s)) return `  ${i + 1}. ...and then nothing more ever happens`;
    const v = stateVars(s);
    const [step, x] = Array.isArray(v.last) ? v.last : [v.last || 'Start', ''];
    return `  ${i + 1}. ${(spec.SAY[step] || step).replace(/\bx\b/, x)}  [${spec.describe(v)}]`;
  }).join('\n');

  const t0 = Date.now();
  const all = tlc(spec.dir, spec.module, config(Object.keys(spec.RULES), Object.keys(LIVE)));
  if (!/Model checking completed|is violated|Temporal properties were violated/.test(all)) {
    console.error(`TLC didn't finish:\n${all.split('\n').filter((l) => /Error|error|Exception|line \d+|Parse/.test(l)).slice(0, 20).join('\n')}`);
    process.exit(2);
  }
  const states = [...all.matchAll(/([\d,]+) distinct states found/g)].pop()?.[1];
  const words = { ...spec.RULES, ...LIVE };
  if (!broke(all)) {
    console.log(`PASS: all ${Object.keys(words).length} rules hold in every interleaving (${states} states, ${spec.scopeWords}, ${((Date.now() - t0) / 1000).toFixed(1)}s)`);
    for (const [r, say] of Object.entries(words)) console.log(`  ok  ${r}: ${say}`);
    process.exit(0);
  }
  if (process.env.VERIFY_FIRST) {   // just the first broken rule, from the run above (for quick guard-by-guard checks)
    const r = all.match(/Invariant (\w+) is violated/)?.[1] || (/Temporal properties were violated/.test(all) ? 'a liveness rule' : '?');
    console.log(`FAIL: ${r} breaks (${((Date.now() - t0) / 1000).toFixed(1)}s)\n${trace(all)}`);
    process.exit(1);
  }
  // Something broke: check each rule on its own so every broken one is reported with its shortest path.
  let n = 0;
  for (const [r, say] of Object.entries(words)) {
    const out = tlc(spec.dir, spec.module, LIVE[r] ? config([], [r]) : config([r], []));
    if (!broke(out)) { console.log(`  ok    ${r}: ${say}`); continue; }
    n++;
    console.log(`  FAIL  ${r}: ${say}\n${trace(out)}`);
  }
  console.log(`\n${n} rule(s) broken. Missing guards: ${Object.keys(present).filter((g) => !present[g]).join(', ') || 'none'}`);
  process.exit(1);
}

module.exports = { run, body };
