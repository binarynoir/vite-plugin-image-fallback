/// <reference lib="dom" />
// Browser-only: runs in the page, not at build time.
import { FALLBACK_HEADER, HINT_MARKER, readHint, type ImageFallbackHint } from "./hint.js";
import { enablePopovers } from "./popover.js";

export interface ImageFallbackHintOptions {
  /**
   * Show a placeholder's popover when the mouse hovers it, in addition to
   * click and tap. Set to `false` to turn off hover. Default: `true`.
   */
  hover?: boolean;
  /**
   * Milliseconds the mouse must rest on a placeholder before its popover
   * appears. Moving off it first cancels it, and a click opens it
   * immediately. Set to `0` to show it instantly. Default: `300`.
   */
  hoverDelay?: number;
  /**
   * Let the keyboard reach placeholders: each gets a tab stop, and its popover shows
   * while it has focus. Default: `true`.
   */
  keyboard?: boolean;
  /**
   * Inject the default styles: the dashed outline, the `help` cursor and the
   * popover. Set to `false` to style placeholders (`img[src*="#image-fallback="]`)
   * and `img[data-image-fallback]` (dev placeholders) and
   * `.image-fallback-hint-popover` yourself. Default: `true`.
   */
  injectStyles?: boolean;
  /**
   * Find the dev server's placeholders, which have no hint in their URL: ask
   * the server about each same-origin image with a `HEAD` request (once per
   * URL), and mark the ones it answers with an `X-Image-Fallback` header
   * with a `data-image-fallback` attribute holding the missing path. Each
   * marked image also fires a bubbling `image-fallback` event.
   * Default: `true` on a page served by the Vite dev server, else `false`.
   */
  devPlaceholders?: boolean;
}

/** Set on a dev-server placeholder, holding the missing path. */
const DEV_ATTRIBUTE = "data-image-fallback";
const SELECTOR = `img[src*="#${HINT_MARKER}"], img[${DEV_ATTRIBUTE}]`;
const STYLE_ID = "image-fallback-hint-style";

// Colors fall back to VitePress theme variables, then to neutral values, and
// can be overridden with the --image-fallback-hint-* variables.
const CSS = `
${SELECTOR} {
  cursor: help;
  outline: 2px dashed var(--image-fallback-hint-error, var(--vp-c-danger-1, #e5484d));
  outline-offset: 2px;
}
:is(${SELECTOR}):focus-visible {
  outline: 3px solid var(--vp-c-brand-1, currentColor);
}
.image-fallback-hint-popover {
  position: absolute;
  z-index: 1000;
  box-sizing: border-box;
  max-width: min(24rem, calc(100vw - 1.5rem));
  padding: 0.5rem 0.75rem;
  border: 1px solid var(--image-fallback-hint-popover-border, var(--vp-c-divider, #d0d0d0));
  border-left: 3px solid var(--image-fallback-hint-error, var(--vp-c-danger-1, #e5484d));
  border-radius: 8px;
  background: var(--image-fallback-hint-popover-bg, var(--vp-c-bg-elv, #fff));
  color: var(--image-fallback-hint-popover-fg, var(--vp-c-text-1, #222));
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.18);
  font-size: 0.875rem;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.image-fallback-hint-popover-location {
  margin-bottom: 0.25rem;
  color: var(--vp-c-text-2, #666);
  font-size: 0.75rem;
}
.image-fallback-hint-popover code {
  padding: 0.1em 0.3em;
  border-radius: 4px;
  background: var(--vp-c-mute, rgba(127, 127, 127, 0.15));
  font-size: 0.85em;
}
`;

/** Explains a placeholder: what was missing, and how to fix it. */
export function imageFallbackMessage(hint: ImageFallbackHint): string {
  return `\`${hint.src}\` could not be found, so a placeholder is shown instead. Check the path and the file name, or add the image.`;
}

/** Appends `text` to `parent`, with each `…` span in backticks as a <code>. */
function appendWithCode(parent: HTMLElement, text: string): void {
  text.split("`").forEach((part, index) => {
    if (!part) return;
    if (index % 2 === 0) {
      parent.append(part);
      return;
    }
    const code = document.createElement("code");
    code.textContent = part;
    parent.append(code);
  });
}

/**
 * Whether `image` is a placeholder: a built one, with a hint in its URL, or
 * one from the dev server that `enableImageFallbackHints` has found.
 */
export function isImageFallback(image: Element): boolean {
  return image.matches(SELECTOR);
}

/** What a placeholder records about its missing image, or `null` if it isn't one. */
function hintFor(image: Element): ImageFallbackHint | null {
  const devPath = image.getAttribute(DEV_ATTRIBUTE);
  if (devPath) return { src: devPath };
  return readHint(image.getAttribute("src") ?? "");
}

/** Whether this page was served by the Vite dev server, which injects its client. */
function isViteDevPage(): boolean {
  return !!document.querySelector('script[src*="/@vite/client"]');
}

/**
 * Asks the dev server about each image as it appears or changes, and marks
 * its placeholders. Returns a function that stops watching.
 */
