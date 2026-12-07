import { DurableObject } from "cloudflare:workers";

/**
 * SrsReader sync server. Each account is one Durable Object holding the
 * collection as opaque objects: a snapshot plus a log of deltas, each stored
 * in chunks. Clients do all parsing and merging; the server only orders
 * commits, so it stays within the Workers Free plan's CPU limits.
 */

type Env = { COLLECTIONS: DurableObjectNamespace<Collection> };

// SQLite rows hold at most 2 MB; a request may carry many rows' worth, as
// long as the Durable Object's 128 MB of memory holds it.
const chunkLimit = 1_900_000;
const requestLimit = 64 * 1024 * 1024;
const partRows = 1000;
const usernamePattern = /^[a-z0-9][a-z0-9._-]{2,31}$/;
const hexPattern = /^[a-f0-9]{64}$/;
const idPattern = /^[a-zA-Z0-9-]{8,64}$/;
const sessionLifetime = 400 * 24 * 60 * 60 * 1000;
const pendingLifetime = 24 * 60 * 60 * 1000;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Access-Control-Max-Age": "86400",
};

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
const failure = (status: number, error: string) => json({ error }, status);

async function sha256(value: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS")
      return new Response(null, { status: 204, headers: cors });
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/v1/")) return failure(404, "not_found");
    let username: string | undefined;
    if (url.pathname === "/v1/account") {
      const body = (await request
        .clone()
        .json()
        .catch(() => null)) as { username?: unknown } | null;
      if (typeof body?.username === "string") username = body.username;
    } else {
      const header = request.headers.get("Authorization") ?? "";
      const match = /^Bearer ([^:\s]+):(\S+)$/.exec(header);
      username = match?.[1];
    }
    if (!username || !usernamePattern.test(username))
      return failure(username ? 400 : 401, "invalid_username");
    const stub = env.COLLECTIONS.get(
      env.COLLECTIONS.idFromName(`user:${username}`),
    );
    const response = await stub.fetch(request);
    const headers = new Headers(response.headers);
    for (const [key, value] of Object.entries(cors)) headers.set(key, value);
    return new Response(response.body, { status: response.status, headers });
  },
};

