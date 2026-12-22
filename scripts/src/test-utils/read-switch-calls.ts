import { readStubCalls } from '@zgeoff/testing/bin';

// Every call to the stand-ins of the folder, in call order, each as its program and arguments, with
// the name of the switch's snapshot folder under the temp folder's tmp read as SNAPSHOT.
export function readSwitchCalls(stubDirectory: string, tempDirectory: string): string[][] {
  const temp = RegExp.escape(tempDirectory);

  const snapshot = new RegExp(`^${temp}/tmp/tmp\\.[A-Za-z0-9]+`, 'u');

  return readStubCalls(stubDirectory).map((call) => {
    const argv = call.argv.map((arg) => arg.replace(snapshot, 'SNAPSHOT'));

    return [call.name, argv].flat();
  });
}
