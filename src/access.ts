import { deny } from "./auth";
import { id, invalid } from "./input";
import { Store } from "./store";

export function authorize(db: Store, principal: string, op: string) {
  if (principal === "owner") return "owner";
  const grant = db.run("SELECT role FROM grants WHERE id=?", principal)[0];
  if (!grant || ["issueKey", "revokeKey", "keys"].includes(op)) deny();
  if (
    ["preview", "transact", "beginBackup", "backupStatus", "backupPage", "endBackup"].includes(
      op,
    ) &&
    grant.role !== "write"
  )
    deny();
  return grant.role;
}
export function issue(db: Store, a: Record<string, unknown>) {
  if (a.role !== "read" && a.role !== "write") invalid("role must be read or write.");
  const name = id(a.name, "name"),
    key = crypto.randomUUID();
  db.run("INSERT INTO grants VALUES(?,?,?)", key, name, a.role);
  return { id: key, name, role: a.role };
}
