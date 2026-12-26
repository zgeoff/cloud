import { z } from 'zod';

export const modelGuestImage = z.string().regex(/^oven\/bun:\w[\w.-]{0,127}@sha256:[a-f0-9]{64}$/u);
