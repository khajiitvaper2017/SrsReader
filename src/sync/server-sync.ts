import { notify } from "@/background/events";
import { db } from "@/platform/database/db";
import { contentPrefix } from "@/sync/media";
import type { CollectionBase, SyncDecision } from "@/sync/model";
import {
  applyDownload,
  localCollection,
  newerCopy,
  type SyncRun,
} from "@/sync/run";
import {
  commitObject,
  downloadMedia,
  downloadObject,
  mediaBatches,
  missingMedia,
  serverState,
  uploadMedia,
  uploadObject,
  type ServerObject,
} from "@/sync/server";
import {
  serverHashesId,
  serverOutgoingId,
  type ServerOutgoing,
} from "@/sync/server-rows";
import { localVersions } from "@/sync/tracking";

async function finishServerPush(
  outgoing: ServerOutgoing,
  account: string,
  version: number,
) {
  const { mediaGeneration } = await localVersions();
  await db.transaction("rw", db.syncMeta, async () => {
    await db.syncMeta.put({
      id: "collection-base",
      account,
      file: String(version),
      generation: outgoing.generation,
      mediaGeneration,
    } satisfies CollectionBase);
    await db.syncMeta.put({
      id: serverHashesId,
      account,
      blob: outgoing.hashes,
    });
    await db.syncMeta.delete(serverOutgoingId);
  });
}

async function pushServer(
  run: SyncRun,
  account: string,
  generation: number,
  snapshot: boolean,
  base: number,
) {
  await run.report("prepare", 0, 0);
  await run.processWork({ action: "serverPrepare", generation, snapshot });
  const outgoing = (await db.syncMeta.get(serverOutgoingId)) as ServerOutgoing;
  if (outgoing.empty && !snapshot) {
    // Only untracked rows changed: nothing to send.
    await finishServerPush(outgoing, account, base);
    return;
  }
  await run.report("upload", 0, outgoing.blob.size, "bytes");
  const object = await uploadObject(outgoing.blob, (done, total) => {
    void run.report("upload", done, total, "bytes").catch(console.warn);
  });
  run.checkCancelled();
  await db.syncMeta.put({ ...outgoing, account, object, base });
  const version = await commitObject(
    object,
    snapshot ? "snapshot" : "delta",
    base,
  );
  if (version === null) {
    await db.syncMeta.delete(serverOutgoingId);
    throw new Error("sync_collection_changed");
  }
  await finishServerPush(outgoing, account, version);
}

async function pullServer(
  run: SyncRun,
  account: string,
  objects: ServerObject[],
  fromSnapshot: boolean,
  version: number,
  generation: number,
  mediaGeneration: number,
  allowNewer: boolean,
) {
  const total = objects.reduce((sum, object) => sum + object.size, 0);
  let done = 0;
  const sources: string[] = [];
  await run.report("download", 0, total, "bytes");
  for (const [index, object] of objects.entries()) {
    const before = done;
    const blob = await downloadObject(object, (bytes) => {
      void run
        .report("download", before + bytes, total, "bytes")
        .catch(console.warn);
    });
    done += object.size;
    run.checkCancelled();
    const id = `sync-work-server-${index}`;
    await db.syncMeta.put({ id, blob });
    sources.push(id);
  }
  await run.report("apply", 0, 0);
  const loaded = await applyDownload(run, {
    action: "serverApply",
    sources,
    fromSnapshot,
    allowNewer,
    base: {
      id: "collection-base",
      account,
      file: String(version),
      generation,
      mediaGeneration,
    },
  });
  if (!loaded) return false;
  await notify();
  await notify(undefined, "settings");
  await run.processWork({ action: "rebuild" });
  return true;
}

