import type { CheckoutTemplate } from '../types';

/** Templates served by `skins/templates`. Anything else (including undefined) uses the classic skin. */
export const TEMPLATE_SKIN_NAMES = [
  'express',
  'wallet-first',
  'tiles',
] as const;

export type TemplateSkinName = (typeof TEMPLATE_SKIN_NAMES)[number];

export function isTemplateSkin(
  template: CheckoutTemplate | string | undefined
): template is TemplateSkinName {
  return (TEMPLATE_SKIN_NAMES as readonly string[]).includes(
    template as string
  );
}
