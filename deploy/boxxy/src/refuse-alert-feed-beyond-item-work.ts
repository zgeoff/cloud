import type { Answer, Call } from '@boxxy/server';
import { alertFeedCaller } from '@zgeoff/boxxy-alert-feed';

const procedures = new Set(['item.list', 'item.why', 'history.pull', 'item.close', 'item.send']);

export function refuseAlertFeedBeyondItemWork(
  call: Call,
  next: () => Promise<Answer>,
): Promise<Answer> {
  if (call.caller === alertFeedCaller && !procedures.has(call.name)) {
    return Promise.resolve({
      kind: 'refused',
      reason:
        'the alert feed caller may call only item.list, item.why, history.pull, item.close and item.send',
    });
  }

  return next();
}
