import { z } from 'zod';

export const ScriptSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  body: z.string().min(1),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});
export type Script = z.infer<typeof ScriptSchema>;

export const CreateScriptBodySchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    body: z.string().trim().min(1).max(20000),
  })
  .strict();

export const UpdateScriptBodySchema = z
  .object({
    title: z.string().trim().min(1).max(120).optional(),
    body: z.string().trim().min(1).max(20000).optional(),
  })
  .strict()
  .refine((body) => body.title !== undefined || body.body !== undefined, {
    message: 'Indica al menos un campo a cambiar.',
  });

export const ScriptListSchema = z.object({
  data: z.array(ScriptSchema),
  total: z.number().int().min(0),
});
