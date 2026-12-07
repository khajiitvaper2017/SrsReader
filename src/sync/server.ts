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
const chunkSize = 1_000_000;
const requestTimeout = 60_000;
let controller = new AbortController();

export const serverUrl = (
  import.meta.env.WXT_SYNC_SERVER_URL as string | undefined
)?.replace(/\/+$/, "");

export class ServerError extends Error {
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
  init: RequestInit & { session?: Session | null } = {},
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
        AbortSignal.timeout(requestTimeout),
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

export const normalizeUsername = (username: string) =>
  username.trim().toLowerCase();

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
  const chunks = Math.max(1, Math.ceil(blob.size / chunkSize));
  for (let n = 0; n < chunks; n++) {
    await call(`objects/${id}/${n}`, {
      method: "PUT",
      body: blob.slice(n * chunkSize, (n + 1) * chunkSize),
    });
    report?.(Math.min(blob.size, (n + 1) * chunkSize), blob.size);
  }
  return { id, size: blob.size, chunks };
}

/** Returns the committed version, or null when the server moved past `base`. */
export async function commitObject(
  object: { id: string; size: number; chunks: number },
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
  const parts: Blob[] = [];
  let done = 0;
  for (let n = 0; n < object.chunks; n++) {
    const part = await (await call(`objects/${object.id}/${n}`)).blob();
    parts.push(part);
    done += part.size;
    report?.(done);
  }
  const blob = new Blob(parts);
  if (blob.size !== object.size) throw new Error("sync_invalid_snapshot");
  return blob;
}

export async function missingMedia(hashes: string[]) {
  const missing: string[] = [];
  for (let offset = 0; offset < hashes.length; offset += 1000) {
    const response = await call("media/missing", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ hashes: hashes.slice(offset, offset + 1000) }),
    });
    missing.push(...((await response.json()) as { missing: string[] }).missing);
  }
  return missing;
}

export async function uploadMedia(hash: string, blob: Blob) {
  const chunks = Math.max(1, Math.ceil(blob.size / chunkSize));
  for (let n = 0; n < chunks; n++)
    await call(`media/${hash}/${n}?chunks=${chunks}`, {
      method: "PUT",
      body: blob.slice(n * chunkSize, (n + 1) * chunkSize),
    });
}

export async function downloadMedia(hash: string) {
  const first = await call(`media/${hash}/0`);
  const chunks = Number(first.headers.get("X-Chunks") ?? 1);
  const parts = [await first.blob()];
  for (let n = 1; n < chunks; n++)
    parts.push(await (await call(`media/${hash}/${n}`)).blob());
  return new Blob(parts);
}
