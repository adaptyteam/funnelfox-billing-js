const fs = require('fs');
const path = require('path');

const dist = path.join(__dirname, '../dist');
const primerDir = path.join(dist, 'primer-js');
const problems = [];

for (const bundle of ['funnelfox-billing.js', 'funnelfox-billing.min.js']) {
  const source = fs.readFileSync(path.join(dist, bundle), 'utf8');
  if (
    !source.includes('primer-loader.js') ||
    source.includes("import('@primer-io/primer-js')")
  ) {
    problems.push(
      `${bundle} does not load Primer Checkout from dist/primer-js`
    );
  }
}

const pending = ['primer-loader.js'];
const seen = new Set();
while (pending.length > 0) {
  const file = pending.pop();
  if (seen.has(file)) {
    continue;
  }
  seen.add(file);
  const fullPath = path.join(primerDir, file);
  if (!fs.existsSync(fullPath)) {
    problems.push(`dist/primer-js/${file} is missing`);
    continue;
  }
  const source = fs.readFileSync(fullPath, 'utf8');
  for (const match of source.matchAll(
    /(?:from|import)\s*\(?\s*["'](\.\.?\/[^"']+\.js)["']/g
  )) {
    pending.push(path.join(path.dirname(file), match[1]));
  }
}

const shipped = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, '../node_modules/@primer-io/primer-js/package.json'),
    'utf8'
  )
).version;
const pinned = require('../package.json').dependencies['@primer-io/primer-js'];
if (shipped !== pinned) {
  problems.push(
    `dist/primer-js comes from @primer-io/primer-js ${shipped}, the package pins ${pinned}`
  );
}

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(
  `UMD build ships @primer-io/primer-js ${shipped}: ${seen.size} files resolve from dist/primer-js`
);
