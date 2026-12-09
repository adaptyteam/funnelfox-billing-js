import { LOAD_REPORT_SAMPLE_RATE, SDK_VERSION } from '../constants';
import { sendReportImage } from './error-image';
import type { MetadataType } from '../types';

export type LoadReportEntry = 'createCheckout' | 'initMethod' | 'methodGroup';

export interface LoadReportTarget {
  orgId: string;
  baseUrl?: string;
  entry: LoadReportEntry;
  startedAt: number;
  clientMetadata?: MetadataType;
}

let pageSampled: boolean | undefined;

export function loadReportNow(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function isPageSampled(): boolean {
  if (pageSampled === undefined) {
    pageSampled = Math.random() < LOAD_REPORT_SAMPLE_RATE;
  }
  return pageSampled;
}

export function resetLoadReportSampling(sampled?: boolean): void {
  pageSampled = sampled;
}

export function reportCheckoutLoad(
  target: LoadReportTarget,
  outcome: 'ready' | 'failed',
  method: string,
  code?: string
): void {
  if (!isPageSampled()) {
    return;
  }
  const funnelId = target.clientMetadata?.ff_funnel_id;
  const params = new URLSearchParams({
    outcome,
    method,
    entry: target.entry,
    surface: funnelId ? 'funnelfox' : 'npm',
    duration_ms: String(
      Math.max(0, Math.round(loadReportNow() - target.startedAt))
    ),
    sdk_version: SDK_VERSION,
  });
  if (funnelId) {
    params.append('funnel_id', String(funnelId));
  }
  if (code) {
    params.append('code', code);
  }
  sendReportImage(target.orgId, 'ready', params, target.baseUrl);
}
