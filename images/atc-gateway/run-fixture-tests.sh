#!/usr/bin/env bash
# The atc-gateway fixture test: it checks the fixture-image wrapper, then runs the tests of the
# gateway image, the backup, the restore and their helpers against the fixture images. The
# `test-atc-gateway-fixture` job of the main run runs it on a change to any file it reads.
#
#   bash images/atc-gateway/run-fixture-tests.sh
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
bun run test:fixtures scripts/src/test-utils/shell/with-fixture-images.fixtures.test.ts
# shellcheck disable=SC2016 # nothing here expands before the inner shell
bash scripts/src/test-utils/shell/with-fixture-images.sh bash -c '
  bun run test:images scripts/e2e/build-atc-gateway-image.images.test.ts &&
    bun run test:fixtures images/atc-gateway/backup/backup.fixtures.test.ts \
      scripts/e2e/journey-atc-gateway-restore.fixtures.test.ts \
      scripts/src/test-utils/run-backup.fixtures.test.ts \
      scripts/src/test-utils/run-backup-shell.fixtures.test.ts \
      scripts/src/test-utils/start-gateway.fixtures.test.ts \
      scripts/src/test-utils/wait-for-ready.fixtures.test.ts
'
