import APIClient from '../src/api-client';

const fetchMock = () => global.fetch as jest.MockedFunction<typeof fetch>;

function json(status: number, body: unknown): Response {
  return {
    ok: status < 400,
    status,
    headers: new Headers(),
    json: () => Promise.resolve(body),
  } as Response;
}

const paid = {
  status: 'success',
  data: {
    action_required_token: '',
    checkout_status: 'succeeded',
    failed_message_for_user: '',
    order_id: 'order_1',
  },
};

function keysSent(): unknown[] {
  return fetchMock().mock.calls.map(
    ([, init]) => JSON.parse(String((init as RequestInit).body)).idempotency_key
  );
}

describe('create_payment idempotency key', () => {
  beforeEach(() => {
    fetchMock().mockReset();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test('every resend of one press carries its key, the next press a new one', async () => {
    fetchMock()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue(json(200, paid));
    const apiClient = new APIClient({
      baseUrl: 'https://api.example.com',
      orgId: 'org_1',
    });

    jest.useFakeTimers();
    const first = apiClient.createPayment({
      orderId: 'order_1',
      paymentMethodToken: 'token_1',
    });
    await jest.advanceTimersByTimeAsync(5000);
    await first;
    await apiClient.createPayment({
      orderId: 'order_1',
      paymentMethodToken: 'token_2',
    });

    const keys = keysSent();
    expect(keys).toHaveLength(3);
    expect(keys[0]).toEqual(
      expect.stringMatching(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
      )
    );
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });
});
