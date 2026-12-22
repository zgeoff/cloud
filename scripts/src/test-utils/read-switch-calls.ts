import { readStubCalls } from '@zgeoff/testing/bin';

// Every call to the stand-ins of the folder, in call order, each as its program and arguments, with
// the name of the switch's snapshot folder under the temp folder's tmp read as SNAPSHOT.
export function readSwitchCalls(stubDirectory: string, tempDirectory: string): string[][] {
  const snapshot = `${tempDirectory}/tmp/tmp.`;

  return readStubCalls(stubDirectory).map((call) => {
    const argv = call.argv.map((arg) =>
      arg.startsWith(snapshot)
        ? `SNAPSHOT${arg.slice(snapshot.length).replace(/^[A-Za-z0-9]+/u, '')}`
        : arg,
    );

    return [call.name, argv].flat();
  });
}
