// ISO 4217 minor units, the units Billing and Primer send amounts in. Browsers' Intl data differs for some
// currencies (HUF, IDR, COP, PKR, IQD and others show fewer digits there), so it cannot be used to convert.
// Every currency not listed has 2, as in Billing's currency table.
const ISO_MINOR_UNITS: Record<string, number> = {
  BIF: 0,
  CLP: 0,
  DJF: 0,
  GNF: 0,
  ISK: 0,
  JPY: 0,
  KMF: 0,
  KRW: 0,
  PYG: 0,
  RWF: 0,
  UGX: 0,
  VND: 0,
  VUV: 0,
  XAF: 0,
  XOF: 0,
  XPF: 0,
  BHD: 3,
  IQD: 3,
  JOD: 3,
  KWD: 3,
  LYD: 3,
  OMR: 3,
  TND: 3,
};

export function currencyMinorUnits(currency: string): number {
  return ISO_MINOR_UNITS[currency.trim().toUpperCase()] ?? 2;
}

export function fromMinorUnits(minorAmount: number, currency: string): number {
  return minorAmount / 10 ** currencyMinorUnits(currency);
}
