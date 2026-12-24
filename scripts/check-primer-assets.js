const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const problems = [];
const checked = [];

const bundlesLoadingPrimer = (outDir, bundles, loaderPath, otherPath = '') => {
  const loading = [];
  for (const bundle of bundles) {
    const source = fs.readFileSync(path.join(root, outDir, bundle), 'utf8');
    if (/import\(\s*["']@primer-io\/primer-js["']\s*\)/.test(source)) {
      problems.push(
        `${outDir}/${bundle} imports @primer-io/primer-js by package name`
      );
    }
    const own = otherPath ? source.replaceAll(otherPath, '') : source;
    if (own.includes(loaderPath)) {
      loading.push(bundle);
    }
  }
  return loading;
};

const resolvesFromPrimerDir = (outDir, dirName) => {
  const primerDir = path.join(root, outDir, dirName);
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
      problems.push(`${outDir}/${dirName}/${file} is missing`);
      continue;
    }
    const source = fs.readFileSync(fullPath, 'utf8');
    for (const match of source.matchAll(
      /(?:from|import)\s*\(?\s*["'](\.\.?\/[^"']+\.js)["']/g
    )) {
      pending.push(path.join(path.dirname(file), match[1]));
    }
  }
  checked.push(`${seen.size} files resolve from ${outDir}/${dirName}`);
};

const shipped = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, '../node_modules/@primer-io/primer-js/package.json'),
    'utf8'
  )
).version;
const pinned = require('../package.json').dependencies['@primer-io/primer-js'];
const cdnPrimerDir = `primer-js-${pinned}`;
const constants = fs.readFileSync(path.join(root, 'src/constants.ts'), 'utf8');
if (!constants.includes(`PRIMER_CHECKOUT_VERSION = '${pinned}'`)) {
  problems.push(
    `PRIMER_CHECKOUT_VERSION in src/constants.ts is not the pinned @primer-io/primer-js ${pinned}`
  );
}

const { version } = require('../package.json');
const releaseFolder = version.includes('-')
  ? version.replace(/\.\d+$/, '')
  : version;
const fallbackPath = `/funnelfox-billing/${releaseFolder}/${cdnPrimerDir}/primer-loader.js`;
const fallbackUrl = `${process.env.CDN_BASE_URL}${fallbackPath}`;

const umdBundles = ['funnelfox-billing.js', 'funnelfox-billing.min.js'];
const umdLoaders = bundlesLoadingPrimer(
  'dist',
  umdBundles,
  'primer-loader.js',
  fallbackUrl
);
for (const missing of umdBundles.filter(
  bundle => !umdLoaders.includes(bundle)
)) {
  problems.push(
    `dist/${missing} does not load Primer Checkout from dist/primer-js`
  );
}
resolvesFromPrimerDir('dist', 'primer-js');

if (
  !process.env.CDN_BASE_URL &&
  bundlesLoadingPrimer('dist', umdBundles, fallbackPath).length > 0
) {
  problems.push(
    'dist was built with CDN_BASE_URL: set the same value for this check'
  );
}
if (process.env.CDN_BASE_URL) {
  const withFallback = bundlesLoadingPrimer('dist', umdBundles, fallbackUrl);
  for (const missing of umdBundles.filter(
    bundle => !withFallback.includes(bundle)
  )) {
    problems.push(`dist/${missing} does not fall back to ${fallbackUrl}`);
  }
}

if (process.env.CDN_BASE_URL && !fs.existsSync(path.join(root, 'dist-cdn'))) {
  problems.push(
    'CDN_BASE_URL is set but dist-cdn is missing: run npm run build'
  );
}
if (fs.existsSync(path.join(root, 'dist-cdn'))) {
  const cdnBundles = fs
    .readdirSync(path.join(root, 'dist-cdn'))
    .filter(file => file.endsWith('.js'));
  const cdnLoaderPath = `${cdnPrimerDir}/primer-loader.js`;
  if (
    bundlesLoadingPrimer('dist-cdn', cdnBundles, cdnLoaderPath).length === 0
  ) {
    problems.push(
      `dist-cdn does not load Primer Checkout from dist-cdn/${cdnPrimerDir}`
    );
  }
  resolvesFromPrimerDir('dist-cdn', cdnPrimerDir);
}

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
