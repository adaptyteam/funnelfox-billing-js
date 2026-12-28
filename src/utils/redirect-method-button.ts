import { PaymentMethod } from '../enums';

const STYLE_ID = 'ff-redirect-method-button-style';

const STYLES = `
.ff-redirect-method-button {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: 100%;
  height: 54px;
  padding: 0 16px;
  border: 1px solid #d9d9d9;
  border-radius: 28px;
  background: #fff;
  color: #000;
  font: 600 16px/1 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  cursor: pointer;
}
.ff-redirect-method-button:disabled {
  opacity: 0.5;
  cursor: default;
}
.ff-redirect-method-button svg {
  width: 32px;
  height: 28px;
  flex-shrink: 0;
}
.ff-redirect-method-button img {
  width: auto;
  height: 24px;
  max-width: 96px;
  flex-shrink: 0;
  object-fit: contain;
}
`;

const IDEAL_LOGO =
  '<svg viewBox="0 0 32 28" aria-hidden="true" focusable="false"><rect width="32" height="28" rx="5" fill="#CC0066"/><text x="16" y="19" text-anchor="middle" font-family="Arial, sans-serif" font-size="12" font-weight="700" fill="#fff">iD</text></svg>';

const LOGOS: Record<PaymentMethod.ADYEN_IDEAL, string> = {
  [PaymentMethod.ADYEN_IDEAL]: IDEAL_LOGO,
};

function ensureStyles() {
  if (document.getElementById(STYLE_ID)) {
    return;
  }
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = STYLES;
  document.head.appendChild(style);
}

/** Our own button for a redirect method: Primer's redirect managers only start the flow and draw nothing. */
export function renderRedirectMethodButton(
  container: HTMLElement,
  method: PaymentMethod.ADYEN_IDEAL,
  text: string
): HTMLButtonElement {
  ensureStyles();
  const logo = LOGOS[method];
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'ff-redirect-method-button';
  button.dataset.method = method;
  button.innerHTML = logo;
  const label = document.createElement('span');
  label.textContent = text;
  button.appendChild(label);
  container.appendChild(button);
  return button;
}

export function replaceRedirectMethodLogo(
  button: HTMLButtonElement,
  logoUrl: string
) {
  const builtInLogo = button.querySelector('svg');
  if (!builtInLogo) {
    return;
  }
  const logo = document.createElement('img');
  logo.src = logoUrl;
  logo.alt = '';
  logo.setAttribute('aria-hidden', 'true');
  logo.addEventListener('error', () => logo.replaceWith(builtInLogo), {
    once: true,
  });
  builtInLogo.replaceWith(logo);
}
