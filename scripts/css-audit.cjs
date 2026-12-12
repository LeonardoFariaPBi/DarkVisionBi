const fs = require('fs');
const path = require('path');

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
}

const files = walk('src').filter((f) => f.endsWith('.tsx'));
const used = new Set();

for (const f of files) {
  const s = fs.readFileSync(f, 'utf8');
  let idx = 0;
  while ((idx = s.indexOf('className=', idx)) !== -1) {
    let j = idx + 'className='.length;
    if (s[j] === '"') {
      const end = s.indexOf('"', j + 1);
      add(s.slice(j + 1, end));
      idx = end + 1;
    } else if (s[j] === "'") {
      const end = s.indexOf("'", j + 1);
      add(s.slice(j + 1, end));
      idx = end + 1;
    } else if (s[j] === '{') {
      // scan balanced braces
      let depth = 0;
      let k = j;
      for (; k < s.length; k++) {
        if (s[k] === '{') depth++;
        else if (s[k] === '}') { depth--; if (depth === 0) break; }
      }
      const inner = s.slice(j + 1, k);
      // extract quoted string literals
      for (const m of inner.matchAll(/'([^']*)'|"([^"]*)"/g)) {
        add(m[1] ?? m[2] ?? '');
      }
      idx = k + 1;
    } else {
      idx = j;
    }
  }
}

function add(raw) {
  for (const c of raw.split(/\s+/)) {
    if (!c) continue;
    if (/[$`{}()<>?=]/.test(c)) continue; // template placeholders / junk
    used.add(c);
  }
}

const css = fs.readFileSync('src/ui/styles.css', 'utf8');
const defined = new Set();
for (const m of css.matchAll(/\.([a-zA-Z][\w-]*)/g)) defined.add(m[1]);

const missing = [...used].filter((c) => !defined.has(c)).sort();
console.log('USED:', used.size);
console.log('MISSING (' + missing.length + '):', JSON.stringify(missing));