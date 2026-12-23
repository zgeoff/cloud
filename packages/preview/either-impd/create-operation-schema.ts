import { z } from 'zod';

const operationErrorSchema = z.object({ code: z.string(), message: z.string() });

const operationSchema = z.object({
  id: z.string(),
  kind: z.literal('imp.create'),
  impId: z.string().nullable(),
  state: z.string(),
  error: operationErrorSchema.nullable(),
});

export const createOperationSchema = z.object({ json: operationSchema });

export type CreateOperation = z.infer<typeof operationSchema>;
