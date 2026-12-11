import type { Image, ImpClient } from '@impz/client';
import { HttpResponse, http } from 'msw';
import type { HttpHandler } from 'msw';
import { z } from 'zod';

type StubImpdImage = Pick<Image, 'name' | 'ref' | 'digest'>;

// The package's impd cannot add an image from a registry and gives each seeded image a digest of
// its own, so a test that needs an add to succeed starts this stand-in.
export interface StubImpdImagesOptions {
  readonly url: string;
  readonly token: string;
  readonly images: readonly StubImpdImage[];
}

export interface StubImpdImages {
  readonly handlers: readonly HttpHandler[];

  // each procedure called, in order, as `images.list` or `images.add <name> <ref>`
  readonly calls: readonly string[];
  readonly images: readonly StubImpdImage[];
}

// impd also adds an image from an imp; the stub takes only an OCI ref, with the name its caller
// gives, and refuses any other body
const addInputSchema = z.object({
  name: z.string(),
  ref: z.string(),
}) satisfies z.ZodType<Parameters<ImpClient['images']['add']>[0]>;

type AddInput = z.infer<typeof addInputSchema>;

// an input with no Date, undefined or other typed value carries no meta entry
const addBodySchema = z.object({ json: addInputSchema, meta: z.array(z.never()).optional() });

// Routes follow imp 3.0.2's caller-contract.ts at POST <url>/rpc/<path>. The stub encodes oRPC 2's
// body by hand, because the repo's own @orpc/client is 1.x for nixie's API: a Date's path sits in
// `meta` under `date` (@orpc/client 2.0.0-beta.52, rpc-json-serializer.js)
export function startStubImpdImages(options: Readonly<StubImpdImagesOptions>): StubImpdImages {
  const calls: string[] = [];
  const images: StubImpdImage[] = [...options.images];

  const isAuthorized = (request: Request) =>
    request.headers.get('authorization') === `Bearer ${options.token}`;

  const answerAdd = (input: AddInput) => {
    calls.push(`images.add ${input.name} ${input.ref}`);

    const image = { name: input.name, ref: input.ref, digest: input.ref.split('@')[1] ?? '' };

    images.push(image);

    return buildRPCAnswer(buildImageRecord(image));
  };

  const handlers = [
    http.post(`${options.url}/rpc/images/list`, (info) => {
      if (!isAuthorized(info.request)) {
        return buildUnauthorizedAnswer();
      }

      calls.push('images.list');

      return buildRPCAnswer(images.map((image) => buildImageRecord(image)));
    }),
    http.post(`${options.url}/rpc/images/add`, async (info) => {
      if (!isAuthorized(info.request)) {
        return buildUnauthorizedAnswer();
      }

      const raw: unknown = await info.request.json();

      const body = addBodySchema.parse(raw);

      return answerAdd(body.json);
    }),
  ];

  return { handlers, calls, images };
}

function buildRPCAnswer(output: Image | readonly Image[]) {
  const meta = Array.isArray(output)
    ? output.map((_image, index) => ['date', index, 'createdAt'])
    : [['date', 'createdAt']];

  return HttpResponse.json({ json: output, meta });
}

function buildImageRecord(image: Readonly<StubImpdImage>): Image {
  return {
    id: `image-${image.name}`,
    name: image.name,
    ref: image.ref,
    digest: image.digest,
    source: 'oci',
    createdAt: new Date('2026-10-01T00:00:00.000Z'),
    sizeBytes: 1_048_576,
    arch: 'x86_64',
    pinned: false,
    aliases: [],
  };
}

// oRPC 2's error body, as ORPCError#toJSON gives it with no data, at the code's HTTP status
function buildUnauthorizedAnswer() {
  return HttpResponse.json(
    { json: { defined: false, code: 'UNAUTHORIZED', message: 'unauthorized' } },
    { status: 401 },
  );
}
