/**
 * @jest-environment jsdom
 */

import { createMethodGroup, initMethod } from '../src/api';
import { PaymentMethod } from '../src/enums';
import sessionService from '../src/shared/services/session-service';
import { SDK_VERSION } from '../src/constants';
import {
  reportCheckoutLoad,
  resetLoadReportSampling,
} from '../src/utils/load-report';

const renderBehaviour = { fail: false };

jest.mock('../src/primer-wrapper', () =>
  jest.fn(() => ({
    initializeHeadlessCheckout: jest.fn().mockResolvedValue(undefined),
    initMethod: jest.fn(
      async (
        method: string,
        _element: HTMLElement,
        options: {
          onMethodRender: (method: string) => void;
          onMethodRenderError: (method: string) => void;
        }
      ) => {
        if (renderBehaviour.fail) {
          options.onMethodRenderError(method);
          throw new Error('render failed');
        }
        options.onMethodRender(method);
        return { setDisabled: jest.fn(), destroy: jest.fn() };
      }
    ),
    refreshClientSession: jest.fn().mockResolvedValue(undefined),
    destroy: jest.fn().mockResolvedValue(undefined),
    disableButtons: jest.fn(),
  }))
);

jest.mock('../src/skins/card', () =>
  jest.fn(() => ({
    init: jest.fn(),
    getCheckoutOptions: jest.fn(() => ({ cardElements: {} })),
    onInputError: jest.fn(),
    onMethodRender: jest.fn(),
    onDestroy: jest.fn(),
  }))
);

const fetchMock = () => global.fetch as jest.MockedFunction<typeof fetch>;

function json(body: unknown, ok = true): Promise<Response> {
  return Promise.resolve({
    ok,
    status: ok ? 200 : 400,
    json: () => Promise.resolve(body),
  } as Response);
}

let customerSeq = 0;

function respondWithSession() {
  fetchMock().mockImplementation(url => {
    if (String(url).includes('create_client_session')) {
      return json({
        status: 'success',
        data: { client_token: 'ct', order_id: `order-${++customerSeq}` },
      });
    }
    return json({ status: 'success', data: {} });
  });
}

function readyReports(): URL[] {
  return Array.from(document.querySelectorAll('img'))
    .map(img => new URL(img.getAttribute('src') as string))
    .filter(url => url.pathname.endsWith('/ready'));
}

const methodOptions = (meta?: Record<string, string>) => ({
  orgId: 'org_123',
  baseUrl: 'https://api.example.com',
  priceId: 'price_a',
  externalId: `user-${++customerSeq}`,
  meta,
});

beforeEach(() => {
  document.body.innerHTML = '';
  fetchMock().mockReset();
  sessionService.clearCache();
  renderBehaviour.fail = false;
  resetLoadReportSampling(true);
});

afterAll(() => resetLoadReportSampling());

describe('checkout load report', () => {
  test('initMethod reports the method ready once it renders', async () => {
    respondWithSession();

    await initMethod(
      PaymentMethod.APPLE_PAY,
      document.createElement('div'),
      methodOptions()
    );

    const [report, ...rest] = readyReports();
    expect(rest).toHaveLength(0);
    expect(report.origin + report.pathname).toBe(
      'https://api.example.com/sdk_report/org_123/ready'
    );
    expect(report.searchParams.get('outcome')).toBe('ready');
    expect(report.searchParams.get('method')).toBe(PaymentMethod.APPLE_PAY);
    expect(report.searchParams.get('entry')).toBe('initMethod');
    expect(report.searchParams.get('surface')).toBe('npm');
    expect(report.searchParams.get('sdk_version')).toBe(SDK_VERSION);
    expect(
      Number(report.searchParams.get('duration_ms'))
    ).toBeGreaterThanOrEqual(0);
  });

  test('a FunnelFox funnel is told apart by its funnel id', async () => {
    respondWithSession();
    const group = createMethodGroup(methodOptions({ ff_funnel_id: 'fn_1' }));

    await Promise.all(
      [PaymentMethod.APPLE_PAY, PaymentMethod.GOOGLE_PAY].map(method =>
        group.initMethod(method, document.createElement('div'))
      )
    );

    const reports = readyReports();
    expect(reports.map(url => url.searchParams.get('method')).sort()).toEqual(
      [PaymentMethod.APPLE_PAY, PaymentMethod.GOOGLE_PAY].sort()
    );
    for (const report of reports) {
      expect(report.searchParams.get('entry')).toBe('methodGroup');
      expect(report.searchParams.get('surface')).toBe('funnelfox');
      expect(report.searchParams.get('funnel_id')).toBe('fn_1');
    }
  });

  test('a render failure is reported once, as failed', async () => {
    respondWithSession();
    renderBehaviour.fail = true;

    await expect(
      initMethod(
        PaymentMethod.PAYPAL,
        document.createElement('div'),
        methodOptions()
      )
    ).rejects.toThrow();

    const reports = readyReports();
    expect(reports).toHaveLength(1);
    expect(reports[0].searchParams.get('outcome')).toBe('failed');
    expect(reports[0].searchParams.get('method')).toBe(PaymentMethod.PAYPAL);
  });

  test('a session failure before any render is reported for the method', async () => {
    fetchMock().mockImplementation(() =>
      json(
        { status: 'error', error: [{ code: 'bad_price', msg: 'no' }] },
        false
      )
    );

    await expect(
      initMethod(
        PaymentMethod.GOOGLE_PAY,
        document.createElement('div'),
        methodOptions()
      )
    ).rejects.toThrow();

    const reports = readyReports();
    expect(reports).toHaveLength(1);
    expect(reports[0].searchParams.get('outcome')).toBe('failed');
    expect(reports[0].searchParams.get('method')).toBe(
      PaymentMethod.GOOGLE_PAY
    );
  });

  test('nothing is sent when the page is outside the sample', () => {
    resetLoadReportSampling(false);

    reportCheckoutLoad(
      { orgId: 'org_123', entry: 'createCheckout', startedAt: 0 },
      'ready',
      'checkout'
    );

    expect(readyReports()).toHaveLength(0);
  });
});
