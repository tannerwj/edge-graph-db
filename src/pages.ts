export class Pages {
  private readonly entries = new Map<string, string>();
  key(op: string, args: Record<string, unknown>) {
    if (op !== "vertices" && op !== "edges" && op !== "neighbors") return undefined;
    if (args.after !== undefined || Object.keys(args).length > 6) return undefined;
    for (const [name, value] of Object.entries(args)) {
      if (name.length > 32) return undefined;
      if (typeof value === "string" && value.length <= 96) continue;
      if (typeof value !== "boolean" && !Number.isSafeInteger(value)) return undefined;
    }
    return op + JSON.stringify(args);
  }
  get(key: string | undefined) {
    if (key === undefined) return undefined;
    const payload = this.entries.get(key);
    if (payload !== undefined) {
      this.entries.delete(key);
      this.entries.set(key, payload);
    }
    return payload;
  }
  put(key: string | undefined, payload: string) {
    if (key === undefined || payload.length > 8192) return;
    if (this.entries.size === 8) {
      const oldest = this.entries.keys().next();
      if (!oldest.done) this.entries.delete(oldest.value);
    }
    this.entries.set(key, payload);
  }
  clear() {
    this.entries.clear();
  }
}
