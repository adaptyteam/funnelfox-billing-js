/**
 * @fileoverview Card brand icons laid over the card number field: the accepted brands while no brand is known,
 * the detected brand once the buyer types.
 */

export type CardBrand =
  | 'VISA'
  | 'MASTERCARD'
  | 'AMEX'
  | 'DISCOVER'
  | 'DINERS_CLUB'
  | 'JCB'
  | 'UNIONPAY'
  | 'MAESTRO';

export const DEFAULT_CARD_BRANDS: CardBrand[] = [
  'VISA',
  'MASTERCARD',
  'AMEX',
  'DISCOVER',
];

const FONT = 'font-family="Arial,Helvetica,sans-serif" font-weight="700"';

const chip = (label: string, body: string, background = '#fff') =>
  `<svg viewBox="0 0 24 16" role="img" aria-label="${label}" focusable="false" xmlns="http://www.w3.org/2000/svg"><rect x=".25" y=".25" width="23.5" height="15.5" rx="2.5" fill="${background}" stroke="#d9dce1" stroke-width=".5"/>${body}</svg>`;

const ICONS: Record<CardBrand, string> = {
  VISA: chip(
    'Visa',
    `<text x="12" y="10.9" text-anchor="middle" font-size="7.4" font-style="italic" ${FONT} fill="#fff">VISA</text>`,
    '#1a1f71'
  ),
  MASTERCARD: chip(
    'Mastercard',
    '<circle cx="9.5" cy="8" r="4.6" fill="#eb001b"/><circle cx="14.5" cy="8" r="4.6" fill="#f79e1b"/><path d="M12 4.14a4.6 4.6 0 0 1 0 7.72 4.6 4.6 0 0 1 0-7.72Z" fill="#ff5f00"/>',
    '#252525'
  ),
  AMEX: chip(
    'American Express',
    `<text x="12" y="10.3" text-anchor="middle" font-size="5.6" ${FONT} fill="#fff">AMEX</text>`,
    '#1f72cd'
  ),
  DISCOVER: chip(
    'Discover',
    `<path d="M10 15.75 23.75 9v4.25a2.5 2.5 0 0 1-2.5 2.5Z" fill="#f48120"/><text x="12" y="8.6" text-anchor="middle" font-size="3.9" ${FONT} fill="#231f20">DISCOVER</text>`
  ),
  DINERS_CLUB: chip(
    'Diners Club',
    '<circle cx="12" cy="8" r="5" fill="#0079be"/><circle cx="12" cy="8" r="3.6" fill="#fff"/><path d="M10.9 5.2v5.6M13.1 5.2v5.6" stroke="#0079be" stroke-width="1.1"/>'
  ),
  JCB: chip(
    'JCB',
    `<rect x="4" y="3" width="5" height="10" rx="1.4" fill="#0e4c96"/><rect x="9.5" y="3" width="5" height="10" rx="1.4" fill="#e21836"/><rect x="15" y="3" width="5" height="10" rx="1.4" fill="#00a14b"/><text x="12" y="9.9" text-anchor="middle" font-size="4.6" letter-spacing="1.6" ${FONT} fill="#fff">JCB</text>`
  ),
  UNIONPAY: chip(
    'UnionPay',
    '<path d="M5.4 3h4.6L8 13H3.4Z" fill="#e21836"/><path d="M10 3h4.6l-2 10H8Z" fill="#00447c"/><path d="M14.6 3h5.2l-2 10h-5.2Z" fill="#007b84"/>'
  ),
  MAESTRO: chip(
    'Maestro',
    '<circle cx="9.5" cy="8" r="4.6" fill="#eb001b"/><circle cx="14.5" cy="8" r="4.6" fill="#00a2e5"/><path d="M12 4.14a4.6 4.6 0 0 1 0 7.72 4.6 4.6 0 0 1 0-7.72Z" fill="#7375cf"/>',
    '#252525'
  ),
};

const BRAND_ALIASES: Record<string, CardBrand> = {
  VISA: 'VISA',
  MASTERCARD: 'MASTERCARD',
  AMEX: 'AMEX',
  AMERICAN_EXPRESS: 'AMEX',
  DISCOVER: 'DISCOVER',
  DINERS: 'DINERS_CLUB',
  DINERS_CLUB: 'DINERS_CLUB',
  JCB: 'JCB',
  UNIONPAY: 'UNIONPAY',
  MAESTRO: 'MAESTRO',
};

