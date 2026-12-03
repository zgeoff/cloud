// each stack image's reference with its digest, by the image's name:
// <repository>:<tag>@sha256:<64 hex digits>
export type ImageRefs = Readonly<Record<string, string>>;
