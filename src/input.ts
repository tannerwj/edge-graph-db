export class Fault extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    detail: string,
  ) {
    super(detail);
  }
}
export function invalid(detail: string): never {
  throw new Fault(400, "invalid", detail);
}
export function conflict(detail: string): never {
  throw new Fault(409, "conflict", detail);
}
export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
export function record(value: unknown) {
  if (!isRecord(value)) invalid("Expected a JSON object.");
  return value;
}
export function id(value: unknown, field = "id"): string {
  if (typeof value !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,95}$/.test(value))
    invalid("Invalid " + field + " (1–96 ASCII identifier characters).");
  return value;
}
export function integer(value: unknown, min: number, max: number, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max)
    invalid(field + " must be an integer from " + min + " to " + max + ".");
  return value;
}
export function props(value: unknown) {
  const data = record(value ?? {});
  if (Object.keys(data).length > 32 || Object.keys(data).some((k) => k.length > 128))
    invalid("At most 32 properties with names up to 128 characters.");
  const json = JSON.stringify(data);
  if (new TextEncoder().encode(json).length > 4096) invalid("Properties exceed 4096 bytes.");
  return json;
}
export function canonical(value: unknown, depth = 0): string {
  if (depth > 32) invalid("JSON nesting exceeds 32 levels.");
  if (typeof value === "number" && !Number.isFinite(value)) invalid("Numbers must be finite.");
  if (
    value === undefined ||
    typeof value === "bigint" ||
    typeof value === "function" ||
    typeof value === "symbol"
  )
    invalid("Send JSON values only.");
  if (Array.isArray(value))
    return "[" + value.map((item) => canonical(item, depth + 1)).join(",") + "]";
  if (value !== null && typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== null && prototype !== Object.prototype) invalid("Send plain JSON objects.");
    return (
      "{" +
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => JSON.stringify(k) + ":" + canonical(v, depth + 1))
        .join(",") +
      "}"
    );
  }
  return JSON.stringify(value);
}
export async function digest(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (x) => x.toString(16).padStart(2, "0")).join("");
}
export async function body(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) invalid("A JSON request body is required.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const item = await reader.read();
    if (item.done) break;
    size += item.value.byteLength;
    if (size > 256 * 1024) {
      await reader.cancel();
      throw new Fault(413, "too_large", "Request exceeds 256 KiB.");
    }
    chunks.push(item.value);
  }
  const text = await new Blob(chunks).text();
  try {
    return record(JSON.parse(text));
  } catch {
    return invalid("Expected a JSON object.");
  }
}
