import { expect, test } from 'bun:test';
import { parseProcedure } from './parse-procedure.ts';

test.each([
  'http://127.0.0.1:1/rpc/imps/create',
  'https://impd.example.test/prefix/rpc/imps/create?trace=1',
])('it reads the procedure that %s calls', (url) => {
  const procedure = parseProcedure(url);

  expect(procedure).toBe('imps/create');
});
