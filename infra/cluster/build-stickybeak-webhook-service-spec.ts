import type { input } from '@pulumi/kubernetes/types';
import { stickybeakNames } from '../shared/stickybeak-names.ts';
import { stickybeakLabels } from './build-stickybeak-spec.ts';

// The webhook listener's Service, which the shared tunnel's connector reaches. It is apart from the
// API's, so the public route names nothing that serves the API.
export function buildStickybeakWebhookServiceSpec(): input.core.v1.ServiceSpec {
  return {
    type: 'ClusterIP',
    selector: stickybeakLabels,
    ports: [{ name: 'webhook', port: stickybeakNames.webhookPort, targetPort: 'webhook' }],
  };
}
