import { chmod, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface StubRacingRestic {
  // The folder that takes the stand-in, as <bin>/restic.
  readonly bin: string;

  // Each path below is the one the stand-in sees where it runs, such as inside a container.
  readonly realRestic: string;

  readonly raceScript: string;
  readonly state: string;
}

// A /bin/sh restic stand-in that runs the race script once, right before the first `restore` call:
// the one moment no real state reaches. A failed race script's status passes through with no restic
// run; every other call goes to the real restic.
export async function createStubRacingRestic(stub: StubRacingRestic): Promise<void> {
  const path = join(stub.bin, 'restic');

  await writeFile(
    path,
    `#!/bin/sh
case " $* " in
  *" restore "*)
    if [ ! -e "${stub.state}/raced" ]; then
      : > "${stub.state}/raced"
      /bin/sh "${stub.raceScript}" || exit
      echo '["restic-raced"]' >> "${stub.state}/log"
    fi
    ;;
esac
exec "${stub.realRestic}" "$@"
`,
  );

  await chmod(path, 0o755);
}
