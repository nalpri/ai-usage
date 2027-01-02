import { expect, test } from 'bun:test';
import { renderRpcErrorFamiliesModule } from '../scripts/generate-rpc-error-families';
import { webContract } from './contract';
import { rpcErrorFamilies } from './rpc-error-families.generated';
import { rpcProcedureTable } from './rpc-procedure-table';

test('the generated table of error families is exactly what the contract declares (run `bun run generate` if not)', async () => {
  const expected = rpcProcedureTable(webContract);
  const source = await Bun.file(new URL('./rpc-error-families.generated.ts', import.meta.url)).text();

  expect(rpcErrorFamilies).toEqual(
    Object.fromEntries(expected.map(({ errorFamilies, path }) => [path.join('/'), errorFamilies])),
  );
  expect(source).toBe(renderRpcErrorFamiliesModule(expected));
});

test('the pages know each operation by the errors that the server declares for it', async () => {
  // The test `error_families` of `ai-usage-contract` holds this file to the operations of the server.
  const declared = new URL('../../../crates/ai-usage-contract/tests/golden/error-families.json', import.meta.url);

  expect(rpcErrorFamilies).toEqual(await Bun.file(declared).json());
});
