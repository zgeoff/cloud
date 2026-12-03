import type { Provider } from '@impz/pulumi';
import type { CustomResourceOptions } from '@pulumi/pulumi';

// Every secret and token here existed in impd before the program, so each adopts the one by its
// name, and a removal from the program leaves it in impd: its holders keep working until an
// operator removes it on purpose.
export function buildImpdResourceOptions(provider: Provider, name: string): CustomResourceOptions {
  return { provider, import: name, retainOnDelete: true };
}
