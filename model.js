export const port = 4131
export function setup(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS items(
    id INTEGER PRIMARY KEY, sku TEXT UNIQUE, name TEXT, qty INTEGER CHECK(qty>=0), minimum INTEGER);
    CREATE TABLE IF NOT EXISTS moves(
    item INTEGER REFERENCES items(id), delta INTEGER, reason TEXT, at TEXT DEFAULT CURRENT_TIMESTAMP)`)
}
export function list(db) {
  return {
    items: db.prepare('SELECT *, MAX(0, minimum + 1 - qty) AS replenish FROM items ORDER BY qty>minimum, sku').all(),
    history: db
      .prepare(
        `SELECT sku,delta,reason,at FROM moves JOIN items ON item=items.id
      ORDER BY moves.rowid DESC LIMIT 25`,
      )
      .all(),
  }
}
function valid(value) {
  return typeof value === 'string' && value.trim() && value.length <= 80
}
export function change(
  db,
  { action, sku, name, qty, minimum, id, delta, reason },
) {
  if (action === 'add') {
    if (
      typeof sku !== 'string' ||
      !/^[a-z0-9_-]{1,24}$/i.test(sku) ||
      !valid(name) ||
      ![qty, minimum].every((n) => Number.isInteger(n) && n >= 0 && n <= 999999)
    )
      throw new RangeError('Check SKU, name and whole unit counts (0–999999).')
    const result = db
      .prepare(
        'INSERT OR IGNORE INTO items(sku,name,qty,minimum) VALUES(?,?,?,?)',
      )
      .run(sku.toUpperCase(), name.trim(), qty, minimum)
    if (!result.changes) throw new RangeError('SKU already exists.')
    id = result.lastInsertRowid
    delta = qty
    reason = 'Opening count'
  } else if (action === 'move') {
    if (
      !Number.isSafeInteger(id) ||
      !Number.isInteger(delta) ||
      !delta ||
      Math.abs(delta) > 999999 ||
      !valid(reason) ||
      !db
        .prepare(
          'UPDATE items SET qty=qty+? WHERE id=? AND qty+? BETWEEN 0 AND 999999',
        )
        .run(delta, id, delta).changes
    )
      throw new RangeError(
        'Use a reason and a nonzero change keeping stock within 0–999999.',
      )
  } else throw new RangeError('Unknown action')
  db.prepare('INSERT INTO moves(item,delta,reason) VALUES(?,?,?)').run(
    id,
    delta,
    reason.trim(),
  )
}