function watchDevPlaceholders(): () => void {
  // One HEAD request per URL: the missing path, or null for a real image.
  const answers = new Map<string, Promise<string | null>>();

  const ask = (url: string): Promise<string | null> => {
    let answer = answers.get(url);
    if (!answer) {
      answer = fetch(url, { method: "HEAD", cache: "no-store" })
        .then((response) => response.headers.get(FALLBACK_HEADER))
        .then((value) => (value ? decodeURIComponent(value) : null))
        .catch(() => null);
      answers.set(url, answer);
    }
    return answer;
  };

  const check = (image: HTMLImageElement): void => {
    const src = image.getAttribute("src");
    if (!src || src.startsWith("data:") || src.includes(`#${HINT_MARKER}`)) return;
    let url: URL;
    try {
      url = new URL(src, document.baseURI);
    } catch {
      return;
    }
    if (url.origin !== window.location.origin) return;
    void ask(url.href).then((missing) => {
      // The image may have moved on to another src while the server answered.
      if (!missing || image.getAttribute("src") !== src) return;
      image.setAttribute(DEV_ATTRIBUTE, missing);
      image.dispatchEvent(
        new CustomEvent("image-fallback", { bubbles: true, detail: { src: missing } }),
      );
    });
  };

  const checkWithin = (node: Node): void => {
    if (node instanceof HTMLImageElement) check(node);
    else if (node instanceof Element) node.querySelectorAll("img").forEach(check);
  };

  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.type === "attributes" && mutation.target instanceof HTMLImageElement) {
        mutation.target.removeAttribute(DEV_ATTRIBUTE);
        check(mutation.target);
      } else {
        mutation.addedNodes.forEach(checkWithin);
      }
    }
  });
  observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["src"],
  });
  checkWithin(document.documentElement);
  return () => observer.disconnect();
}

/** "guide/api.md, line 12", or whichever of the two the hint carries. */
function locationText(hint: ImageFallbackHint): string {
  return [hint.file, hint.line && `line ${hint.line}`].filter(Boolean).join(", ");
}

/**
 * Outlines every placeholder image with a dashed line and explains it in a
 * popover, so readers know an image is missing and authors can see what to
 * fix. The plugin's `hints` option (on by default) records what to show.
 *
 * - **Mouse:** hover a placeholder to show it; click to pin it open.
 * - **Touch:** tap a placeholder to show it.
 * - **Keyboard:** Tab to a placeholder to show it; Enter or Space toggles it.
 * - Tap it again, tap elsewhere, scroll, or press Escape to dismiss.
 *
 * Call once in the browser, in VitePress from your theme's `enhanceApp`:
 *
 * ```ts
 * // .vitepress/theme/index.ts
 * import DefaultTheme from 'vitepress/theme';
 * import { enableImageFallbackHints } from '@binarynoir/vite-plugin-image-fallback/client';
 *
 * export default {
 *   extends: DefaultTheme,
 *   enhanceApp() {
 *     enableImageFallbackHints();
 *   },
 * };
 * ```
 *
 * Returns a function that removes the listeners and any open popover. Safe
 * to call during SSR: it does nothing without a `document`.
 */
export function enableImageFallbackHints(options: ImageFallbackHintOptions = {}): () => void {
  if (typeof document === "undefined" || typeof window === "undefined") return () => {};

  const { hover = true, hoverDelay = 300, keyboard = true, injectStyles = true } = options;
  const devPlaceholders = options.devPlaceholders ?? isViteDevPage();

  if (!document.getElementById(STYLE_ID)) {
    const style = document.createElement("style");
    style.id = STYLE_ID;
    // iOS Safari only dispatches `click` for elements it considers clickable,
    // which a bare <img> isn't, and `cursor: pointer` opts it in. Only touch
    // screens need it, so it is scoped to them and kept with
    // `injectStyles: false`.
    style.textContent =
      `@media (hover: none), (pointer: coarse) {\n  ${SELECTOR} {\n    cursor: pointer !important;\n    -webkit-tap-highlight-color: transparent;\n  }\n}\n` +
      (injectStyles ? CSS : "");
    document.head.appendChild(style);
  }

  const stopPopovers = enablePopovers({
    selector: SELECTOR,
    name: "image-fallback-hint-popover",
    hover,
    hoverDelay,
    keyboard,
    attributes: ["src", DEV_ATTRIBUTE],
    fill(image, popover) {
      const hint = hintFor(image);
      if (!hint) return false;
      const location = locationText(hint);
      if (location) {
        const where = document.createElement("div");
        where.className = "image-fallback-hint-popover-location";
        where.textContent = location;
        popover.append(where);
      }
      const message = document.createElement("div");
      appendWithCode(message, imageFallbackMessage(hint));
      popover.append(message);
      return true;
    },
  });
  const stopWatching = devPlaceholders ? watchDevPlaceholders() : undefined;

  return () => {
    stopWatching?.();
    stopPopovers();
  };
}
