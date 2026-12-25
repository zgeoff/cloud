import { defineRig } from '@zgeoff/rig';

// Nix checks and shell scripts run these lanes, and the lint rules hold a TypeScript test with a
// lane's suffix to that lane's limit.
export default defineRig({
  // bunfig.toml's pathIgnorePatterns, less the e2e journey, which rig's e2e lane runs
  ignore: [
    'workers/**',
    'packages/preview/**',
    'packages/files/**',
    'packages/git-mirror/**',
    'deploy/boxxy/**',
  ],

  // the e2e journeys run without the root preload's test network and faker seed
  bunfigs: [{ path: 'scripts/e2e/bunfig.toml', files: ['scripts/e2e/**'] }],
  programs: {
    'build-agent-image': {
      package: 'scripts',
      source: 'build-agent-image.ts',
      build: 'bun build build-agent-image.ts --target=bun --outfile dist/build-agent-image.js',
      artifact: 'dist/build-agent-image.js',
    },
  },
  lanes: {
    nixos: { limit: '1200s' },
    'alert-rules': { limit: '90s' },

    // each case runs the Pulumi CLI and its Kubernetes plugin, which ci:install-pulumi-cli installs
    pulumi: { limit: '60s' },

    // each case starts containers, which a cold host can take minutes over
    images: { limit: '180s' },

    // a case of with-fixture-images.fixtures.test.ts builds both gateway images
    fixtures: { limit: '600s' },
  },
});
