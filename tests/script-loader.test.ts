/**
 * @jest-environment jsdom
 */

import { loadScript, loadStylesheet } from '../src/utils/script-loader';

const src = 'https://sdk.test/a.js';
const href = 'https://sdk.test/a.css';

test('a script that failed is requested again by the next call', async () => {
  const failed = loadScript({ src });
  document
    .querySelector(`script[src="${src}"]`)
    ?.dispatchEvent(new Event('error'));
  await expect(failed).rejects.toThrow('Failed to load script');

  const retried = loadScript({ src });
  document
    .querySelector(`script[src="${src}"]`)
    ?.dispatchEvent(new Event('load'));
  await expect(retried).resolves.toBeInstanceOf(HTMLScriptElement);
});

test('a stylesheet that failed is requested again by the next call', async () => {
  const failed = loadStylesheet({ href });
  document
    .querySelector(`link[href="${href}"]`)
    ?.dispatchEvent(new Event('error'));
  await expect(failed).rejects.toThrow('Failed to load stylesheet');

  const retried = loadStylesheet({ href });
  document
    .querySelector(`link[href="${href}"]`)
    ?.dispatchEvent(new Event('load'));
  await expect(retried).resolves.toBeInstanceOf(HTMLLinkElement);
});
