import type { Output } from '@pulumi/pulumi';

export interface BoxxyAlertFeedGrafana {
  readonly url: string;
  readonly token: Output<string>;
}
