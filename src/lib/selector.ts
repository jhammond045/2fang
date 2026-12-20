import { normalizeHost, normalizePathname } from './domain.ts';
import type { ExcludedField, FieldBinding, FieldSnapshot } from './types.ts';

export interface ResolvedOtpTarget {
  kind: 'single' | 'segmented';
  elements: HTMLInputElement[];
  primary: HTMLInputElement;
}

const DISALLOWED_INPUT_TYPES = new Set([
  'hidden',
  'submit',
  'button',
  'reset',
  'checkbox',
  'radio',
  'file',
  'image',
  'range',
  'color',
  'date',
  'datetime-local',
  'month',
  'week',
  'time',
]);

const OTP_HINT_REGEX =
  /\b(otp|totp|2fa|mfa|two[_\-\s]?factor|authenticator|auth[_\-\s]?code|verification[_\-\s]?code|security[_\-\s]?code|one[_\-\s]?time|passcode|token|pin|code)\b/i;

const NON_OTP_HINT_REGEX =
  /\b(email|e-mail|username|user[_\-\s]?name|login|password|passwd|search|query|phone|tel|address|zip|postal|city|state|country|card|cvv|cvc|promo|coupon|discount)\b/i;

function cssEscape(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replace(/([^\w-])/g, '\\$1');
}

export function isEditableOtpInput(el: EventTarget | null): el is HTMLInputElement {
  if (!el || typeof el !== 'object' || (el as Element).tagName !== 'INPUT') return false;
  const input = el as HTMLInputElement;
  if (input.disabled || input.readOnly) return false;
  const type = (input.type || 'text').toLowerCase();
  if (DISALLOWED_INPUT_TYPES.has(type)) return false;
  return true;
}

export function isElementVisible(el: HTMLElement): boolean {
  if (!el.isConnected) return false;
  if (el.hidden) return false;
  const style = el.ownerDocument.defaultView?.getComputedStyle(el);
  if (style) {
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
      return false;
    }
  }
  // In real browsers, check layout box; in JSDOM getBoundingClientRect returns 0x0, so allow if JSDOM
  const rect = el.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) {
    const ua = el.ownerDocument.defaultView?.navigator?.userAgent ?? '';
    if (!ua.includes('jsdom')) {
      return false;
    }
  }
  return true;
}

function isUniqueSelector(doc: Document, selector: string, target: Element): boolean {
  try {
    const matches = doc.querySelectorAll(selector);
    return matches.length === 1 && matches[0] === target;
  } catch {
    return false;
  }
}

/**
 * Detect whether an id looks auto-generated/volatile (e.g. React `:r1:`, Ember `ember123`, UUIDs).
 */
function looksVolatileId(id: string): boolean {
  if (!id) return true;
  if (/^:r[0-9a-z]+:$/i.test(id)) return true;
  if (/^(ember|mui|radix|headlessui|rc_select|react-aria)[-_:]?\d+/i.test(id)) return true;
  if (/[0-9a-f]{8}-[0-9a-f]{4}-/i.test(id)) return true;
  if (/\d{6,}/.test(id)) return true;
  return false;
}

/**
 * Generate a resilient, concise CSS selector for an element.
 */
