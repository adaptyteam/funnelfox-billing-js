import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const scriptsDir = path.join(__dirname, '..', 'scripts', 'cdn');
const bucket = 'cdn-bucket';

// Stands in for the aws CLI: s3://<bucket>/<key> is <root>/<bucket>/<key> on disk, and every write is logged.
const fakeAws = `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const root = process.env.FAKE_S3;
const valueFlags = ['--endpoint-url', '--metadata-directive', '--cache-control', '--content-type', '--bucket', '--key'];
const argv = process.argv.slice(2);
const positional = [];
const flags = {};
for (let i = 0; i < argv.length; i++) {
  if (valueFlags.includes(argv[i])) {
    flags[argv[i]] = argv[i + 1];
    i++;
  } else if (!argv[i].startsWith('--')) {
    positional.push(argv[i]);
  }
}
const toLocal = uri => uri.startsWith('s3://') ? path.join(root, uri.slice('s3://'.length)) : uri;
const [service, command, ...rest] = positional;
if (service === 's3api' && command === 'head-object') {
  process.exit(fs.existsSync(path.join(root, flags['--bucket'], flags['--key'])) ? 0 : 254);
}
if (service === 's3' && command === 'cp') {
  const [from, to] = rest;
  if (!fs.existsSync(toLocal(from))) {
    console.error('fatal: ' + from + ' does not exist');
    process.exit(1);
  }
  fs.mkdirSync(path.dirname(toLocal(to)), { recursive: true });
  fs.copyFileSync(toLocal(from), toLocal(to));
  if (to.startsWith('s3://')) {
    fs.appendFileSync(process.env.FAKE_LOG, to.slice('s3://'.length) + '\\n');
  }
  process.exit(0);
}
if (service === 's3' && command === 'ls') {
  if (process.env.FAKE_LS_FAILS) {
    console.error('An error occurred (AccessDenied) when calling the ListObjectsV2 operation');
    process.exit(1);
  }
  const dir = toLocal(rest[0]);
  if (fs.existsSync(dir)) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      console.log(entry.isDirectory() ? '                           PRE ' + entry.name + '/' : '2026-12-14 10:00:00        123 ' + entry.name);
    }
  }
  process.exit(0);
}
console.error('fake aws: unsupported ' + argv.join(' '));
process.exit(2);
`;

let work: string;
let s3Root: string;
let log: string;
let env: NodeJS.ProcessEnv;

const releaseDir = (key: string) =>
  path.join(s3Root, bucket, 'funnelfox-billing', key);

const run = (script: string, args: string[], extraEnv = {}) =>
  spawnSync('bash', [path.join(scriptsDir, script), ...args], {
    env: { ...env, ...extraEnv },
    encoding: 'utf8',
  });

const writeFiles = (dir: string, files: Record<string, string>) => {
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  }
};

const readTree = (dir: string): Record<string, string> => {
  const tree: Record<string, string> = {};
  const walk = (current: string) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else {
        tree[path.relative(dir, full)] = fs.readFileSync(full, 'utf8');
      }
    }
  };
  walk(dir);
  return tree;
};

const uploadRelease = (version: string) => {
  const dist = path.join(work, `dist-${version}`);
  writeFiles(dist, {
    'index.js': `index ${version}`,
    [`chunk-card-${version}.js`]: `chunk ${version}`,
    'primer-js/primer-loader.js': `loader ${version}`,
    [`primer-js/chunks/primer-${version}.js`]: `primer chunk ${version}`,
    'primer-js/LICENSE.md': 'license',
  });
  const result = run(
    'upload.sh',
    [version, version, 'public, max-age=31536000, immutable'],
    { DIST: dist }
  );
  expect(result.stderr).toBe('');
  expect(result.status).toBe(0);
};

const switchTo = (version: string) => {
  fs.writeFileSync(log, '');
  return run('switch.sh', [version]);
};

const writesTo = (key: string) =>
  fs
    .readFileSync(log, 'utf8')
    .split('\n')
    .filter(line => line.startsWith(`${bucket}/funnelfox-billing/${key}/`));

beforeEach(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), 'cdn-scripts-'));
  s3Root = path.join(work, 's3');
  log = path.join(work, 'writes.log');
  fs.mkdirSync(path.join(work, 'bin'));
  fs.writeFileSync(path.join(work, 'bin', 'aws'), fakeAws, { mode: 0o755 });
  fs.writeFileSync(log, '');
  env = {
    ...process.env,
    PATH: `${path.join(work, 'bin')}:${process.env.PATH}`,
    FAKE_S3: s3Root,
    FAKE_LOG: log,
    R2_BUCKET: bucket,
    R2_ENDPOINT: 'https://r2.example',
  };
});

afterEach(() => {
  fs.rmSync(work, { recursive: true, force: true });
});

