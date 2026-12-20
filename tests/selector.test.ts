import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import {
  buildCssSelector,
  createExcludedFieldFromElement,
  createFieldBindingFromElement,
  detectHeuristicOtpTarget,
  detectSegmentedGroup,
  fillOtpIntoTarget,
  isTargetExcluded,
  readOtpTargetValue,
  resolveBinding,
} from '../src/lib/selector.ts';

function createDom(html: string): Document {
  const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, {
    url: 'https://app.example.com/login/2fa',
  });
  return dom.window.document;
}

describe('DOM selector learning & OTP filling', () => {
  it('builds stable selectors and ignores volatile React IDs', () => {
    const doc = createDom(`
      <form>
        <input id=":r1:" name="totp_code" autocomplete="one-time-code" />
      </form>
    `);
    const input = doc.querySelector('input')!;
    const selector = buildCssSelector(input);
    expect(selector).toBe('input[name="totp_code"]');
  });

  it('remembers a single input and resolves via fallback attributes even if DOM moves', () => {
    const doc1 = createDom(`
      <div id="old-wrapper">
        <input id="otp-box" name="verification_code" autocomplete="one-time-code" placeholder="6-digit code" />
      </div>
    `);
    const input1 = doc1.querySelector('input')!;
    const binding = createFieldBindingFromElement(
      input1,
      'https://app.example.com/login/2fa',
      true,
    );
    expect(binding.inputKind).toBe('single');
    expect(binding.selector).toBe('#otp-box');

    // Simulate a site redesign where the id changed, but name + autocomplete stayed
    const doc2 = createDom(`
      <section class="new-modal">
        <input id="renamed-otp" name="verification_code" autocomplete="one-time-code" />
      </section>
    `);
    const resolved = resolveBinding(binding, doc2);
    expect(resolved).not.toBeNull();
    expect(resolved!.kind).toBe('single');
    expect(resolved!.primary.id).toBe('renamed-otp');

    const events: string[] = [];
    for (const evt of ['keydown', 'input', 'keyup', 'change', 'blur']) {
      resolved!.primary.addEventListener(evt, () => events.push(evt));
    }

    const filled = fillOtpIntoTarget(resolved!, '482913');
    expect(filled).toBe(true);
    expect(readOtpTargetValue(resolved!)).toBe('482913');
    expect(events).toEqual(['keydown', 'input', 'keyup', 'change', 'blur']);
  });

  it('detects, remembers, resolves, and fills 6-box segmented OTP inputs', () => {
    const doc = createDom(`
      <form id="mfa-form">
        <div class="otp-digits" data-testid="otp-group">
          <input type="text" maxlength="1" inputmode="numeric" aria-label="Digit 1" />
          <input type="text" maxlength="1" inputmode="numeric" aria-label="Digit 2" />
          <input type="text" maxlength="1" inputmode="numeric" aria-label="Digit 3" />
          <input type="text" maxlength="1" inputmode="numeric" aria-label="Digit 4" />
          <input type="text" maxlength="1" inputmode="numeric" aria-label="Digit 5" />
          <input type="text" maxlength="1" inputmode="numeric" aria-label="Digit 6" />
        </div>
      </form>
    `);

    const thirdBox = doc.querySelectorAll('input')[2];
    const group = detectSegmentedGroup(thirdBox);
    expect(group).toHaveLength(6);

    const binding = createFieldBindingFromElement(
      thirdBox,
      'https://app.example.com/login/2fa',
      true,
    );
    expect(binding.inputKind).toBe('segmented');
    expect(binding.segmentCount).toBe(6);
    expect(binding.segmentedSelectors).toHaveLength(6);

    const resolved = resolveBinding(binding, doc);
    expect(resolved).not.toBeNull();
    expect(resolved!.kind).toBe('segmented');
    expect(resolved!.elements).toHaveLength(6);

    const filled = fillOtpIntoTarget(resolved!, '904127');
    expect(filled).toBe(true);
    expect(readOtpTargetValue(resolved!)).toBe('904127');
    expect(resolved!.elements.map((el) => el.value)).toEqual(['9', '0', '4', '1', '2', '7']);
  });

  it('heuristically detects OTP fields while ignoring email & password inputs', () => {
    const doc = createDom(`
      <form>
        <input type="email" name="email" placeholder="Email address" />
        <input type="password" name="password" placeholder="Password" />
        <input type="text" name="mfa_code" inputmode="numeric" maxlength="6" placeholder="Enter 2FA code" />
      </form>
    `);
    const target = detectHeuristicOtpTarget(doc);
    expect(target).not.toBeNull();
    expect(target!.primary.name).toBe('mfa_code');
  });

  it('does not falsely match ordinary login forms with no OTP input', () => {
    const doc = createDom(`
      <form>
        <input type="text" name="username" placeholder="Username" />
        <input type="password" name="password" placeholder="Password" />
      </form>
    `);
    expect(detectHeuristicOtpTarget(doc)).toBeNull();
  });

  it('excludes fields marked Not 2FA by selector and fallback attributes', () => {
    const doc = createDom(`
      <form>
        <input id="promo-code" name="coupon_code" type="text" placeholder="Enter code" />
        <input id="real-otp" name="totp_code" type="text" autocomplete="one-time-code" />
      </form>
    `);
    const promo = doc.getElementById('promo-code') as HTMLInputElement;
    const realOtp = doc.getElementById('real-otp') as HTMLInputElement;

    const ex = {
      ...createExcludedFieldFromElement(promo, 'https://app.example.com/checkout'),
      id: 'ex-1',
      createdAt: Date.now(),
    };

    expect(
      isTargetExcluded({ kind: 'single', elements: [promo], primary: promo }, [ex], doc),
    ).toBe(true);
    expect(
      isTargetExcluded({ kind: 'single', elements: [realOtp], primary: realOtp }, [ex], doc),
    ).toBe(false);
  });
});
