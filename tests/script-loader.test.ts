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

test('a script given up on is requested again by the next call', async () => {
  document.querySelector(`script[src="${src}"]`)?.remove();
  const loading = new AbortController();
  const hanging = loadScript({ src, signal: loading.signal });
  loading.abort();
  await expect(hanging).rejects.toThrow('Gave up loading script');
  expect(document.querySelector(`script[src="${src}"]`)).toBeNull();
});

test('a loaded script stays when its signal is aborted later', async () => {
  const loading = new AbortController();
  const loaded = loadScript({ src, signal: loading.signal });
  document
    .querySelector(`script[src="${src}"]`)
    ?.dispatchEvent(new Event('load'));
  await loaded;
  loading.abort();
  expect(document.querySelector(`script[src="${src}"]`)).not.toBeNull();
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