describe('CDN upload and switch', () => {
  it('lists every file of the release in meta.json', () => {
    uploadRelease('0.19.0');

    const meta = JSON.parse(
      fs.readFileSync(path.join(releaseDir('0.19.0'), 'meta.json'), 'utf8')
    );
    expect(meta.version).toBe('0.19.0');
    expect(meta.files).toEqual([
      'chunk-card-0.19.0.js',
      'index.js',
      'primer-js/LICENSE.md',
      'primer-js/chunks/primer-0.19.0.js',
      'primer-js/primer-loader.js',
    ]);
  });

  it('switches the major to a new release with primer-js, index.js and meta.json last', () => {
    uploadRelease('0.19.0');

    const result = switchTo('0.19.0');

    expect(result.status).toBe(0);
    const major = readTree(releaseDir('0'));
    expect(major['index.js']).toBe('index 0.19.0');
    expect(major['primer-js/primer-loader.js']).toBe('loader 0.19.0');
    expect(major['primer-js/chunks/primer-0.19.0.js']).toBe(
      'primer chunk 0.19.0'
    );
    expect(JSON.parse(major['meta.json']).version).toBe('0.19.0');
    expect(writesTo('0').slice(-2)).toEqual([
      `${bucket}/funnelfox-billing/0/index.js`,
      `${bucket}/funnelfox-billing/0/meta.json`,
    ]);
  });

  it('rolls the major back to a release published before meta.json listed its files', () => {
    writeFiles(releaseDir('0.17.1'), {
      'index.js': 'index 0.17.1',
      'chunk-old.js': 'chunk 0.17.1',
      'meta.json': JSON.stringify({ version: '0.17.1', gitSha: 'abc' }),
    });
    uploadRelease('0.19.0');
    expect(switchTo('0.19.0').status).toBe(0);

    const result = switchTo('0.17.1');

    expect(result.status).toBe(0);
    const major = readTree(releaseDir('0'));
    expect(major['index.js']).toBe('index 0.17.1');
    expect(major['chunk-old.js']).toBe('chunk 0.17.1');
    expect(JSON.parse(major['meta.json']).version).toBe('0.17.1');
  });

  it('leaves the major as it was when the chunks of a legacy release cannot be listed', () => {
    writeFiles(releaseDir('0.17.1'), {
      'index.js': 'index 0.17.1',
      'chunk-old.js': 'chunk 0.17.1',
      'meta.json': JSON.stringify({ version: '0.17.1', gitSha: 'abc' }),
    });
    uploadRelease('0.19.0');
    expect(switchTo('0.19.0').status).toBe(0);
    const before = readTree(releaseDir('0'));
    fs.writeFileSync(log, '');

    const result = run('switch.sh', ['0.17.1'], { FAKE_LS_FAILS: '1' });

    expect(result.status).not.toBe(0);
    expect(writesTo('0')).toEqual([]);
    expect(readTree(releaseDir('0'))).toEqual(before);
  });

  it.each([
    ['is not JSON', '{"version": "0.19.1", "files": ['],
    [
      'belongs to another version',
      JSON.stringify({ version: '0.19.0', files: ['index.js'] }),
    ],
    [
      'lists a path outside the release',
      JSON.stringify({
        version: '0.19.1',
        files: ['index.js', '../0/index.js'],
      }),
    ],
  ])('leaves the major as it was when meta.json %s', (_case, meta) => {
    uploadRelease('0.19.0');
    expect(switchTo('0.19.0').status).toBe(0);
    uploadRelease('0.19.1');
    fs.writeFileSync(path.join(releaseDir('0.19.1'), 'meta.json'), meta);
    const before = readTree(releaseDir('0'));

    const result = switchTo('0.19.1');

    expect(result.status).not.toBe(0);
    expect(writesTo('0')).toEqual([]);
    expect(readTree(releaseDir('0'))).toEqual(before);
  });

  it('leaves the major as it was when a new release misses a file', () => {
    uploadRelease('0.19.0');
    expect(switchTo('0.19.0').status).toBe(0);
    uploadRelease('0.19.1');
    fs.rmSync(path.join(releaseDir('0.19.1'), 'primer-js', 'primer-loader.js'));
    const before = readTree(releaseDir('0'));

    const result = switchTo('0.19.1');

    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain(
      'funnelfox-billing/0.19.1/primer-js/primer-loader.js'
    );
    expect(writesTo('0')).toEqual([]);
    expect(readTree(releaseDir('0'))).toEqual(before);
  });

  it('leaves the major as it was when the upload stopped before meta.json', () => {
    uploadRelease('0.19.0');
    expect(switchTo('0.19.0').status).toBe(0);
    uploadRelease('0.19.1');
    fs.rmSync(path.join(releaseDir('0.19.1'), 'meta.json'));
    const before = readTree(releaseDir('0'));

    const result = switchTo('0.19.1');

    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain('0.19.0');
    expect(writesTo('0')).toEqual([]);
    expect(readTree(releaseDir('0'))).toEqual(before);
  });
});
