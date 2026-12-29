import { isJsonObject } from "../utils/structured-content.js";
import type { MaskingEngine } from "./engine.js";

/** What index.ts passes to a tool handler besides the arguments. */
export interface ToolCallContext {
  /**
   * Masks every string in a value with the request's masking policy; undefined
   * when masking is off. Results are masked as a whole after the handler returns.
   * A handler that returns only part of a text masks the whole value first, so a
   * cut cannot split a secret the rules would match, and returns the result
   * through maskedByHandler so the cut is not masked a second time (only what a
   * JMESPath expression derives from it is).
   */
  readonly maskValue: (<T>(value: T) => T) | undefined;
  /** Optional abort signal from the originating MCP request (e.g. notifications/cancelled). */
  readonly signal?: AbortSignal;
}

export function toolCallContextFor(
  engine: MaskingEngine | undefined,
  signal?: AbortSignal
): ToolCallContext {
  return {
    maskValue: engine ? value => engine.maskValue(value) : undefined,
    ...(signal !== undefined ? { signal } : {}),
  };
}

// Tool results that their handler already masked with ToolCallContext.maskValue.
const handlerMaskedResults = new WeakSet<object>();

export function maskedByHandler<T extends object>(result: T): T {
  handlerMaskedResults.add(result);
  return result;
}

export function isMaskedByHandler(result: unknown): boolean {
  return isJsonObject(result) && handlerMaskedResults.has(result);
}

/** Masks the result of one CLI run. The engine is undefined when masking is off. */
export function maskCliToolResult(
  engine: MaskingEngine | undefined,
  isPlainText: boolean,
  result: unknown
): unknown {
  if (!engine || !isJsonObject(result)) {
    return result;
  }
  return engine.maskToolResult(result, { textFormat: isPlainText ? "plain" : "json" });
}
