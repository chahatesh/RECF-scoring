import pg from 'pg';

export function memoryRooms() {
  const rooms = new Map();
  const limits = new Map();
  return {
    ready: async () => {},
    async consume(key, maximum, windowMs) {
      const now = Date.now();
      for (const [entry, value] of limits) if (value.until <= now) limits.delete(entry);
      const current = limits.get(key);
      if (!current || current.until <= now) { limits.set(key, { count: 1, until: now + windowMs }); return true; }
      if (current.count >= maximum) return false;
      current.count++;
      return true;
    },
    async create(room) {
      for (const [code, existing] of rooms) if (existing.expires < Date.now()) rooms.delete(code);
      if (rooms.size >= 250 || rooms.has(room.code)) return false;
      rooms.set(room.code, structuredClone(room));
      return true;
    },
    async inspect(code, read) {
      const room = rooms.get(code);
      return room && room.expires >= Date.now() ? read(structuredClone(room)) : null;
    },
    async use(code, update) {
      const current = rooms.get(code);
      const room = current && current.expires >= Date.now() ? structuredClone(current) : null;
      if (!room) return null;
      const result = update(room);
      if (room.closed) rooms.delete(code);
      else rooms.set(code, room);
      return result;
    },
  };
}

export function postgresRooms(env) {
  const pool = new pg.Pool({
    host: env.DB_HOST, port: Number(env.DB_PORT), database: env.DB_NAME,
    user: env.DB_USERNAME, password: env.DB_PASSWORD,
    ssl: { rejectUnauthorized: false },
    max: 4, idleTimeoutMillis: 15_000, connectionTimeoutMillis: 6_000,
  });
  pool.on('error', () => console.error('FieldDesk database connection interrupted'));
  let initialized;
  async function ready() {
    initialized ??= (async () => {
      const db = await pool.connect();
      try {
        await db.query('BEGIN');
        await db.query('SELECT pg_advisory_xact_lock(41021)');
        await db.query(`CREATE TABLE IF NOT EXISTS fielddesk_remote_rooms (
          code TEXT PRIMARY KEY, expires BIGINT NOT NULL, state JSONB NOT NULL
        )`);
        await db.query(`CREATE TABLE IF NOT EXISTS fielddesk_rate_limits (
          bucket TEXT PRIMARY KEY, count INTEGER NOT NULL, expires BIGINT NOT NULL
        )`);
        await db.query('COMMIT');
      } catch (error) {
        await db.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        db.release();
      }
    })().catch(error => { initialized = undefined; throw error; });
    await initialized;
  }
  async function transaction(run) {
    await ready();
    const db = await pool.connect();
    try {
      await db.query('BEGIN');
      const value = await run(db);
      await db.query('COMMIT');
      return value;
    } catch (error) {
      await db.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      db.release();
    }
  }
  return {
    ready,
    async consume(key, maximum, windowMs) {
      await ready();
      const now = Date.now();
      // A single atomic upsert shares the budget across all app instances.
      const result = await pool.query(`INSERT INTO fielddesk_rate_limits (bucket, count, expires)
        VALUES ($1, 1, $2)
        ON CONFLICT (bucket) DO UPDATE SET
          count = CASE WHEN fielddesk_rate_limits.expires <= $3 THEN 1 ELSE fielddesk_rate_limits.count + 1 END,
          expires = CASE WHEN fielddesk_rate_limits.expires <= $3 THEN $2 ELSE fielddesk_rate_limits.expires END
        WHERE fielddesk_rate_limits.expires <= $3 OR fielddesk_rate_limits.count < $4
        RETURNING count`, [key, now + windowMs, now, maximum]);
      if (Math.random() < 0.01) void pool.query('DELETE FROM fielddesk_rate_limits WHERE expires < $1', [now]).catch(() => {});
      return result.rowCount === 1;
    },
    create: room => transaction(async db => {
      await db.query('SELECT pg_advisory_xact_lock(41022)');
      await db.query('DELETE FROM fielddesk_remote_rooms WHERE expires < $1', [Date.now()]);
      const { rows } = await db.query('SELECT count(*)::int AS total FROM fielddesk_remote_rooms');
      if (rows[0].total >= 250) return false;
      const result = await db.query(
        'INSERT INTO fielddesk_remote_rooms (code, expires, state) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
        [room.code, room.expires, JSON.stringify(room)]);
      return result.rowCount === 1;
    }),
    async inspect(code, read) {
      await ready();
      const { rows } = await pool.query(
        'SELECT state FROM fielddesk_remote_rooms WHERE code = $1 AND expires >= $2',
        [code, Date.now()]);
      return rows[0] ? read(rows[0].state) : null;
    },
    use: (code, update) => transaction(async db => {
      const { rows } = await db.query(
        'SELECT state FROM fielddesk_remote_rooms WHERE code = $1 AND expires >= $2 FOR UPDATE',
        [code, Date.now()]);
      const room = rows[0]?.state;
      if (!room) return null;
      const result = update(room);
      if (room.closed) await db.query('DELETE FROM fielddesk_remote_rooms WHERE code = $1', [code]);
      else await db.query('UPDATE fielddesk_remote_rooms SET expires = $2, state = $3 WHERE code = $1',
        [code, room.expires, JSON.stringify(room)]);
      return result;
    }),
  };
}
