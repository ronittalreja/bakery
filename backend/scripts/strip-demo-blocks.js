// One-off codemod: strip `if (req.isDemo) { ... }` blocks (with brace matching)
const fs = require('fs');
const path = require('path');

const dir = path.join(__dirname, '..', 'controllers');
const routesDir = path.join(__dirname, '..', 'routes');
const files = [
  ...fs.readdirSync(dir).filter(f => f.endsWith('.js')).map(f => path.join(dir, f)),
  ...fs.readdirSync(routesDir).filter(f => f.endsWith('.js')).map(f => path.join(routesDir, f)),
];

// Find the index of the '}' matching the '{' at openIdx, skipping strings/comments
function matchBrace(src, openIdx) {
  let depth = 0, i = openIdx, n = src.length;
  let state = null; // null | "'" | '"' | '`' | 'line' | 'block'
  while (i < n) {
    const c = src[i], next = src[i + 1];
    if (state === 'line') { if (c === '\n') state = null; i++; continue; }
    if (state === 'block') { if (c === '*' && next === '/') { state = null; i += 2; continue; } i++; continue; }
    if (state === "'" || state === '"' || state === '`') {
      if (c === '\\') { i += 2; continue; }
      if (c === state) state = null;
      i++; continue;
    }
    if (c === '/' && next === '/') { state = 'line'; i += 2; continue; }
    if (c === '/' && next === '*') { state = 'block'; i += 2; continue; }
    if (c === "'" || c === '"' || c === '`') { state = c; i++; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return i; }
    i++;
  }
  return -1;
}

function stripDemoBlocks(src) {
  let removed = 0;
  for (;;) {
    const idx = src.indexOf('if (req.isDemo)');
    if (idx === -1) break;
    const braceIdx = src.indexOf('{', idx);
    if (braceIdx === -1) break;
    const closeIdx = matchBrace(src, braceIdx);
    if (closeIdx === -1) { console.error('  !! unbalanced at', idx); break; }

    // Look at what follows the closing brace
    let j = closeIdx + 1;
    while (j < src.length && /\s/.test(src[j])) j++;
    const rest = src.slice(j);

    if (rest.startsWith('else')) {
      // else if (...) {...}  -> drop "if(req.isDemo){...} else " keep the if-chain
      // else { ... }          -> unwrap: drop "else {" and its matching "}"
      const elseBraceCheck = src.indexOf('{', j);
      const isElseIf = /^else\s+if\b/.test(rest);
      if (isElseIf) {
        // remove from idx through 'else ' keyword, keep 'if (...) {...}'
        const elseKwEnd = j + rest.indexOf('if');
        src = src.slice(0, idx) + src.slice(elseKwEnd);
        removed++;
        continue;
      } else {
        // plain else block: remove "if(req.isDemo){...} else {" opener and the else's closing brace
        const elseOpen = src.indexOf('{', j);
        const elseClose = matchBrace(src, elseOpen);
        if (elseClose === -1) { console.error('  !! else unbalanced'); break; }
        // keep inner content of else, drop surrounding if/else braces
        const inner = src.slice(elseOpen + 1, elseClose);
        src = src.slice(0, idx) + inner + src.slice(elseClose + 1);
        removed++;
        continue;
      }
    } else {
      // standalone if-block: remove entirely (plus trailing newline cleanup later)
      src = src.slice(0, idx) + src.slice(closeIdx + 1);
      removed++;
      continue;
    }
  }
  return { src, removed };
}

for (const file of files) {
  let src = fs.readFileSync(file, 'utf8');
  if (!src.includes('req.isDemo') && !src.includes('demoMode')) continue;
  const { src: out, removed } = stripDemoBlocks(src);
  // remove demoMode require lines
  const cleaned = out
    .split('\n')
    .filter(line => !/require\(['"].*demoMode['"]\)/.test(line))
    .join('\n')
    // collapse 3+ blank lines
    .replace(/\n{3,}/g, '\n\n');
  if (cleaned !== src) {
    fs.writeFileSync(file, cleaned);
    console.log(`${path.basename(file)}: stripped ${removed} demo block(s)`);
  }
}
console.log('DONE');
