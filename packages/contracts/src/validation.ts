import type { ZodType, z } from 'zod';

/** The part of a Fastify reply this helper needs, so contracts stays framework-free. */
export interface ReplyLike {
  code(statusCode: number): { send(payload: unknown): unknown };
}

/** Parses input with a schema, or answers 400 with the issues and returns undefined. */
export function parseOrReply<T extends ZodType>(
  schema: T,
  input: unknown,
  reply: ReplyLike,
): z.infer<T> | undefined {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  reply.code(400).send({
    error: 'invalid_request',
    issues: result.error.issues.map((issue) => ({
      path: issue.path.join('.'),
      message: issue.message,
    })),
  });
  return undefined;
}
