import { expect, test } from 'bun:test';
import { buildDeployMasks } from './build-deploy-masks.ts';

test('it masks each named value and no other value of the environment', () => {
  const masks = buildDeployMasks(['ONIDEL_API_KEY', 'PULUMI_CONFIG_PASSPHRASE'], {
    PATH: '/usr/bin:/bin',
    ONIDEL_API_KEY: 'onidel-key-1234',
    PULUMI_CONFIG_PASSPHRASE: 'pass=phrase-5678',
  });

  expect(masks).toStrictEqual(['::add-mask::onidel-key-1234\n', '::add-mask::pass=phrase-5678\n']);
});

test('it masks a value of several lines whole, escaped for a workflow command', () => {
  const masks = buildDeployMasks(['K3S_KUBECONFIG'], {
    K3S_KUBECONFIG: 'apiVersion: v1\r\n  token: 50%-secret-token\nkind: Config\n',
  });

  expect(masks).toStrictEqual([
    '::add-mask::apiVersion: v1%0D%0A  token: 50%25-secret-token%0Akind: Config%0A\n',
  ]);
});

test('it masks a 4-character value and leaves a 3-character one', () => {
  const masks = buildDeployMasks(['NIXIE_V2_OWNER_NAME', 'TAILSCALE_TAILNET'], {
    NIXIE_V2_OWNER_NAME: 'oak7',
    TAILSCALE_TAILNET: ' - ',
  });

  expect(masks).toStrictEqual(['::add-mask::oak7\n']);
});

test('it names each variable that op left unset', () => {
  const masks = buildDeployMasks(['ONIDEL_API_KEY', 'CLOUDFLARE_API_TOKEN', 'R2_SECRET'], {
    ONIDEL_API_KEY: 'onidel-key-1234',
  });

  expect(masks).toStrictEqual(new Error('op run set no CLOUDFLARE_API_TOKEN, R2_SECRET'));
});
