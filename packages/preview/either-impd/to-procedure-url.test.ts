import { expect, test } from 'bun:test';
import { toProcedureURL } from './to-procedure-url.ts';

test("it replaces the procedure and keeps the rest of impd's URL", () => {
  const url = toProcedureURL('https://impd.example.test/prefix/rpc/imps/destroy', 'imps/remove');

  expect(url).toBe('https://impd.example.test/prefix/rpc/imps/remove');
});
