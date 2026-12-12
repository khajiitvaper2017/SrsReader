import { browser } from "wxt/browser";

/** Client for the SrsReader sync server (server/ in this repository). */

export type ServerObject = {
  id: string;
  version: number | null;
  size: number;
  chunks: number;
};
export type ServerState = {
  version: number;
  snapshot: ServerObject | null;
  deltas: ServerObject[];
};
type Session = { username: string; token: string };

const sessionKey = "syncServerSession";
// Cloudflare accepts 100 MB bodies; the server holds a request in 128 MB of
// memory, so parts and media batches stay at 32 MB.
const partSize = 32 * 1024 * 1024;
// Both media/missing and media/download limit the number of hashes per request.
const maxMediaHashes = 5000;
const requestTimeout = 60_000;
// Large transfers get time for a slow (50 kB/s) connection.
const transferTimeout = (bytes: number) =>
  Math.max(requestTimeout, (bytes / 50_000) * 1000);
let controller = new AbortController();

export const serverUrl = (
  import.meta.env.WXT_SYNC_SERVER_URL as string | undefined
)?.replace(/\/+$/, "");

class ServerError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code = "SYNC_SERVER_ERROR",
  ) {
    super(message);
  }
  get temporary() {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}

export function cancelServerTransfers() {
  controller.abort();
  controller = new AbortController();
}

export async function serverSession(): Promise<Session | null> {
  const value = (await browser.storage.local.get(sessionKey))[sessionKey] as
    Session | undefined;
  return value?.username && value.token ? value : null;
}

async function call(
  path: string,
  init: RequestInit & { session?: Session | null; timeout?: number } = {},
) {
  if (!serverUrl)
    throw new ServerError(
      0,
      "Sync server is not configured",
      "SYNC_NOT_CONFIGURED",
    );
  const session =
    init.session === undefined ? await serverSession() : init.session;
  const headers = new Headers(init.headers);
  if (session)
    headers.set("Authorization", `Bearer ${session.username}:${session.token}`);
  let response: Response;
  try {
    response = await fetch(`${serverUrl}/v1/${path}`, {
      ...init,
      headers,
      signal: AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(init.timeout ?? requestTimeout),
      ]),
      credentials: "omit",
      cache: "no-store",
    });
  } catch {
    if (controller.signal.aborted)
      throw Object.assign(new Error("sync_cancelled"), {
        code: "SYNC_AUTH_CANCELLED",
      });
    throw new ServerError(0, "sync_network", "SYNC_NETWORK");
  }
  if (response.ok || response.status === 409) return response;
  const body = (await response.json().catch(() => null)) as {
    error?: string;
  } | null;
  if (response.status === 401 && path !== "account")
    throw new ServerError(401, "sync_auth_required", "SYNC_AUTH_REQUIRED");
  throw new ServerError(
    response.status,
    body?.error ?? `HTTP ${response.status}`,
  );
}

/** The password never leaves the device: the server sees a key derived from it. */
async function loginKey(username: string, password: string) {
  const material = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: new TextEncoder().encode(`srs-reader-sync:${username}`),
      iterations: 310_000,
    },
    material,
    256,
  );
  return btoa(String.fromCharCode(...new Uint8Array(bits)));
}

const normalizeUsername = (username: string) => username.trim().toLowerCase();

export async function serverLogin(
  name: string,
  password: string,
  create: boolean,
): Promise<Session> {
  const username = normalizeUsername(name);
  const response = await call("account", {
    method: "POST",
    session: null,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username,
      key: await loginKey(username, password),
      create,
    }),
  }).catch((error: unknown) => {
    if (error instanceof ServerError && error.status === 401)
      throw new ServerError(
        401,
        "sync_server_invalid_login",
        "SYNC_SERVER_LOGIN",
      );
    if (error instanceof ServerError && error.message === "invalid_username")
      throw new ServerError(
        400,
        "sync_server_invalid_username",
        "SYNC_SERVER_LOGIN",
      );
    throw error;
  });
  if (response.status === 409)
    throw new ServerError(
      409,
      "sync_server_username_taken",
      "SYNC_SERVER_LOGIN",
    );
  const { token } = (await response.json()) as { token: string };
  const session = { username, token };
  await browser.storage.local.set({ [sessionKey]: session });
  return session;
}

export async function serverLogout() {
  const session = await serverSession();
  await browser.storage.local.remove(sessionKey);
  if (session)
    await call("logout", { method: "POST", session }).catch(() => {});
}

export async function serverState(): Promise<ServerState> {
  return (await (await call("state")).json()) as ServerState;
}