export function buildCssSelector(el: Element): string {
  const doc = el.ownerDocument;
  const tag = el.tagName.toLowerCase();

  // 1. Stable ID
  if (el.id && !looksVolatileId(el.id)) {
    const byId = `#${cssEscape(el.id)}`;
    if (isUniqueSelector(doc, byId, el)) return byId;
  }

  // 2. data-testid / data-qa / data-cy
  for (const attr of ['data-testid', 'data-test-id', 'data-qa', 'data-cy']) {
    const val = el.getAttribute(attr);
    if (val) {
      const sel = `${tag}[${attr}="${cssEscape(val)}"]`;
      if (isUniqueSelector(doc, sel, el)) return sel;
    }
  }

  // 3. name attribute (very stable for forms)
  const name = el.getAttribute('name');
  if (name) {
    const sel = `${tag}[name="${cssEscape(name)}"]`;
    if (isUniqueSelector(doc, sel, el)) return sel;
  }

  // 4. autocomplete="one-time-code"
  const autocomplete = el.getAttribute('autocomplete');
  if (autocomplete === 'one-time-code') {
    const sel = `${tag}[autocomplete="one-time-code"]`;
    if (isUniqueSelector(doc, sel, el)) return sel;
  }

  // 5. aria-label
  const ariaLabel = el.getAttribute('aria-label');
  if (ariaLabel && ariaLabel.length <= 64) {
    const sel = `${tag}[aria-label="${cssEscape(ariaLabel)}"]`;
    if (isUniqueSelector(doc, sel, el)) return sel;
  }

  // 6. Structural path up to nearest stable ancestor (or body)
  const parts: string[] = [];
  let current: Element | null = el;

  while (current && current !== doc.body && current !== doc.documentElement) {
    const cTag = current.tagName.toLowerCase();

    if (current !== el && current.id && !looksVolatileId(current.id)) {
      parts.unshift(`#${cssEscape(current.id)}`);
      const candidate = parts.join(' > ');
      if (isUniqueSelector(doc, candidate, el)) return candidate;
      break;
    }

    let segment = cTag;
    const cName = current.getAttribute('name');
    if (cName) {
      segment += `[name="${cssEscape(cName)}"]`;
    } else if (current.parentElement) {
      const sameTagSiblings = Array.from(current.parentElement.children).filter(
        (child) => child.tagName === current!.tagName,
      );
      if (sameTagSiblings.length > 1) {
        const index = sameTagSiblings.indexOf(current) + 1;
        segment += `:nth-of-type(${index})`;
      }
    }

    parts.unshift(segment);
    const candidate = parts.join(' > ');
    if (isUniqueSelector(doc, candidate, el)) return candidate;

    current = current.parentElement;
    if (parts.length >= 6) break;
  }

  return parts.join(' > ');
}

/**
 * Snapshot distinguishing attributes of an input for resilient fallback resolution.
 */
export function snapshotField(input: HTMLInputElement): FieldSnapshot {
  return {
    tagName: input.tagName.toLowerCase(),
    id: input.id || undefined,
    name: input.name || undefined,
    type: input.type || undefined,
    autocomplete: input.getAttribute('autocomplete') || undefined,
    placeholder: input.placeholder || undefined,
    ariaLabel: input.getAttribute('aria-label') || undefined,
    inputMode: input.getAttribute('inputmode') || input.inputMode || undefined,
    maxLength: input.maxLength > 0 ? input.maxLength : undefined,
    dataTestId:
      input.getAttribute('data-testid') ||
      input.getAttribute('data-test-id') ||
      undefined,
  };
}

/**
 * Detect if an input belongs to a segmented multi-box OTP widget (e.g. 6 individual 1-char boxes).
 * Returns the ordered array of inputs if detected, otherwise null.
 */
export function detectSegmentedGroup(input: HTMLInputElement): HTMLInputElement[] | null {
  const isSingleCharCandidate = (el: HTMLInputElement): boolean => {
    if (!isEditableOtpInput(el)) return false;
    const t = (el.type || 'text').toLowerCase();
    if (!['text', 'tel', 'number', 'password'].includes(t)) return false;
    // maxLength === 1 is the classic signal, or very narrow box with numeric inputMode
    if (el.maxLength === 1) return true;
    const aria = (el.getAttribute('aria-label') || '').toLowerCase();
    if (/digit\s*\d|character\s*\d|code\s*\d/i.test(aria)) return true;
    return false;
  };

  if (!isSingleCharCandidate(input)) return null;

  // Walk up to 3 ancestor levels to find a tight container holding 4..8 matching single-char inputs
  let ancestor: Element | null = input.parentElement;
  for (let depth = 0; depth < 3 && ancestor && ancestor !== input.ownerDocument.body; depth++) {
    const inputs = Array.from(ancestor.querySelectorAll('input')).filter(
      (el) => isSingleCharCandidate(el) && isElementVisible(el),
    );
    if (inputs.length >= 4 && inputs.length <= 8 && inputs.includes(input)) {
      // Ensure this container doesn't ALSO contain unrelated form fields like email/password
      const allVisibleInputs = Array.from(ancestor.querySelectorAll('input')).filter(
        (el) => isEditableOtpInput(el) && isElementVisible(el),
      );
      if (allVisibleInputs.length === inputs.length) {
        return inputs;
      }
    }
    ancestor = ancestor.parentElement;
  }

  return null;
}

/**
 * Build a FieldBinding object from a real DOM input element.
 */
