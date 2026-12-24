import { describe, expect, test } from 'bun:test';
import { judgeChange } from './protection';

const EXPECTATION = 'tools/verification/scenarios/quota-window-coverage.ts';

describe('a change', () => {
  test.each([
    ['a scenario', EXPECTATION],
    ['a budget', 'tools/verification/measure/budgets.json'],
    ['the measured reference', 'tools/verification/measure/baseline.json'],
    ['an approved difference', 'tools/verification/traceability/approved-changes.json'],
    ['a declared check', 'tools/verification/register/packets/H3.json'],
    ['a receipt', 'tools/verification/register/receipts/H3-001.json'],
  ])('may not alter the product together with %s', (_name, file) => {
    expect(judgeChange(['packages/report-core/src/provider-status.ts', 'docs/guide.md', file])).toEqual({
      code: 'protection.mixed-change',
      product: ['packages/report-core/src/provider-status.ts'],
      verifier: [file],
    });
  });

  test.each([
    'apps/web/src/app.html',
    'crates/engine/src/main.rs',
    'Cargo.toml',
    'flake.nix',
    'bunfig.toml',
    'tools/start-production.ts',
    'tools/build-candidate.ts',
    'tools/build-candidate.test.ts',
    'tools/check-rust-boundaries.ts',
    'tools/check-rust-parity-claims.ts',
    'a-directory-of-tomorrow/README.md',
  ])('of %s is one of the product', (file) => {
    expect(judgeChange([file])).toEqual({ kind: 'product', verifier: [] });
    expect(judgeChange([file, EXPECTATION])).toMatchObject({ code: 'protection.mixed-change' });
  });

  test('of the verifier may bring its documentation and its tools', () => {
    const companions = [
      '.github/workflows/pr-checks.yml',
      'bun.lock',
      'docs/guide.md',
      'package.json',
      'tools/a.ts',
      // Neither builds a candidate nor says what one must be.
      'tools/build-candidates.ts',
      'tools/check-package-boundaries.ts',
    ];
    expect(judgeChange([...companions, EXPECTATION])).toEqual({ kind: 'verifier', verifier: [EXPECTATION] });
    expect(judgeChange(companions)).toEqual({ kind: 'unrelated', verifier: [] });
  });
});
