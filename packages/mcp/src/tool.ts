import { type CallToolResult, type InputRequiredResult, isCallToolResult, isInputRequiredResult } from "@modelcontextprotocol/server";

/*
 * Results of a tool. The SDK turns an error thrown in a tool into a result with the error's message as text
 * (McpServer, createToolError), so a database error with table names or a path would reach the model and, through it,
 * whoever reads the chat. `runTool` shows the model only messages meant for it (`toolError`); anything else is
 * reported to the app and the model reads "Internal error". Pattern from haben and belegt.
 */

const FOR_MODEL = Symbol("mcp.toolError");

/** An error whose message the model may read, e.g. "No document with this id" */
export const toolError = (message: string): Error => Object.assign(new Error(message), { [FOR_MODEL]: true });

const isToolError = (error: unknown): error is Error => error instanceof Error && (error as { [FOR_MODEL]?: boolean })[FOR_MODEL] === true;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype;

/**
 * The result for a tool's value: a finished result (`CallToolResult`, an image for instance) or an input request
 * (`inputRequired(...)`, MRTR) as it is; nothing (`undefined`) as an empty result; a string as text; anything else as
 * JSON text, a plain object also as `structuredContent`.
 */
export function toolResult(value: unknown): CallToolResult | InputRequiredResult {
  if (isInputRequiredResult(value) || isCallToolResult(value)) return value;
  if (value === undefined) return { content: [] };
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return { content: [{ type: "text", text }], ...(isPlainObject(value) ? { structuredContent: value } : {}) };
}

/**
 * Runs a tool's work: its value becomes the result (`toolResult`), a `toolError` a result with `isError`, any other
 * error is handed to `onError` and the model reads only "Internal error".
 */
export async function runTool(work: () => unknown, onError: (error: unknown) => void = console.error): Promise<CallToolResult | InputRequiredResult> {
  try {
    return toolResult(await work());
  } catch (error) {
    if (isToolError(error)) return { content: [{ type: "text", text: error.message }], isError: true };
    onError(error);
    return { content: [{ type: "text", text: "Internal error" }], isError: true };
  }
}