/** Primer's network name (`VISA`, `DINERS_CLUB`, or v2 metadata's `american-express`) as a brand we draw. */
export function toCardBrand(
  network: string | null | undefined
): CardBrand | null {
  if (!network) {
    return null;
  }
  const key = network.toUpperCase().replace(/[-\s]/g, '_');
  return BRAND_ALIASES[key] ?? null;
}

/** The `cardBrandIcons` option wins; without it the session's `show_card_brand_icons`; off when neither is set. */
export function resolveCardBrandIcons(
  option: boolean | undefined,
  sessionFlag: boolean | undefined
): boolean {
  if (typeof option === 'boolean') {
    return option;
  }
  return sessionFlag === true;
}

export type CardBrandIconsState = 'row' | 'brand' | 'none';

export interface CardBrandIcons {
  /** The network Primer detected for the typed number; null while there is none. */
  setNetwork(network: string | null | undefined): void;
  readonly state: CardBrandIconsState;
  destroy(): void;
}

export interface CardBrandIconsOptions {
  /**
   * Primer Checkout draws the detected brand inside its own field, so the overlay only covers the empty field and
   * steps aside once a network is detected.
   */
  nativeDetectedIcon?: boolean;
}

const STYLE_ID = 'ff-card-brands-style';
const HOST_CLASS = 'ff-card-brands-host';
const STATE_ATTRIBUTE = 'data-ff-card-brands';

// The hosted input is an iframe that takes no right padding, so the icons sit on top of it. They let every click
// through to the field. Skins size the overlay to their field with --ff-card-brands-field-height and
// --ff-card-brands-inset. While the row is shown on Primer Checkout, its own generic card icon (sized by
// --primer-size-medium in its shadow DOM) is collapsed so the two do not stack.
const STYLE_CSS = `
:where(.${HOST_CLASS}) {
  position: relative;
}
.ff-card-brands {
  position: absolute;
  top: 0;
  right: var(--ff-card-brands-inset, 10px);
  height: var(--ff-card-brands-field-height, 100%);
  display: flex;
  align-items: center;
  gap: 4px;
  pointer-events: none;
  z-index: 2;
}
.ff-card-brands[hidden] {
  display: none;
}
.ff-card-brands svg {
  display: block;
  width: 24px;
  height: 16px;
  flex: none;
}
[${STATE_ATTRIBUTE}='row'] primer-input-card-number {
  --primer-size-medium: 0px;
}
`;

function ensureStyle() {
  if (document.getElementById(STYLE_ID)) {
    return;
  }
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = STYLE_CSS;
  document.head.appendChild(style);
}

export function mountCardBrandIcons(
  container: HTMLElement,
  options: CardBrandIconsOptions = {}
): CardBrandIcons {
  ensureStyle();
  const overlay = document.createElement('span');
  overlay.className = 'ff-card-brands';
  overlay.setAttribute('aria-hidden', 'true');
  const hadHostClass = container.classList.contains(HOST_CLASS);
  container.classList.add(HOST_CLASS);
  container.appendChild(overlay);

  let state: CardBrandIconsState = 'none';
  let shownBrand: CardBrand | null = null;

  const render = (nextState: CardBrandIconsState, brand: CardBrand | null) => {
    if (nextState === state && brand === shownBrand) {
      return;
    }
    state = nextState;
    shownBrand = brand;
    container.setAttribute(STATE_ATTRIBUTE, state);
    if (state === 'row') {
      overlay.innerHTML = DEFAULT_CARD_BRANDS.map(item => ICONS[item]).join('');
    } else if (state === 'brand' && brand) {
      overlay.innerHTML = ICONS[brand];
    } else {
      overlay.innerHTML = '';
    }
    overlay.hidden = state === 'none';
  };

  const setNetwork = (network: string | null | undefined) => {
    if (!network) {
      render('row', null);
      return;
    }
    const brand = options.nativeDetectedIcon ? null : toCardBrand(network);
    render(brand ? 'brand' : 'none', brand);
  };

  setNetwork(null);

  return {
    setNetwork,
    get state() {
      return state;
    },
    destroy: () => {
      overlay.remove();
      container.removeAttribute(STATE_ATTRIBUTE);
      if (!hadHostClass) {
        container.classList.remove(HOST_CLASS);
      }
    },
  };
}
