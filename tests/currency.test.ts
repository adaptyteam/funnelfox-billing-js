import { currencyMinorUnits, fromMinorUnits } from '../src/utils/currency';
import { formatCurrencyAmount } from '../src/utils/helpers';

describe('ISO 4217 minor units', () => {
  test.each([
    ['USD', 2],
    ['HUF', 2],
    ['IDR', 2],
    ['COP', 2],
    ['PKR', 2],
    ['JPY', 0],
    ['krw', 0],
    ['IQD', 3],
    ['KWD', 3],
  ])('%s has %i', (currency, digits) => {
    expect(currencyMinorUnits(currency)).toBe(digits);
  });

  test('amounts are converted by them', () => {
    expect(fromMinorUnits(360000, 'HUF')).toBe(3600);
    expect(fromMinorUnits(500, 'JPY')).toBe(500);
    expect(fromMinorUnits(5000000, 'IQD')).toBe(5000);
  });

  test('formatCurrencyAmount shows the real price', () => {
    const huf = new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: 'HUF',
    }).format(3600);
    expect(formatCurrencyAmount(360000, 'huf')).toBe(huf);
  });
});
