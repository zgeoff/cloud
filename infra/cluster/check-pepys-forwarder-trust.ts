import type { Output } from '@pulumi/pulumi';
import { impdTrustDocumentFile } from './build-impd-trust-documents.ts';
import { collectPepysForwarderTrustFailures } from './collect-pepys-forwarder-trust-failures.ts';

// The forwarders' documents once they pass the check against every imp host's, impd's included. A
// failure throws, so it fails the apply before ingest rolls.
export function requirePepysForwarderTrust(
  forwarders: Readonly<Record<string, string>>,
  impDocuments: Readonly<Record<string, string>>,
  impdDocument: string,
): Record<string, string> {
  const failures = collectPepysForwarderTrustFailures(forwarders, {
    ...impDocuments,
    [impdTrustDocumentFile]: impdDocument,
  });

  if (failures.length > 0) {
    throw new Error(`the forwarders' trust documents: ${failures.join('; ')}`);
  }

  return { ...forwarders };
}

// impd's document resolves with its keys, so the check runs then
export function checkPepysForwarderTrust(
  forwarders: Readonly<Record<string, string>>,
  impDocuments: Readonly<Record<string, string>>,
  impdDocument: Output<string>,
): Output<Record<string, string>> {
  return impdDocument.apply((document) =>
    requirePepysForwarderTrust(forwarders, impDocuments, document),
  );
}
