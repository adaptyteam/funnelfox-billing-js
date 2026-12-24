/**
 * @fileoverview Generic script and stylesheet loader utility to reduce bundle size
 */

export interface ScriptOptions {
  id?: string;
  src: string;
  async?: boolean;
  type?: string;
  attributes?: Record<string, string>;
  integrity?: string;
  crossOrigin?: 'anonymous' | 'use-credentials';
  appendTo?: 'head' | 'body';
  /** Gives up on a tag still loading: it is removed, so the next call requests the file again. */
  signal?: AbortSignal;
}

export interface StylesheetOptions {
  href: string;
  integrity?: string;
  crossOrigin?: 'anonymous' | 'use-credentials';
  signal?: AbortSignal;
}

/** A failed or abandoned element left in the page would pass for a loaded one on the next call. */
function settleOnLoad(
  element: HTMLScriptElement | HTMLLinkElement,
  description: string,
  signal: AbortSignal | undefined,
  resolve: () => void,
  reject: (error: Error) => void
) {
  const giveUp = (reason: string) => {
    signal?.removeEventListener('abort', onAbort);
    element.remove();
    reject(new Error(`${reason} ${description}`));
  };
  const onAbort = () => giveUp('Gave up loading');
  signal?.addEventListener('abort', onAbort);
  element.onload = () => {
    signal?.removeEventListener('abort', onAbort);
    resolve();
  };
  element.onerror = () => giveUp('Failed to load');
}

/**
 * Dynamically loads an external script into the document.
 * Checks if script already exists before loading to prevent duplicates.
 *
 * @param options - Script configuration options
 * @returns Promise that resolves when script is loaded or rejects on error
 */
export function loadScript(options: ScriptOptions): Promise<HTMLScriptElement> {
  const {
    id,
    src,
    async = true,
    type = 'text/javascript',
    attributes = {},
    integrity,
    crossOrigin,
    appendTo = 'body',
    signal,
  } = options;

  return new Promise((resolve, reject) => {
    // Check if script already exists (by ID or src)
    let existingScript: HTMLScriptElement | null = null;
    if (id) {
      existingScript = document.getElementById(id) as HTMLScriptElement;
    }
    if (!existingScript) {
      existingScript = document.querySelector(
        `script[src="${src}"]`
      ) as HTMLScriptElement;
    }
    if (existingScript) {
      resolve(existingScript);
      return;
    }

    const script = document.createElement('script');
    if (id) {
      script.id = id;
    }
    script.type = type;
    script.src = src;

    if (async) {
      script.async = true;
    }

    if (integrity) {
      script.integrity = integrity;
    }

    if (crossOrigin) {
      script.crossOrigin = crossOrigin;
    }

    // Set additional attributes
    Object.entries(attributes).forEach(([key, value]) => {
      script.setAttribute(key, value);
    });

    settleOnLoad(
      script,
      `script: ${src}`,
      signal,
      () => resolve(script),
      reject
    );

    const target = appendTo === 'head' ? document.head : document.body;
    target.appendChild(script);
  });
}

/**
 * Dynamically loads an external stylesheet into the document head.
 * Checks if stylesheet already exists before loading to prevent duplicates.
 *
 * @param options - Stylesheet configuration options
 * @returns Promise that resolves when stylesheet is loaded or rejects on error
 */
export function loadStylesheet(
  options: StylesheetOptions
): Promise<HTMLLinkElement> {
  const { href, integrity, crossOrigin, signal } = options;

  return new Promise((resolve, reject) => {
    // Check if stylesheet already exists
    const existingLink = document.querySelector(
      `link[href="${href}"]`
    ) as HTMLLinkElement;
    if (existingLink) {
      resolve(existingLink);
      return;
    }

    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;

    if (integrity) {
      link.integrity = integrity;
    }

    if (crossOrigin) {
      link.crossOrigin = crossOrigin;
    }

    settleOnLoad(
      link,
      `stylesheet: ${href}`,
      signal,
      () => resolve(link),
      reject
    );

    document.head.appendChild(link);
  });
}