export function createFieldBindingFromElement(
  input: HTMLInputElement,
  pageUrl: string,
  autoFill: boolean,
): FieldBinding {
  const url = new URL(pageUrl);
  const host = normalizeHost(url.hostname);
  const pathPattern = normalizePathname(url.pathname);
  const segmented = detectSegmentedGroup(input);
  const now = Date.now();

  if (segmented && segmented.length >= 4) {
    const primary = segmented[0];
    const container = findCommonAncestor(segmented);
    return {
      id: generateId(),
      host,
      pathPattern,
      selector: buildCssSelector(primary),
      inputKind: 'segmented',
      segmentedSelectors: segmented.map((el) => buildCssSelector(el)),
      containerSelector: container ? buildCssSelector(container) : undefined,
      segmentCount: segmented.length,
      attributes: snapshotField(primary),
      autoFill,
      createdAt: now,
      lastUsedAt: now,
    };
  }

  return {
    id: generateId(),
    host,
    pathPattern,
    selector: buildCssSelector(input),
    inputKind: 'single',
    attributes: snapshotField(input),
    autoFill,
    createdAt: now,
    lastUsedAt: now,
  };
}

function findCommonAncestor(elements: Element[]): Element | null {
  if (!elements.length) return null;
  let candidate: Element | null = elements[0].parentElement;
  while (candidate) {
    if (elements.every((el) => candidate!.contains(el))) {
      return candidate;
    }
    candidate = candidate.parentElement;
  }
  return null;
}

