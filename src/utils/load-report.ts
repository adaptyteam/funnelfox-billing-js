import { LOAD_REPORT_SAMPLE_RATE, SDK_VERSION } from '../constants';
import { sendReportImage } from './error-image';
import type { MetadataType } from '../types';

export type LoadReportEntry =
  | 'createCheckout'
  | 'initMethod'
  | 'methodGroup'
  | 'getAvailablePaymentMethods';

export interface LoadReportTarget {
  orgId: string;
  baseUrl?: string;
  entry: LoadReportEntry;
  startedAt: number;
  clientMetadata?: MetadataType;
}

let pageSampled: boolean | undefined;
let primerFallbackReported = false;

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
  if (isPageSampled()) {
    sendLoadReport(target, outcome, method, code);
  }
}

/** Sent outside the sample: it names an integration whose hosting has to be fixed, and one page load is enough. */
export function reportPrimerFallback(
  target: LoadReportTarget,
  code: string
): void {
  if (!primerFallbackReported) {
    primerFallbackReported = true;
    sendLoadReport(target, 'fallback', 'checkout', code);
  }
}

export function resetPrimerFallbackReport(): void {
  primerFallbackReported = false;
}

function sendLoadReport(
  target: LoadReportTarget,
  outcome: 'ready' | 'failed' | 'fallback',
  method: string,
  code?: string
): void {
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
