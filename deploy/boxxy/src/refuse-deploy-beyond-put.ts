import type { Answer, Call } from '@boxxy/server';

// The deploy caller puts each merged version of hq's deployment, and nothing else.
export function refuseDeployBeyondPut(call: Call, next: () => Promise<Answer>): Promise<Answer> {
  if (call.caller === 'deploy' && call.name !== 'versions.put') {
    return Promise.resolve({
      kind: 'refused',
      reason: 'the deploy caller may call only versions.put',
    });
  }

  return next();
}