async function transferServerMedia(run: SyncRun, account: string) {
  const mediaMarker = `server-media:${account}`;
  const { mediaGeneration } = await localVersions();
  const synced = (await db.syncMeta.get(mediaMarker))?.generation;
  if (synced !== mediaGeneration) {
    const rows = await db.syncMedia.toArray();
    const sizes = new Map(
      rows.flatMap(({ item }) =>
        item ? [[item.hash, item.bytes] as const] : [],
      ),
    );
    // Check availability without reading blobs or opening a transaction per file.
    const keys = await db.syncMeta
      .where("id")
      .startsWith(contentPrefix)
      .primaryKeys();
    const local = keys
      .map((key) => key.slice(contentPrefix.length))
      .filter((hash) => sizes.has(hash));
    const missing = await missingMedia(local);
    if (missing.length) {
      let done = 0;
      await run.report("media", 0, missing.length);
      for (const batch of mediaBatches(
        missing,
        (hash) => sizes.get(hash) ?? 0,
      )) {
        run.checkCancelled();
        const files: [string, Blob][] = [];
        for (const hash of batch) {
          const blob = (await db.syncMeta.get(contentPrefix + hash))?.blob;
          if (blob instanceof Blob) files.push([hash, blob]);
        }
        if (files.length) await uploadMedia(files);
        done += batch.length;
        await run.report("media", done, missing.length);
      }
    }
    await db.syncMeta.put({ id: mediaMarker, generation: mediaGeneration });
  }
  const needed = await db.syncMedia.where("missing").equals(1).toArray();
  if (needed.length) {
    // Download in 32 MB batches ahead of the worker, which installs each file.
    const sizes = new Map(
      needed.flatMap((row) =>
        row.hash ? [[row.hash, row.item?.bytes ?? 0] as const] : [],
      ),
    );
    const batches = mediaBatches([...sizes.keys()], (hash) => sizes.get(hash)!);
    const batchOf = new Map(
      batches.flatMap((batch, index) => batch.map((hash) => [hash, index])),
    );
    const loads = new Map<number, Promise<Map<string, Blob>>>();
    await run.processWork({ action: "media" }, async (hash) => {
      const index = batchOf.get(hash);
      if (index === undefined) return undefined;
      let load = loads.get(index);
      if (!load) {
        const batch = batches[index]!;
        load = downloadMedia(
          batch,
          batch.reduce((sum, item) => sum + sizes.get(item)!, 0),
        );
        loads.set(index, load);
      }
      // Share failures and empty responses too. Missing hashes may be requested
      // after the last available file in this batch has been consumed.
      const files = await load;
      const blob = files.get(hash);
      files.delete(hash);
      return blob;
    });
  }
}

export async function synchronizeServer(
  run: SyncRun,
  account: string,
  decision?: SyncDecision,
): Promise<void> {
  await run.report("check", 0, 0);
  let state = await serverState();
  run.checkCancelled();
  const interrupted = (await db.syncMeta.get(serverOutgoingId)) as
    ServerOutgoing | undefined;
  if (interrupted?.object && interrupted.account === account) {
    // A commit whose answer was lost is either applied or safely refused.
    const version = await commitObject(
      interrupted.object,
      interrupted.snapshot ? "snapshot" : "delta",
      interrupted.base ?? -1,
    );
    if (version !== null) {
      await finishServerPush(interrupted, account, version);
      state = await serverState();
    } else await db.syncMeta.delete(serverOutgoingId);
  }
  const { base, generation, mediaGeneration, empty, dirty } =
    await localCollection(account);
  const baseVersion = base ? Number(base.file) : -1;
  const remoteChanged = state.version !== baseVersion;
  const serverEmpty = state.version === 0;
  const newer = (await newerCopy(account)) === String(state.version);
  const token = JSON.stringify([account, generation, state.version, newer]);
  const conflict =
    !serverEmpty && ((base ? dirty && remoteChanged : !empty) || newer);
  // Only the explicit "Replace this device" action has no conflict token.
  const replace = decision?.keep === "server" && decision.token === "";
  const keep =
    replace || decision?.token === token ? decision?.keep : undefined;
  if (decision?.token && !conflict) {
    run.setChoice(null);
    return;
  }
  if (conflict && keep !== "server" && keep !== "local") {
    run.setChoice({
      token,
      canUpload: !empty,
      newer,
      copies: [{ id: "server" }],
    });
    return;
  }
  run.setChoice(null);
  // "Replace this device" does not warn, so it may only reload a version that
  // this device already loaded.
  const allowNewer = replace ? !remoteChanged : newer;
  let loaded = true;
  const full = () =>
    pullServer(
      run,
      account,
      [
        ...(state.snapshot ? [state.snapshot] : []),
        ...state.deltas.filter(
          ({ version }) => (version ?? 0) > (state.snapshot?.version ?? 0),
        ),
      ],
      !!state.snapshot,
      state.version,
      generation,
      mediaGeneration,
      allowNewer,
    );
  if (keep === "server") {
    if (!serverEmpty) loaded = await full();
  } else if (keep === "local" || serverEmpty) {
    if (!empty) await pushServer(run, account, generation, true, state.version);
  } else if (!base) loaded = await full();
  else if (dirty)
    await pushServer(run, account, generation, false, state.version);
  else if (remoteChanged) {
    if (state.snapshot && baseVersion < (state.snapshot.version ?? 0))
      loaded = await full();
    else
      loaded = await pullServer(
        run,
        account,
        state.deltas.filter(({ version }) => (version ?? 0) > baseVersion),
        false,
        state.version,
        generation,
        mediaGeneration,
        allowNewer,
      );
  }
  // Checks again, now asking about the newer copy.
  if (!loaded) return synchronizeServer(run, account);
  await transferServerMedia(run, account);
  await run.complete();
}
