import type {
  CheckoutStyle,
  CheckoutTheme,
  HeadlessUniversalCheckoutOptions,
} from '../../types';
import type { BillingApplePayOptions } from '../../types';

export interface ResolvedTheme {
  mode: 'light' | 'dark';
  radius: number;
  accent: string;
  accentContrast: string;
  fg: string;
  muted: string;
  line: string;
  fieldBg: string;
  surface: string;
  error: string;
}

const PALETTE = {
  light: {
    accent: '#111111',
    fg: '#111318',
    muted: '#6b7080',
    line: '#dfe2e8',
    fieldBg: '#ffffff',
    surface: '#f4f5f7',
    error: '#d1333f',
  },
  dark: {
    accent: '#ffffff',
    fg: '#f1f2f5',
    muted: '#9aa0ad',
    line: '#343944',
    fieldBg: '#1b1e25',
    surface: '#22262e',
    error: '#ff6b74',
  },
} as const;

const DEFAULT_RADIUS = 12;
const MAX_RADIUS = 28;

/** Black or white, whichever reads better on the given color. Non-hex colors get white. */
export function contrastText(color: string): string {
  const hex = color.trim().replace('#', '');
  const full =
    hex.length === 3
      ? hex
          .split('')
          .map(c => c + c)
          .join('')
      : hex.slice(0, 6);
  if (!/^[0-9a-f]{6}$/i.test(full)) {
    return '#ffffff';
  }
  const [r, g, b] = [0, 2, 4].map(i => {
    const v = parseInt(full.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luminance > 0.45 ? '#111111' : '#ffffff';
}

const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

function resolveAccent(
  accentColor: string | undefined,
  fallback: string
): string {
  const value = accentColor?.trim();
  if (!value) {
    return fallback;
  }
  // Only hex: anything else could hide the pay button (an invalid color makes its background
  // transparent) or pull an external resource through url().
  if (!HEX_COLOR.test(value)) {
    // eslint-disable-next-line no-console
    console.warn(
      `[funnelfox-billing] theme.accentColor "${value}" is not a hex color (#rgb or #rrggbb), using the default accent`
    );
    return fallback;
  }
  return value;
}

export function resolveTheme(theme?: CheckoutTheme): ResolvedTheme {
  const mode = theme?.mode === 'dark' ? 'dark' : 'light';
  const base = PALETTE[mode];
  const accent = resolveAccent(theme?.accentColor, base.accent);
  const rawRadius = Number(theme?.borderRadius);
  const radius = Number.isFinite(rawRadius)
    ? Math.min(Math.max(Math.round(rawRadius), 0), MAX_RADIUS)
    : DEFAULT_RADIUS;
  return {
    ...base,
    mode,
    radius,
    accent,
    accentContrast: contrastText(accent),
  };
}

/** CSS custom properties set on the template root. */
export function themeCssVariables(t: ResolvedTheme): Record<string, string> {
  return {
    '--ff-accent': t.accent,
    '--ff-accent-contrast': t.accentContrast,
    '--ff-radius': `${t.radius}px`,
    '--ff-fg': t.fg,
    '--ff-muted': t.muted,
    '--ff-line': t.line,
    '--ff-field-bg': t.fieldBg,
    '--ff-surface': t.surface,
    '--ff-error': t.error,
  };
}

/** Style for Primer hosted card inputs (they live in iframes, so CSS cannot reach them). */
export function themeCardInputStyle(t: ResolvedTheme): CheckoutStyle {
  return {
    input: {
      base: {
        height: '48px',
        paddingHorizontal: 14,
        borderRadius: `${t.radius}px`,
        borderWidth: '1px',
        borderStyle: 'solid',
        borderColor: t.line,
        background: t.fieldBg,
        color: t.fg,
        fontSize: '16px',
        placeholder: { color: t.muted },
        focus: { borderColor: t.accent },
      },
      error: {
        borderColor: t.error,
      },
    },
  };
}

/** Text tokens Primer Checkout reads inside its secure card inputs (set on the checkout element). */
export function themePrimerCheckoutTokens(
  t: ResolvedTheme
): Record<string, string> {
  return {
    '--primer-color-text-outlined-default': t.fg,
    '--primer-color-text-placeholder': t.muted,
    '--primer-color-text-negative': t.error,
    '--primer-typography-body-large-size': '16px',
  };
}

/** Wallet button looks that match the theme; client-provided options are merged on top later. */
export function themeWalletOptions(t: ResolvedTheme): {
  applePay: BillingApplePayOptions;
  googlePay: HeadlessUniversalCheckoutOptions['googlePay'];
  paypal: HeadlessUniversalCheckoutOptions['paypal'];
} {
  const dark = t.mode === 'dark';
  return {
    applePay: { buttonStyle: dark ? 'white' : 'black' },
    googlePay: { buttonColor: dark ? 'white' : 'black' },
    paypal: {
      buttonShape: t.radius >= 16 ? 'pill' : 'rect',
      buttonHeight: 48,
    },
  };
}