export class Collection extends DurableObject<Env> {
  private sql: SqlStorage;
  private attempts: number[] = [];

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS account (id INTEGER PRIMARY KEY CHECK (id = 1), username TEXT NOT NULL, key_hash TEXT NOT NULL, created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, created INTEGER NOT NULL, used INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, snapshot TEXT);
      CREATE TABLE IF NOT EXISTS objects (id TEXT PRIMARY KEY, kind TEXT, version INTEGER, size INTEGER NOT NULL DEFAULT 0, chunks INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS chunks (object TEXT NOT NULL, n INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (object, n));
      CREATE TABLE IF NOT EXISTS media (hash TEXT NOT NULL, n INTEGER NOT NULL, chunks INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (hash, n));
    `);
  }

  private state() {
    const row = this.sql
      .exec<{
        version: number;
        snapshot: string | null;
      }>("SELECT version, snapshot FROM state WHERE id = 1")
      .toArray()[0];
    return row ?? { version: 0, snapshot: null };
  }

  private object(id: string) {
    return this.sql
      .exec<{
        id: string;
        kind: string | null;
        version: number | null;
        size: number;
        chunks: number;
      }>("SELECT id, kind, version, size, chunks FROM objects WHERE id = ?", id)
      .toArray()[0];
  }

  private dropObject(id: string) {
    this.sql.exec("DELETE FROM chunks WHERE object = ?", id);
    this.sql.exec("DELETE FROM objects WHERE id = ?", id);
  }

  private async authenticate(request: Request) {
    const header = request.headers.get("Authorization") ?? "";
    const token = /^Bearer [^:\s]+:(\S+)$/.exec(header)?.[1];
    if (!token) return false;
    const hash = await sha256(token);
    const session = this.sql
      .exec<{
        used: number;
      }>("SELECT used FROM sessions WHERE token_hash = ?", hash)
      .toArray()[0];
    if (!session || Date.now() - session.used > sessionLifetime) return false;
    // Refresh at most daily to keep writes low.
    if (Date.now() - session.used > 24 * 60 * 60 * 1000)
      this.sql.exec(
        "UPDATE sessions SET used = ? WHERE token_hash = ?",
        Date.now(),
        hash,
      );
    return true;
  }

  private async account(request: Request) {
    const body = (await request.json().catch(() => null)) as {
      username?: unknown;
      key?: unknown;
      create?: unknown;
    } | null;
    if (
      typeof body?.username !== "string" ||
      typeof body.key !== "string" ||
      body.key.length < 32 ||
      body.key.length > 128
    )
      return failure(400, "invalid_request");
    const now = Date.now();
    this.attempts = this.attempts.filter((time) => now - time < 15 * 60_000);
    if (this.attempts.length >= 20) return failure(429, "too_many_attempts");
    const keyHash = await sha256(body.key);
    const existing = this.sql
      .exec<{ key_hash: string }>("SELECT key_hash FROM account WHERE id = 1")
      .toArray()[0];
    if (body.create === true) {
      if (existing) return failure(409, "username_taken");
      this.sql.exec(
        "INSERT INTO account (id, username, key_hash, created) VALUES (1, ?, ?, ?)",
        body.username,
        keyHash,
        now,
      );
    } else if (!existing || existing.key_hash !== keyHash) {
      this.attempts.push(now);
      return failure(401, "invalid_login");
    }
    const token = randomToken();
    this.sql.exec(
      "INSERT INTO sessions (token_hash, created, used) VALUES (?, ?, ?)",
      await sha256(token),
      now,
      now,
    );
    return json({ token });
  }

  private status() {
    const { version, snapshot } = this.state();
    const describe = (id: string) => {
      const row = this.object(id)!;
      return {
        id: row.id,
        version: row.version,
        size: row.size,
        chunks: row.chunks,
      };
    };
    const deltas = this.sql
      .exec<{
        id: string;
      }>(
        "SELECT id FROM objects WHERE kind = 'delta' AND version IS NOT NULL ORDER BY version",
      )
      .toArray()
      .map(({ id }) => describe(id));
    return { version, snapshot: snapshot ? describe(snapshot) : null, deltas };
  }

  private commit(body: {
    id?: unknown;
    kind?: unknown;
    base?: unknown;
    size?: unknown;
    chunks?: unknown;
  }) {
    if (
      typeof body.id !== "string" ||
      !idPattern.test(body.id) ||
      (body.kind !== "delta" &&
        body.kind !== "snapshot" &&
        body.kind !== "compact") ||
      typeof body.base !== "number" ||
      typeof body.size !== "number"
    )
      return failure(400, "invalid_request");
    const { id, kind, base, size } = body as {
      id: string;
      kind: "delta" | "snapshot" | "compact";
      base: number;
      size: number;
    };
    const existing = this.object(id);
    if (existing?.kind) return json({ version: existing.version });
    const stored = this.sql
      .exec<{
        count: number;
        bytes: number;
      }>(
        "SELECT COUNT(*) AS count, COALESCE(SUM(LENGTH(data)), 0) AS bytes FROM chunks WHERE object = ?",
        id,
      )
      .toArray()[0]!;
    if (
      stored.bytes !== size ||
      (typeof body.chunks === "number" && body.chunks !== stored.count)
    )
      return failure(400, "incomplete_object");
    const chunks = stored.count;
    const state = this.state();
    if (base !== state.version)
      return json({ error: "conflict", version: state.version }, 409);
    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      if (kind === "delta") {
        const version = state.version + 1;
        this.sql.exec(
          "INSERT OR REPLACE INTO objects (id, kind, version, size, chunks, created) VALUES (?, 'delta', ?, ?, ?, ?)",
          id,
          version,
          size,
          chunks,
          now,
        );
        this.sql.exec(
          "INSERT OR REPLACE INTO state (id, version, snapshot) VALUES (1, ?, ?)",
          version,
          state.snapshot,
        );
      } else {
        // A snapshot replaces the collection with a new version; a compaction
        // stores the current version in one object. Both replace the log.
        const old = this.sql
          .exec<{
            id: string;
          }>("SELECT id FROM objects WHERE kind IS NOT NULL AND id != ?", id)
          .toArray();
        for (const row of old) this.dropObject(row.id);
        const version = kind === "compact" ? state.version : state.version + 1;
        this.sql.exec(
          "INSERT OR REPLACE INTO objects (id, kind, version, size, chunks, created) VALUES (?, 'snapshot', ?, ?, ?, ?)",
          id,
          version,
          size,
          chunks,
          now,
        );
        this.sql.exec(
          "INSERT OR REPLACE INTO state (id, version, snapshot) VALUES (1, ?, ?)",
          version,
          id,
        );
      }
      for (const row of this.sql
        .exec<{
          id: string;
        }>(
          "SELECT id FROM objects WHERE kind IS NULL AND created < ?",
          now - pendingLifetime,
        )
        .toArray())
        this.dropObject(row.id);
    });
    return json({ version: this.object(id)!.version });
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const parts = url.pathname.split("/").slice(2);
    const route = `${request.method} ${parts[0] ?? ""}`;
    if (route === "POST account") return this.account(request);
    if (!(await this.authenticate(request)))
      return failure(401, "unauthorized");

    if (route === "GET state") return json(this.status());

    if (route === "POST logout") {
      const token = /^Bearer [^:\s]+:(\S+)$/.exec(
        request.headers.get("Authorization") ?? "",
      )?.[1];
      if (token)
        this.sql.exec(
          "DELETE FROM sessions WHERE token_hash = ?",
          await sha256(token),
        );
      return json({});
    }

    if (route === "DELETE collection") {
      this.ctx.storage.transactionSync(() => {
        this.sql.exec("DELETE FROM chunks");
        this.sql.exec("DELETE FROM objects");
        this.sql.exec("DELETE FROM media");
        this.sql.exec("DELETE FROM state");
      });
      return json({});
    }

    if (route === "GET objects" && parts.length === 2) {
      // The whole object in one response, streamed row by row.
      const id = parts[1]!;
      if (!idPattern.test(id)) return failure(400, "invalid_request");
      const cursor = this.sql.exec<{ data: ArrayBuffer }>(
        "SELECT data FROM chunks WHERE object = ? ORDER BY n",
        id,
      );
      const rows = cursor[Symbol.iterator]();
      return new Response(
        new ReadableStream({
          pull(controller) {
            const next = rows.next();
            if (next.done) controller.close();
            else controller.enqueue(new Uint8Array(next.value.data));
          },
        }),
        { headers: { "Content-Type": "application/octet-stream" } },
      );
    }

    if (route === "PUT objects" || route === "GET objects") {
      const [, id, index] = parts;
      const n = Number(index);
      if (!id || !idPattern.test(id) || !Number.isInteger(n) || n < 0)
        return failure(400, "invalid_request");
      if (request.method === "GET") {
        // Rows by position, for clients that download one chunk at a time.
        const row = this.sql
          .exec<{
            data: ArrayBuffer;
          }>(
            "SELECT data FROM chunks WHERE object = ? ORDER BY n LIMIT 1 OFFSET ?",
            id,
            n,
          )
          .toArray()[0];
        return row
          ? new Response(row.data, {
              headers: { "Content-Type": "application/octet-stream" },
            })
          : failure(404, "not_found");
      }
      const existing = this.object(id);
      if (existing?.kind) return failure(409, "committed");
      if (n >= partRows) return failure(400, "invalid_request");
      const data = new Uint8Array(await request.arrayBuffer());
      if (data.byteLength > requestLimit) return failure(413, "part_too_large");
      if (!existing)
        this.sql.exec(
          "INSERT INTO objects (id, created) VALUES (?, ?)",
          id,
          Date.now(),
        );
      // Part n owns rows n * 1000 onward, so a resent part replaces itself.
      this.ctx.storage.transactionSync(() => {
        this.sql.exec(
          "DELETE FROM chunks WHERE object = ? AND n >= ? AND n < ?",
          id,
          n * partRows,
          (n + 1) * partRows,
        );
        for (
          let row = 0;
          row * chunkLimit < data.byteLength || row === 0;
          row++
        )
          this.sql.exec(
            "INSERT INTO chunks (object, n, data) VALUES (?, ?, ?)",
            id,
            n * partRows + row,
            data.subarray(row * chunkLimit, (row + 1) * chunkLimit),
          );
      });
      return json({});
    }

    if (route === "POST commit")
      return this.commit(
        ((await request.json().catch(() => null)) ?? {}) as Record<
          string,
          unknown
        >,
      );

    if (route === "POST media" && parts[1] === "missing") {
      const body = (await request.json().catch(() => null)) as {
        hashes?: unknown;
      } | null;
      const hashes = Array.isArray(body?.hashes)
        ? body.hashes.filter(
            (hash): hash is string =>
              typeof hash === "string" && hexPattern.test(hash),
          )
        : [];
      if (hashes.length > 5000) return failure(400, "too_many_hashes");
      const missing = hashes.filter((hash) => {
        const row = this.sql
          .exec<{
            chunks: number;
            stored: number;
          }>(
            "SELECT MAX(chunks) AS chunks, COUNT(*) AS stored FROM media WHERE hash = ?",
            hash,
          )
          .toArray()[0];
        return !row || !row.stored || row.stored !== row.chunks;
      });
      return json({ missing });
    }

    if (route === "POST media" && parts[1] === "upload") {
      // Frames of: 64-byte hex hash, 4-byte big-endian length, bytes.
      const body = new Uint8Array(await request.arrayBuffer());
      if (body.byteLength > requestLimit)
        return failure(413, "batch_too_large");
      const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
      const files: [string, Uint8Array][] = [];
      for (let offset = 0; offset < body.byteLength;) {
        if (offset + 68 > body.byteLength) return failure(400, "invalid_batch");
        const hash = new TextDecoder().decode(
          body.subarray(offset, offset + 64),
        );
        const length = view.getUint32(offset + 64);
        const start = offset + 68;
        if (!hexPattern.test(hash) || start + length > body.byteLength)
          return failure(400, "invalid_batch");
        files.push([hash, body.subarray(start, start + length)]);
        offset = start + length;
      }
      this.ctx.storage.transactionSync(() => {
        for (const [hash, data] of files) {
          const chunks = Math.max(1, Math.ceil(data.byteLength / chunkLimit));
          this.sql.exec("DELETE FROM media WHERE hash = ?", hash);
          for (let n = 0; n < chunks; n++)
            this.sql.exec(
              "INSERT INTO media (hash, n, chunks, data) VALUES (?, ?, ?, ?)",
              hash,
              n,
              chunks,
              data.subarray(n * chunkLimit, (n + 1) * chunkLimit),
            );
        }
      });
      return json({ stored: files.length });
    }

    if (route === "POST media" && parts[1] === "download") {
      const body = (await request.json().catch(() => null)) as {
        hashes?: unknown;
      } | null;
      const hashes = Array.isArray(body?.hashes)
        ? body.hashes.filter(
            (hash): hash is string =>
              typeof hash === "string" && hexPattern.test(hash),
          )
        : [];
      if (hashes.length > 5000) return failure(400, "too_many_hashes");
      const encoder = new TextEncoder();
      const sql = this.sql;
      let index = 0;
      // Streams frames like uploads; hashes the server lacks are left out.
      return new Response(
        new ReadableStream({
          pull(controller) {
            for (; index < hashes.length;) {
              const hash = hashes[index++]!;
              const rows = sql
                .exec<{
                  data: ArrayBuffer;
                  chunks: number;
                }>(
                  "SELECT data, chunks FROM media WHERE hash = ? ORDER BY n",
                  hash,
                )
                .toArray();
              if (!rows.length || rows.length !== rows[0]!.chunks) continue;
              const length = rows.reduce(
                (sum, row) => sum + row.data.byteLength,
                0,
              );
              const header = new Uint8Array(68);
              header.set(encoder.encode(hash));
              new DataView(header.buffer).setUint32(64, length);
              controller.enqueue(header);
              for (const row of rows)
                controller.enqueue(new Uint8Array(row.data));
              return;
            }
            controller.close();
          },
        }),
        { headers: { "Content-Type": "application/octet-stream" } },
      );
    }

    if (route === "PUT media" || route === "GET media") {
      const [, hash, index] = parts;
      const n = Number(index);
      if (!hash || !hexPattern.test(hash) || !Number.isInteger(n) || n < 0)
        return failure(400, "invalid_request");
      if (request.method === "GET") {
        const row = this.sql
          .exec<{
            data: ArrayBuffer;
            chunks: number;
          }>("SELECT data, chunks FROM media WHERE hash = ? AND n = ?", hash, n)
          .toArray()[0];
        return row
          ? new Response(row.data, {
              headers: {
                "Content-Type": "application/octet-stream",
                "X-Chunks": String(row.chunks),
                "Access-Control-Expose-Headers": "X-Chunks",
              },
            })
          : failure(404, "not_found");
      }
      const chunks = Number(url.searchParams.get("chunks"));
      if (!Number.isInteger(chunks) || chunks < 1 || n >= chunks)
        return failure(400, "invalid_request");
      const data = await request.arrayBuffer();
      if (data.byteLength > chunkLimit) return failure(413, "chunk_too_large");
      this.sql.exec(
        "INSERT OR REPLACE INTO media (hash, n, chunks, data) VALUES (?, ?, ?, ?)",
        hash,
        n,
        chunks,
        data,
      );
      return json({});
    }

    return failure(404, "not_found");
  }
}
