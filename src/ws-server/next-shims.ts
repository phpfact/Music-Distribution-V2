/**
 * Minimal runtime shims for Next.js / React Server modules when bundling the
 * standalone WebSocket server (`src/ws-server/index.ts`) outside Next.js.
 * None of these request-bound helpers are ever invoked at WS runtime because
 * WS uses token-based auth (`resolveLiveSupportActorFromClaims`).
 */
export function cache<T>(fn: T): T {
  return fn;
}

export async function headers(): Promise<Headers> {
  return new Headers();
}

export async function cookies(): Promise<{ get: () => undefined }> {
  return { get: () => undefined };
}

export function redirect(url: string): never {
  throw new Error(`Unexpected Next.js redirect(${url}) in WS runtime`);
}

export function notFound(): never {
  throw new Error("Unexpected Next.js notFound() in WS runtime");
}

export const NextResponse = {};
export const NextRequest = {};
