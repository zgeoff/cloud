import { appendFile } from 'node:fs/promises';
import type { StubAnswer, StubCall, StubHandler } from './build-stub-runner.ts';
import type { LoggedCommand } from './find-logged-command.ts';
import { findLoggedCommand } from './find-logged-command.ts';

// Answers the bash call that a logged runner makes with the answer of the first handler that takes
// the command inside it, and writes that answer's output to the log, as the redirection does.
export function createLoggedHandler(...handlers: readonly StubHandler[]): StubHandler {
  const answerCall: StubHandler = (call) => {
    const logged = findLoggedCommand(call.argv);

    return logged === undefined ? undefined : runLogged(handlers, call, logged);
  };

  return answerCall;
}

async function runLogged(
  handlers: readonly StubHandler[],
  call: StubCall,
  logged: LoggedCommand,
): Promise<StubAnswer> {
  const answer = await runFirst(handlers, { ...call, argv: logged.argv });

  const stdout = answer.stdout ?? '';

  await appendFile(logged.logPath, `${logged.keepsStdout ? '' : stdout}${answer.stderr ?? ''}`);

  return { exitCode: answer.exitCode ?? 0, stdout: logged.keepsStdout ? stdout : '' };
}

async function runFirst(handlers: readonly StubHandler[], call: StubCall): Promise<StubAnswer> {
  for (const handler of handlers) {
    const answer = await handler(call);

    if (answer !== undefined) {
      return answer;
    }
  }

  return { exitCode: 97, stderr: `unexpected: ${JSON.stringify(call.argv)}\n` };
}