export async function deleteServerCollection() {
  await call("collection", { method: "DELETE" });
}

export async function uploadObject(
  blob: Blob,
  report?: (done: number, total: number) => void,
) {
  const id = crypto.randomUUID();
  // Send copied bytes, never slices: a Blob derived from an IndexedDB Blob can
  // reference data the browser already released, and Chromium then kills the
  // extension ("Bad blob references in BlobRegistry::Register").
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const parts = Math.max(1, Math.ceil(bytes.byteLength / partSize));
  for (let n = 0; n < parts; n++) {
    const body = bytes.subarray(n * partSize, (n + 1) * partSize);
    await call(`objects/${id}/${n}`, {
      method: "PUT",
      body,
      timeout: transferTimeout(body.byteLength),
    });
    report?.(Math.min(blob.size, (n + 1) * partSize), blob.size);
  }
  return { id, size: blob.size };
}

/** Returns the committed version, or null when the server moved past `base`. */
export async function commitObject(
  object: { id: string; size: number },
  kind: "delta" | "snapshot",
  base: number,
): Promise<number | null> {
  const response = await call("commit", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...object, kind, base }),
  });
  if (response.status === 409) return null;
  return ((await response.json()) as { version: number }).version;
}

export async function downloadObject(
  object: ServerObject,
  report?: (done: number) => void,
) {
  const response = await call(`objects/${object.id}`, {
    timeout: transferTimeout(object.size),
  });
  const parts: Uint8Array[] = [];
  let done = 0;
  const reader = response.body!.getReader();
  for (;;) {
    const { done: finished, value } = await reader.read();
    if (finished) break;
    parts.push(value);
    done += value.byteLength;
    report?.(done);
  }
  const blob = new Blob(parts as BlobPart[]);
  if (blob.size !== object.size) throw new Error("sync_invalid_snapshot");
  return blob;
}

export async function missingMedia(hashes: string[]) {
  const missing: string[] = [];
  for (let offset = 0; offset < hashes.length; offset += maxMediaHashes) {
    const response = await call("media/missing", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        hashes: hashes.slice(offset, offset + maxMediaHashes),
      }),
    });
    missing.push(...((await response.json()) as { missing: string[] }).missing);
  }
  return missing;
}

/** Groups files into batches of at most 32 MB; a larger file travels alone. */
export function mediaBatches<T>(items: T[], bytes: (item: T) => number) {
  const batches: T[][] = [];
  let current: T[] = [];
  let size = 0;
  for (const item of items) {
    const itemSize = bytes(item);
    if (
      current.length === maxMediaHashes ||
      (current.length && size + itemSize > partSize)
    ) {
      batches.push(current);
      current = [];
      size = 0;
    }
    current.push(item);
    size += itemSize;
  }
  if (current.length) batches.push(current);
  return batches;
}

/** Uploads files in one request: 64-byte hex hash, 4-byte length, bytes. */
export async function uploadMedia(files: [string, Blob][]) {
  // Copied bytes, not a Blob built from IndexedDB Blobs (see uploadObject).
  const contents = await Promise.all(
    files.map(async ([, blob]) => new Uint8Array(await blob.arrayBuffer())),
  );
  const body = new Uint8Array(
    contents.reduce((sum, data) => sum + 68 + data.byteLength, 0),
  );
  let offset = 0;
  files.forEach(([hash], index) => {
    const data = contents[index]!;
    body.set(new TextEncoder().encode(hash), offset);
    new DataView(body.buffer).setUint32(offset + 64, data.byteLength);
    body.set(data, offset + 68);
    offset += 68 + data.byteLength;
  });
  await call("media/upload", {
    method: "POST",
    body,
    timeout: transferTimeout(body.byteLength),
  });
}

/** Downloads files in one request; hashes the server lacks are absent. */
export async function downloadMedia(hashes: string[], bytes: number) {
  const response = await call("media/download", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ hashes }),
    timeout: transferTimeout(bytes),
  });
  const data = new Uint8Array(await response.arrayBuffer());
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const files = new Map<string, Blob>();
  for (let offset = 0; offset < data.byteLength;) {
    if (offset + 68 > data.byteLength) throw new Error("sync_invalid_media");
    const hash = new TextDecoder().decode(data.subarray(offset, offset + 64));
    const length = view.getUint32(offset + 64);
    const start = offset + 68;
    if (start + length > data.byteLength) throw new Error("sync_invalid_media");
    files.set(hash, new Blob([data.slice(start, start + length)]));
    offset = start + length;
  }
  return files;
}
