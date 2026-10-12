/** A refusal or a precondition the agent can act on: surfaced verbatim as the tool's error text. */
export class ToolError extends Error {}

/**
 * A failed or unusable response from Open WebUI. The message carries only method, path, status
 * and reduced detail, never the upstream body.
 */
export class OwuiHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Open WebUI did not answer: the connection failed or timed out. Names the origin and the cause. */
export class OwuiUnreachableError extends Error {}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
