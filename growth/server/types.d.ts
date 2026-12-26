import type { AuthContext, WorkspaceContext } from './lib/auth.ts';

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
      ws?: WorkspaceContext;
      rawBody?: Buffer;
    }
  }
}

export {};
