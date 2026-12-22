import { readStubCalls } from '@zgeoff/testing/bin';

// Every call to the stand-ins of the folder, in call order, each as its program and arguments, with
// the name of the switch's snapshot folder under the temp folder's tmp read as SNAPSHOT.
export function readSwitchCalls(stubDirectory: string, tempDirectory: string): string[][] {
  const temp = `${tempDirectory}/tmp/`;

  return readStubCalls(stubDirectory).map((call) => {
    const argv = call.argv.map((arg) =>
      arg.startsWith(temp) ? arg.replace(/^.*?\/tmp\.[A-Za-z0-9]+/u, 'SNAPSHOT') : arg,
    );

    return [call.name, argv].flat();
  });
}
