const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const problems = [];
const checked = [];

const bundlesLoadingPrimer = (outDir, bundles) => {
  const loading = [];
  for (const bundle of bundles) {
    const source = fs.readFileSync(path.join(root, outDir, bundle), 'utf8');
    if (/import\(\s*["']@primer-io\/primer-js["']\s*\)/.test(source)) {
      problems.push(
        `${outDir}/${bundle} imports @primer-io/primer-js by package name`
      );
    }
    if (source.includes('primer-loader.js')) {
      loading.push(bundle);
    }
  }
  return loading;
};

const resolvesFromPrimerDir = outDir => {
  const primerDir = path.join(root, outDir, 'primer-js');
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
      problems.push(`${outDir}/primer-js/${file} is missing`);
      continue;
    }
    const source = fs.readFileSync(fullPath, 'utf8');
    for (const match of source.matchAll(
      /(?:from|import)\s*\(?\s*["'](\.\.?\/[^"']+\.js)["']/g
    )) {
      pending.push(path.join(path.dirname(file), match[1]));
    }
  }
  checked.push(`${seen.size} files resolve from ${outDir}/primer-js`);
};

const umdBundles = ['funnelfox-billing.js', 'funnelfox-billing.min.js'];
const umdLoaders = bundlesLoadingPrimer('dist', umdBundles);
for (const missing of umdBundles.filter(
  bundle => !umdLoaders.includes(bundle)
)) {
  problems.push(
    `dist/${missing} does not load Primer Checkout from dist/primer-js`
  );
}
resolvesFromPrimerDir('dist');

if (fs.existsSync(path.join(root, 'dist-cdn'))) {
  const cdnBundles = fs
    .readdirSync(path.join(root, 'dist-cdn'))
    .filter(file => file.endsWith('.js'));
  if (bundlesLoadingPrimer('dist-cdn', cdnBundles).length === 0) {
    problems.push(
      'dist-cdn does not load Primer Checkout from dist-cdn/primer-js'
    );
  }
  resolvesFromPrimerDir('dist-cdn');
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
  `Builds ship @primer-io/primer-js ${shipped}: ${checked.join(', ')}`
);
