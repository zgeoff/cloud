import type { Provider } from '@impz/pulumi';
import type { CustomResourceOptions } from '@pulumi/pulumi';

// how the program came to own a resource: 'adopted' from impd, which held it before the program,
// or 'created' by the program itself
export type ImpdResourceOrigin = 'adopted' | 'created';

// An adopted resource takes over the one impd holds by its name. A removal from the program leaves
// either kind in impd: its holders keep working until an operator removes it on purpose.
export function buildImpdResourceOptions(
  provider: Provider,
  name: string,
  origin: ImpdResourceOrigin,
): CustomResourceOptions {
  return { provider, ...(origin === 'adopted' ? { import: name } : {}), retainOnDelete: true };
}