function generateId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `b_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Resolve a saved FieldBinding back into live DOM element(s) on the current page.
 */
export function resolveBinding(
  binding: FieldBinding,
  doc: Document = document,
): ResolvedOtpTarget | null {
  // 1. Segmented group resolution
  if (binding.inputKind === 'segmented') {
    // 1a. Try exact segmented selectors
    if (binding.segmentedSelectors && binding.segmentedSelectors.length >= 4) {
      const resolved: HTMLInputElement[] = [];
      for (const sel of binding.segmentedSelectors) {
        try {
          const el = doc.querySelector(sel);
          if (isEditableOtpInput(el) && isElementVisible(el)) {
            resolved.push(el);
          }
        } catch {
          // ignore malformed selector
        }
      }
      if (resolved.length === binding.segmentedSelectors.length) {
        return { kind: 'segmented', elements: resolved, primary: resolved[0] };
      }
    }

    // 1b. Try containerSelector
    if (binding.containerSelector) {
      try {
        const container = doc.querySelector(binding.containerSelector);
        if (container) {
          const inputs = Array.from(container.querySelectorAll('input')).filter(
            (el) => isEditableOtpInput(el) && isElementVisible(el),
          );
          if (
            inputs.length >= 4 &&
            (!binding.segmentCount || inputs.length === binding.segmentCount)
          ) {
            return { kind: 'segmented', elements: inputs, primary: inputs[0] };
          }
        }
      } catch {
        // ignore
      }
    }

    // 1c. Try primary selector and re-detect segmented group
    try {
      const primary = doc.querySelector(binding.selector);
      if (isEditableOtpInput(primary) && isElementVisible(primary)) {
        const group = detectSegmentedGroup(primary);
        if (group && group.length >= 4) {
          return { kind: 'segmented', elements: group, primary: group[0] };
        }
      }
    } catch {
      // ignore
    }
  }

  // 2. Single input resolution via primary selector
  try {
    const direct = doc.querySelector(binding.selector);
    if (isEditableOtpInput(direct) && isElementVisible(direct)) {
      // Check if page upgraded to segmented
      const group = detectSegmentedGroup(direct);
      if (group && group.length >= 4) {
        return { kind: 'segmented', elements: group, primary: group[0] };
      }
      return { kind: 'single', elements: [direct], primary: direct };
    }
  } catch {
    // ignore invalid selector
  }

  // 3. Resilient fallback via attribute snapshot matching
  const candidates = Array.from(doc.querySelectorAll('input')).filter(
    (el) => isEditableOtpInput(el) && isElementVisible(el),
  );
  let bestEl: HTMLInputElement | null = null;
  let bestScore = 0;
  const attrs = binding.attributes;

  for (const el of candidates) {
    let score = 0;
    if (attrs.dataTestId && el.getAttribute('data-testid') === attrs.dataTestId) score += 60;
    if (attrs.name && el.name === attrs.name) score += 50;
    if (attrs.id && !looksVolatileId(attrs.id) && el.id === attrs.id) score += 50;
    if (attrs.autocomplete && el.getAttribute('autocomplete') === attrs.autocomplete) score += 35;
    if (attrs.ariaLabel && el.getAttribute('aria-label') === attrs.ariaLabel) score += 30;
    if (attrs.placeholder && el.placeholder === attrs.placeholder) score += 20;
    if (attrs.inputMode && el.getAttribute('inputmode') === attrs.inputMode) score += 10;
    if (attrs.maxLength && el.maxLength === attrs.maxLength) score += 10;

    if (score > bestScore) {
      bestScore = score;
      bestEl = el;
    }
  }

  if (bestEl && bestScore >= 40) {
    const group = detectSegmentedGroup(bestEl);
    if (group && group.length >= 4) {
      return { kind: 'segmented', elements: group, primary: group[0] };
    }
    return { kind: 'single', elements: [bestEl], primary: bestEl };
  }

  return null;
}

/**
 * Heuristically detect an OTP input on the current page when no binding exists yet.
 */
export function detectHeuristicOtpTarget(doc: Document = document): ResolvedOtpTarget | null {
  const inputs = Array.from(doc.querySelectorAll('input')).filter(
    (el) => isEditableOtpInput(el) && isElementVisible(el),
  );

  // 1. Explicit autocomplete="one-time-code"
  for (const input of inputs) {
    if ((input.getAttribute('autocomplete') || '').toLowerCase() === 'one-time-code') {
      const group = detectSegmentedGroup(input);
      if (group && group.length >= 4) {
        return { kind: 'segmented', elements: group, primary: group[0] };
      }
      return { kind: 'single', elements: [input], primary: input };
    }
  }

  // 2. Segmented 6-box (or 4-8 box) OTP input
  for (const input of inputs) {
    const group = detectSegmentedGroup(input);
    if (group && (group.length === 6 || group.length === 8 || group.length === 4)) {
      return { kind: 'segmented', elements: group, primary: group[0] };
    }
  }

  // 3. Strong naming / label heuristics (skip password/email/search inputs)
  let bestInput: HTMLInputElement | null = null;
  let bestScore = 0;

  for (const input of inputs) {
    const type = (input.type || 'text').toLowerCase();
    if (type === 'email' || type === 'search' || type === 'url' || type === 'password') {
      continue;
    }

    const associatedLabel = getAssociatedLabelText(input, doc);
    const combined = [
      input.id,
      input.name,
      input.placeholder,
      input.getAttribute('aria-label') || '',
      input.getAttribute('data-testid') || '',
      associatedLabel,
    ].join(' ');

    if (NON_OTP_HINT_REGEX.test(combined) && !OTP_HINT_REGEX.test(combined)) {
      continue;
    }

    let score = 0;
    if (OTP_HINT_REGEX.test(combined)) score += 50;
    if ((input.getAttribute('inputmode') || '').toLowerCase() === 'numeric') score += 15;
    if (input.maxLength === 6 || input.maxLength === 8) score += 20;
    if (type === 'tel' || type === 'number') score += 5;

    if (score > bestScore) {
      bestScore = score;
      bestInput = input;
    }
  }

  if (bestInput && bestScore >= 50) {
    return { kind: 'single', elements: [bestInput], primary: bestInput };
  }

  return null;
}

function getAssociatedLabelText(input: HTMLInputElement, doc: Document): string {
  const parts: string[] = [];
  if (input.id) {
    try {
      const label = doc.querySelector(`label[for="${cssEscape(input.id)}"]`);
      if (label?.textContent) parts.push(label.textContent.trim());
    } catch {
      // ignore
    }
  }
  const wrappingLabel = input.closest('label');
  if (wrappingLabel?.textContent) {
    parts.push(wrappingLabel.textContent.trim());
  }
  return parts.join(' ');
}

/**
 * Build an ExcludedField descriptor from a DOM input element.
 */
export function createExcludedFieldFromElement(
  input: HTMLInputElement,
  pageUrl: string,
): Omit<ExcludedField, 'id' | 'createdAt'> {
  const url = new URL(pageUrl);
  const segmented = detectSegmentedGroup(input);
  const primary = segmented ? segmented[0] : input;
  return {
    host: normalizeHost(url.hostname),
    pathPattern: normalizePathname(url.pathname),
    selector: buildCssSelector(primary),
    attributes: snapshotField(primary),
  };
}

/**
 * Check whether an OTP target matches any user-excluded field on this page.
 */
export function isTargetExcluded(
  target: ResolvedOtpTarget,
  excludedFields: ExcludedField[],
  doc: Document = document,
): boolean {
  if (!excludedFields.length) return false;
  const primary = target.primary;

  for (const ex of excludedFields) {
    // 1. Direct CSS selector match
    try {
      const matched = doc.querySelector(ex.selector);
      if (matched && (matched === primary || target.elements.includes(matched as HTMLInputElement))) {
        return true;
      }
    } catch {
      // ignore invalid selector
    }

    // 2. Fallback attribute identity match
    const attrs = ex.attributes;
    if (attrs.dataTestId && primary.getAttribute('data-testid') === attrs.dataTestId) return true;
    if (attrs.id && !looksVolatileId(attrs.id) && primary.id === attrs.id) return true;
    if (attrs.name && primary.name === attrs.name && (!attrs.type || primary.type === attrs.type)) {
      return true;
    }
    if (attrs.ariaLabel && primary.getAttribute('aria-label') === attrs.ariaLabel) {
      return true;
    }
  }

  return false;
}

/**
 * Set an input's value in a way that works cleanly with React, Vue, Angular, Oracle JET, Svelte, and plain HTML.
 * Dispatches keydown, beforeinput, input, keyup, change, and optionally blur/focusout.
 */
function setNativeInputValue(
  input: HTMLInputElement,
  value: string,
  options: { dispatchBlur?: boolean } = {},
): void {
  const win = input.ownerDocument.defaultView ?? window;
  const proto = win.HTMLInputElement?.prototype ?? HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
  const EventCtor = win.Event ?? Event;
  const InputEventCtor = win.InputEvent ?? EventCtor;
  const KeyEventCtor = win.KeyboardEvent ?? KeyboardEvent;
  const FocusEventCtor = win.FocusEvent ?? EventCtor;

  const lastChar = value.slice(-1) || 'Unidentified';

  input.focus({ preventScroll: true });
  input.dispatchEvent(new KeyEventCtor('keydown', { key: lastChar, bubbles: true, cancelable: true }));

  try {
    input.dispatchEvent(
      new InputEventCtor('beforeinput', {
        bubbles: true,
        cancelable: true,
        data: value,
        inputType: 'insertText',
      }),
    );
  } catch {
    // Some environments don't support InputEvent options
  }

  if (descriptor && typeof descriptor.set === 'function') {
    descriptor.set.call(input, value);
  } else {
    input.value = value;
  }

  try {
    input.dispatchEvent(
      new InputEventCtor('input', {
        bubbles: true,
        cancelable: true,
        data: value,
        inputType: 'insertText',
      }),
    );
  } catch {
    input.dispatchEvent(new EventCtor('input', { bubbles: true }));
  }

  input.dispatchEvent(new KeyEventCtor('keyup', { key: lastChar, bubbles: true, cancelable: true }));
  input.dispatchEvent(new EventCtor('change', { bubbles: true }));

  if (options.dispatchBlur) {
    input.dispatchEvent(new FocusEventCtor('focusout', { bubbles: true }));
    input.dispatchEvent(new FocusEventCtor('blur', { bubbles: false }));
  }
}

/**
 * Read the combined current value of a single or segmented OTP target.
 */
export function readOtpTargetValue(target: ResolvedOtpTarget): string {
  return target.elements.map((el) => el.value).join('').trim();
}

/**
 * Fill an OTP code into either a single input or a segmented multi-box input.
 * Triggers keydown, input, keyup, change, and blur so attached JS validators detect the update.
 */
export function fillOtpIntoTarget(target: ResolvedOtpTarget, code: string): boolean {
  const cleanCode = code.trim();
  if (!cleanCode) return false;

  if (target.kind === 'single') {
    setNativeInputValue(target.primary, cleanCode, { dispatchBlur: true });
    return target.primary.value === cleanCode;
  }

  // Segmented inputs: fill each box with its corresponding character, blurring on the final box
  const boxes = target.elements;
  const chars = cleanCode.split('');
  const count = Math.min(boxes.length, chars.length);

  for (let i = 0; i < count; i++) {
    setNativeInputValue(boxes[i], chars[i], { dispatchBlur: i === count - 1 });
  }

  return boxes.slice(0, count).every((box, i) => box.value === chars[i]);
}
