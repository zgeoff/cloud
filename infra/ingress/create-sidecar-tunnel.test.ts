import { expect, onTestFinished, test } from 'bun:test';
import { isSecret, runtime } from '@pulumi/pulumi';
import { resolveOutput } from '../src/test-utils/resolve-output.ts';
import { createSidecarTunnel } from './create-sidecar-tunnel.ts';

test("it returns the tunnel's connector token as a secret", async () => {
  await runtime.setMocks(
    {
      newResource: () => ({ id: 'atc-tunnel', state: {} }),
      call: () => ({ token: 'atc-tunnel-token-4f2a' }),
    },
    'geoff-cloud',
    'test',
  );

  onTestFinished(() => {
    runtime.resetOptions('', '', -1, '', '', false, '');
  });

  const tunnel = createSidecarTunnel('account', {
    resourceName: 'atc',
    tunnelName: 'geoff-cloud-atc',
  });

  await expect(isSecret(tunnel.tunnelToken)).resolves.toBeTrue();
  await expect(resolveOutput(tunnel.tunnelToken)).resolves.toBe('atc-tunnel-token-4f2a');
});
