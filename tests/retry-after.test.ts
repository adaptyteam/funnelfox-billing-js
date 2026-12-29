/**
 * @jest-environment jsdom
 */

import APIClient from '../src/api-client';
import { APIError } from '../src/errors';

const refused = (status: number, retryAfter?: string) =>
  ({
    ok: false,
    status,
    headers: new Headers(retryAfter ? { 'Retry-After': retryAfter } : {}),
    json: () =>
      Promise.resolve({ status: 'error', error: [{ msg: 'Rate limit' }] }),
  }) as Response;

const rateLimited = (retryAfter?: string) => refused(429, retryAfter);
const conflict = (retryAfter?: string) => refused(409, retryAfter);

const success = {
  ok: true,
  json: () => Promise.resolve({ status: 'success', data: {} }),
} as Response;

describe('retry after a 429', () => {
  const client = new APIClient({
    baseUrl: 'https://api.example.com',
    orgId: 'org_123',
  });
  const fetchMock = global.fetch as jest.MockedFunction<typeof fetch>;

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test('waits for Retry-After before the next attempt', async () => {
    fetchMock.mockResolvedValueOnce(rateLimited('7'));
    fetchMock.mockResolvedValueOnce(success);
    const request = client.request('/v1/checkout/create_client_session');

    await jest.advanceTimersByTimeAsync(6999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await expect(request).resolves.toEqual({ status: 'success', data: {} });
  });

  test('waits for Retry-After on a 409 too', async () => {
    fetchMock.mockResolvedValueOnce(conflict('3'));
    fetchMock.mockResolvedValueOnce(success);
    const request = client.request('/v1/checkout/create_client_session');

    await jest.advanceTimersByTimeAsync(2999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await expect(request).resolves.toEqual({ status: 'success', data: {} });
  });

  test('caps the 409 wait at 10 s', async () => {
    fetchMock.mockResolvedValueOnce(conflict('3600'));
    fetchMock.mockResolvedValueOnce(success);
    const request = client.request('/v1/checkout/create_client_session');

    await jest.advanceTimersByTimeAsync(10000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await request;
  });

  test('a 409 without the header keeps the usual backoff', async () => {
    fetchMock.mockResolvedValueOnce(conflict());
    fetchMock.mockResolvedValueOnce(success);
    const request = client.request('/v1/checkout/create_client_session');

    await jest.advanceTimersByTimeAsync(1000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await request;
  });

  test('never waits longer than 10 s', async () => {
    fetchMock.mockResolvedValueOnce(rateLimited('3600'));
    fetchMock.mockResolvedValueOnce(success);
    const request = client.request('/v1/checkout/create_client_session');

    await jest.advanceTimersByTimeAsync(10000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await request;
  });

  test('keeps the usual backoff without the header', async () => {
    fetchMock.mockResolvedValueOnce(rateLimited());
    fetchMock.mockResolvedValueOnce(success);
    const request = client.request('/v1/checkout/create_client_session');

    await jest.advanceTimersByTimeAsync(1000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await request;
  });

  test('reports the wait on the error when every attempt is refused', async () => {
    fetchMock.mockResolvedValue(rateLimited('2'));
    const request = client.request('/v1/checkout/create_client_session');
    const rejection = expect(request).rejects.toMatchObject({
      statusCode: 429,
      retryAfterMs: 2000,
    });

    await jest.runAllTimersAsync();
    await rejection;
    await expect(request).rejects.toBeInstanceOf(APIError);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  test.each([
    [429, 'the lost answer to the legacy checkout', true, 0],
    [429, 'the refusal to a caller without a signal', false, 429],
    [400, 'the lost answer to the legacy checkout', true, 0],
    [400, 'the refusal to a caller without a signal', false, 400],
  ])(
    'a %s after a lost create_payment gives %s',
    async (refusal, _, hasSignal, code) => {
      const signal = hasSignal ? new AbortController().signal : undefined;
      fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
      fetchMock.mockResolvedValue(refused(refusal));
      const request = client.createPayment({
        orderId: 'order-1',
        paymentMethodToken: 'token',
        signal,
      } as Parameters<typeof client.createPayment>[0]);
      const caught = request.catch((error: unknown) => error);

      await jest.runAllTimersAsync();
      const error = await caught;
      expect(error instanceof APIError ? error.statusCode : 0).toBe(code);
    }
  );
});
