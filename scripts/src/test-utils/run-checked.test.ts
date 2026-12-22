import { expect, test } from 'bun:test';
import { runChecked } from './run-checked.ts';

test('it returns the output of a command that exits 0', async () => {
  await expect(
    runChecked(['sh', '-c', 'cat; echo warned >&2'], { input: 'in\n' }),
  ).resolves.toStrictEqual({
    exitCode: 0,
    stdout: 'in\n',
    stderr: 'warned\n',
  });
});

test('it fails with the status and output of a command that exits non zero', async () => {
  await expect(runChecked(['sh', '-c', 'echo out; echo err >&2; exit 3'])).rejects.toThrow(
    'sh -c echo out; echo err >&2; exit 3 exited 3:\nout\nerr\n',
  );
});
