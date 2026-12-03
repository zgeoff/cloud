import type { Output } from '@pulumi/pulumi';

// the file name of impd's trust document in a trust folder: the issuer name is the file name
export const impdTrustDocumentFile = 'geoffcloud.json';

// A folder's documents beside impd's own: impd's keys come from impd, so no file in the repo holds
// them, and a rotation of its keys reaches the workloads with the next apply.
export function buildImpdTrustDocuments(
  folderDocuments: Readonly<Record<string, string>>,
  impdDocument: Output<string>,
): Record<string, string | Output<string>> {
  return { ...folderDocuments, [impdTrustDocumentFile]: impdDocument };
}
