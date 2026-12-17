import type { MiddlewareHandler } from 'hono';

export interface AppVariables {
  ownerId: string;
}

/**
 * Multi-user isolation boundary.
 * Phase 1 (personal use): resolves every request to `'local'`.
 * Phase 2 (multi-user): swap this middleware to verify session/JWT and resolve real user ID.
 */
export const authContextMiddleware: MiddlewareHandler<{
  Variables: AppVariables;
}> = async (c, next) => {
  c.set('ownerId', 'local');
  await next();
};
