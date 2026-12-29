/**
 * @jest-environment jsdom
 */

// Primer 2.57.3 formatted IDR/RSD wallet totals with 0 decimals (FFB-996); 2.58.0+ uses 2.
jest.mock('../src/utils/script-loader', () => ({
  loadStylesheet: jest.fn(() => Promise.resolve()),
  loadScript: jest.fn(() => {
    (window as unknown as { Primer: unknown }).Primer = {
      createHeadless: jest.fn(),
    };
    return Promise.resolve();
  }),
}));

type Loader = typeof import('../src/utils/primer-loader');
type Wrapper = typeof import('../src/primer-wrapper');
type ScriptLoader = typeof import('../src/utils/script-loader');

let loadPrimerSDK: Loader['loadPrimerSDK'];
let PrimerWrapper: Wrapper['default'];
let loadScript: jest.Mock;
let loadStylesheet: jest.Mock;

beforeEach(() => {
  delete (window as unknown as { Primer?: unknown }).Primer;
  jest.resetModules();
  jest.isolateModules(() => {
    ({ loadPrimerSDK } = jest.requireActual<Loader>(
      '../src/utils/primer-loader'
    ));
    ({ default: PrimerWrapper } = jest.requireActual<Wrapper>(
      '../src/primer-wrapper'
    ));
    const scripts = jest.requireMock<ScriptLoader>(
      '../src/utils/script-loader'
    );
    loadScript = scripts.loadScript as unknown as jest.Mock;
    loadStylesheet = scripts.loadStylesheet as unknown as jest.Mock;
  });
  loadScript.mockClear();
  loadStylesheet.mockClear();
});

test('loads the pinned Primer 2.59.10 with its SRI hash', async () => {
  await loadPrimerSDK();
  expect(loadScript).toHaveBeenCalledWith(
    expect.objectContaining({
      src: 'https://sdk.primer.io/web/v2.59.10/Primer.min.js',
      integrity:
        'sha384-ljZeT03W/Ja1PxE4t71YTBNazrfN4CpSb0LJUdPA/E28Xclgz/WsuM2O6TKwVJxz',
      crossOrigin: 'anonymous',
    })
  );
  expect(loadStylesheet).toHaveBeenCalledWith(
    expect.objectContaining({
      href: 'https://sdk.primer.io/web/v2.59.10/Checkout.css',
    })
  );
});

test('an explicit version is loaded as given, without an integrity hash', async () => {
  await loadPrimerSDK('2.60.0');
  expect(loadScript).toHaveBeenCalledWith(
    expect.objectContaining({
      src: 'https://sdk.primer.io/web/v2.60.0/Primer.min.js',
      integrity: undefined,
    })
  );
});

test('a checkout started after the stylesheet failed requests it again, and the script only once', async () => {
  loadStylesheet.mockRejectedValueOnce(new Error('offline'));

  await expect(new PrimerWrapper().ensurePrimerLoaded()).rejects.toThrow(
    'Failed to load Primer SDK'
  );
  await new PrimerWrapper().ensurePrimerLoaded();
  await new PrimerWrapper().ensurePrimerLoaded();

  expect(loadStylesheet).toHaveBeenCalledTimes(2);
  expect(loadScript).toHaveBeenCalledTimes(1);
});

test('a checkout started while the stylesheet still loads waits for it', async () => {
  let finish: () => void = () => undefined;
  loadStylesheet.mockReturnValueOnce(
    new Promise<void>(resolve => (finish = resolve))
  );
  const first = new PrimerWrapper().ensurePrimerLoaded();
  const onSecondReady = jest.fn();
  const second = new PrimerWrapper().ensurePrimerLoaded().then(onSecondReady);
  await new Promise(resolve => setTimeout(resolve, 0));

  expect(onSecondReady).not.toHaveBeenCalled();
  finish();
  await Promise.all([first, second]);
  expect(loadStylesheet).toHaveBeenCalledTimes(1);
});

test('Primer the page loaded itself is used as it is', async () => {
  (window as unknown as { Primer: unknown }).Primer = {
    createHeadless: jest.fn(),
  };

  await new PrimerWrapper().ensurePrimerLoaded();

  expect(loadScript).not.toHaveBeenCalled();
  expect(loadStylesheet).not.toHaveBeenCalled();
});

test('README and the basic example reference the same Primer version the loader pins', () => {
  // A page that loads Primer itself skips the loader, so a stale tag in the docs keeps the old SDK.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { readFileSync } = require('fs') as typeof import('fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { join } = require('path') as typeof import('path');
  const root = join(__dirname, '..');
  for (const file of ['README.md', 'examples/basic/index.html']) {
    const text = readFileSync(join(root, file), 'utf8');
    const versions = [
      ...text.matchAll(/sdk\.primer\.io\/web\/v([\d.]+)\//g),
    ].map(m => m[1]);
    expect({ file, versions: [...new Set(versions)] }).toEqual({
      file,
      versions: ['2.59.10'],
    });
  }
});
