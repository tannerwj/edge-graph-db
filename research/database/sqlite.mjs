import { DatabaseSync } from "node:sqlite";

export function database(record) {
  const sqlite = new DatabaseSync(":memory:"),
    transactions = [];
  function statement(sql, params) {
    const operation = record(sql, params, sqlite);
    const step = { operation, sql, params, rows: [] };
    if (operation !== null) transactions.push(step);
    return step;
  }
  const storageSql = {
    get databaseSize() {
      record("sql.databaseSize", [], sqlite);
      return 0;
    },
    exec(sql, ...params) {
      if (sql.trim().startsWith("CREATE TABLE")) {
        for (const ddl of sql.trim().split("\n")) {
          statement(ddl, []);
          sqlite.exec(ddl);
        }
        return undefined;
      }
      const step = statement(sql, params),
        query = sqlite.prepare(sql);
      return {
        toArray() {
          step.rows = query.all(...params);
          return step.rows;
        },
        *[Symbol.iterator]() {
          step.prefix = true;
          for (const row of query.iterate(...params)) {
            step.rows.push(row);
            yield row;
          }
          step.prefix = false;
        },
        rowsRead: 0,
        rowsWritten: 0,
      };
    },
  };
  function transactionSync(fn) {
    const start = transactions.length;
    sqlite.exec("BEGIN");
    try {
      const result = fn();
      sqlite.exec("COMMIT");
      return result;
    } catch (err) {
      sqlite.exec("ROLLBACK");
      transactions.length = start;
      throw err;
    }
  }
  return { sqlite, transactions, ctx: { storage: { sql: storageSql, transactionSync } } };
}
