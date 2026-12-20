# Contributing to 2fang

Thank you for helping make 2fang the simplest, lowest-friction 2FA Chrome extension!

## Public Domain Dedication

2fang is dedicated to the public domain under [The Unlicense](LICENSE). By submitting a pull request or contribution, you agree to release your contribution into the public domain under The Unlicense as well.

## Local Development

```bash
git clone https://github.com/jhammond045/2fang.git
cd 2fang
npm install
npm test
npm run typecheck
npm run build
```

Load `dist/` in Chrome via `chrome://extensions` → **Developer mode** → **Load unpacked**.

## Guidelines

- Keep 2fang **100% local & offline** — never add external network requests, tracking, or remote scripts.
- Keep dependencies minimal and auditable.
- Add Vitest unit tests in `tests/` for OTP, cryptography, URI parsing, domain matching, or DOM selector changes.
- Run `npm run typecheck && npm test && npm run build` before opening a PR.
