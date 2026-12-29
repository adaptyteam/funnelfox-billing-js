import { nodeResolve } from '@rollup/plugin-node-resolve';
import babel from '@rollup/plugin-babel';
import terser from '@rollup/plugin-terser';
import typescript from '@rollup/plugin-typescript';
import html from 'rollup-plugin-html';
import postcss from 'rollup-plugin-import-css';
import fs from 'fs';
import path from 'path';

const packageJson = JSON.parse(fs.readFileSync('./package.json', 'utf8'));

const isBetaVersion = version => version.includes('-');
const releaseCdnKey = version => version.split('.')[0];
const betaCdnKey = version => version.replace(/\.\d+$/, '');
const cdnKeyFor = version =>
  isBetaVersion(version) ? betaCdnKey(version) : releaseCdnKey(version);

const cdnBaseUrl = process.env.CDN_BASE_URL;
if (process.env.CI && !cdnBaseUrl) {
  throw new Error(
    'CDN_BASE_URL must be set in CI: without it the /cdn entry is not built'
  );
}
const cdnUrl = `${cdnBaseUrl}/funnelfox-billing/${cdnKeyFor(packageJson.version)}/index.js`;
const primerCheckoutVersion = packageJson.dependencies['@primer-io/primer-js'];
// A release keeps its own folder on the CDN; the major folder changes only when funnels are switched.
const releaseFolder = isBetaVersion(packageJson.version)
  ? betaCdnKey(packageJson.version)
  : packageJson.version;
const primerCheckoutFallbackUrl = cdnBaseUrl
  ? `${cdnBaseUrl}/funnelfox-billing/${releaseFolder}/primer-js-${primerCheckoutVersion}/primer-loader.js`
  : '';
const sdkEntry = path.resolve('src/index.ts');

const banner = `/**
 * ${packageJson.name} v${packageJson.version}
 * JavaScript SDK for Funnelfox billing with Primer integration
 * 
 * @author Funnelfox
 * @license MIT
 */`;

const primerCheckoutModule = path.resolve(
  'src/utils/primer-checkout-module.ts'
);
const primerCheckoutFallbackModule = path.resolve(
  'src/utils/primer-checkout-fallback-url.ts'
);

function primerCheckoutFallback() {
  return {
    name: 'primer-checkout-fallback-url',
    load: id =>
      id === primerCheckoutFallbackModule
        ? `export const PRIMER_CHECKOUT_FALLBACK_URL = ${JSON.stringify(primerCheckoutFallbackUrl)};`
        : null,
  };
}

// The UMD and CDN builds run without the integrator's bundler, so they import primer-js from files shipped next to the SDK.
function primerCheckoutSource(variant) {
  return {
    name: `${variant}-primer-checkout-source`,
    async resolveId(source, importer, options) {
      if (!source.endsWith('/primer-checkout-module')) {
        return null;
      }
      const resolved = await this.resolve(source + '.ts', importer, {
        ...options,
        skipSelf: true,
      });
      if (resolved?.id !== primerCheckoutModule) {
        return null;
      }
      return primerCheckoutModule.replace(/\.ts$/, `.${variant}.ts`);
    },
  };
}

function copyPrimerCheckout(outDir, dirName) {
  const source = path.resolve('node_modules/@primer-io/primer-js');
  return {
    name: 'copy-primer-checkout',
    writeBundle() {
      const target = path.resolve(outDir, dirName);
      fs.cpSync(
        path.join(source, 'dist/primer-loader.js'),
        path.join(target, 'primer-loader.js')
      );
      fs.cpSync(path.join(source, 'dist/chunks'), path.join(target, 'chunks'), {
        recursive: true,
      });
      fs.cpSync(
        path.join(source, 'LICENSE.md'),
        path.join(target, 'LICENSE.md')
      );
    },
  };
}

const commonConfig = {
  input: 'src/index.ts',
  external: ['@primer-io/checkout-web', '@primer-io/primer-js'],
  plugins: [
    typescript({
      tsconfig: './tsconfig.json',
      sourceMap: false,
      declaration: false,
      noEmitOnError: false,
    }),
    nodeResolve({
      browser: true,
      preferBuiltins: false,
    }),
    babel({
      babelHelpers: 'bundled',
      exclude: 'node_modules/**',
      presets: [
        [
          '@babel/preset-env',
          {
            targets: {
              browsers: ['> 1%', 'last 2 versions', 'not dead'],
            },
            modules: false,
          },
        ],
      ],
    }),
    html(),
    postcss({
      inject: true,
    }),
  ],
};

const builds = [
  // UMD build for browser usage
  {
    ...commonConfig,
    plugins: [
      primerCheckoutSource('umd'),
      primerCheckoutFallback(),
      ...commonConfig.plugins,
      copyPrimerCheckout('dist', 'primer-js'),
    ],
    output: {
      file: 'dist/funnelfox-billing.js',
      format: 'umd',
      name: 'FunnelfoxSDK',
      inlineDynamicImports: true,
      banner,
      globals: {
        '@primer-io/checkout-web': 'Primer',
      },
    },
  },

  // UMD minified build
  {
    ...commonConfig,
    output: {
      file: 'dist/funnelfox-billing.min.js',
      format: 'umd',
      name: 'FunnelfoxSDK',
      inlineDynamicImports: true,
      banner,
      globals: {
        '@primer-io/checkout-web': 'Primer',
      },
    },
    plugins: [
      primerCheckoutSource('umd'),
      primerCheckoutFallback(),
      ...commonConfig.plugins,
      terser({
        format: {
          comments: /^!/,
        },
      }),
    ],
  },

  // ES Module build
  {
    ...commonConfig,
    output: {
      format: 'es',
      dir: 'dist',
      entryFileNames: 'funnelfox-billing.esm.js',
      chunkFileNames: 'chunk-[name].[format].js',
      assetFileNames: 'chunk-[name].[format].[ext]',
      banner,
    },
  },

  // CommonJS build
  {
    ...commonConfig,
    output: {
      format: 'cjs',
      dir: 'dist',
      entryFileNames: 'funnelfox-billing.cjs.js',
      chunkFileNames: 'chunk-[name].[format].js',
      assetFileNames: 'chunk-[name].[format].[ext]',
      banner,
      exports: 'auto',
    },
  },
];

const cdnBuilds = [
  {
    ...commonConfig,
    output: {
      dir: 'dist-cdn',
      format: 'es',
      entryFileNames: 'index.js',
      chunkFileNames: 'chunk-[name]-[hash].js',
      banner,
    },
    plugins: [
      primerCheckoutSource('cdn'),
      typescript({
        tsconfig: './tsconfig.json',
        outDir: 'dist-cdn',
        sourceMap: false,
        declaration: false,
        noEmitOnError: false,
      }),
      ...commonConfig.plugins.slice(1),
      terser({
        format: {
          comments: /^!/,
        },
      }),
      copyPrimerCheckout('dist-cdn', `primer-js-${primerCheckoutVersion}`),
    ],
  },

  {
    input: 'src/cdn.ts',
    external: [sdkEntry],
    makeAbsoluteExternalsRelative: false,
    output: {
      file: 'dist/funnelfox-billing.cdn.esm.js',
      format: 'es',
      paths: id => (id === sdkEntry ? cdnUrl : id),
      banner,
    },
    plugins: [
      typescript({
        tsconfig: './tsconfig.json',
        sourceMap: false,
        declaration: false,
        noEmitOnError: false,
      }),
    ],
  },
];

export default cdnBaseUrl ? [...builds, ...cdnBuilds] : builds;
