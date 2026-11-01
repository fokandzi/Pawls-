// neon()-shaped client over node-postgres, for a disposable plain Postgres. Neon
// targets use the real src/db.ts instead. Used only by pawl-db-check.mjs.
//
// pg is not a project dependency. To use this adapter: npm i --no-save pg
const { default: pg } = await import(process.env.PAWLS_ITEST_PG_MODULE || "pg");

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: Number(process.env.PAWLS_ITEST_POOL ?? 20),
});
pool.on("error", () => {}); // idle-client errors surface on the next query

class Raw {
  constructor(fragment) {
    this.sql = fragment;
  }
}
function build(strings, values) {
  let text = "";
  const params = [];
  strings.forEach((s, i) => {
    text += s;
    if (i >= values.length) return;
    if (values[i] instanceof Raw) text += values[i].sql;
    else text += `$${params.push(values[i])}`;
  });
  return { text, values: params };
}
const tag = (strings, ...values) => {
  const q = build(strings, values);
  return pool.query(q.text, q.values).then((r) => r.rows);
};
tag.query = (text, params = []) => pool.query(text, params).then((r) => r.rows);
tag.unsafe = (fragment) => new Raw(fragment);
tag.transaction = async (fn) => {
  const items = fn((strings, ...values) => build(strings, values));
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const out = [];
    for (const q of items) out.push((await client.query(q.text, q.values)).rows);
    await client.query("COMMIT");
    return out;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
};

export const sql = () => tag;
export const closeDb = () => pool.end();
