import { defaults, settingsSchema, type Settings } from "@/settings/model";
import { rwkvStatus } from "@/srs/engines/rwkv/cache";

// Appearance, device voices, downloaded parser models and grants stay on this device.
const localOnly: Record<string, true> = {
  studyLanguage: true,
  nativeLanguage: true,
  setupComplete: true,
  theme: true,
  voice: true,
  udpipe: true,
  udpipeModels: true,
  paused: true,
};

export function portableSettings(settings: Settings): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(settings).filter(
      ([key, value]) =>
        !localOnly[key] &&
        // Versions up to 0.4.4 refuse a collection with a setting they do not know.
        !(key === "rwkvSize" && value === defaults.rwkvSize),
    ),
  );
}

export async function applyPortableSettings(
  current: Settings,
  value: Record<string, unknown>,
): Promise<Settings> {
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(defaults, key) || localOnly[key])
      throw new Error("sync_invalid_data");
  }
  // Keep preferences for unavailable dictionaries: installations are local, IDs are portable.
  const deviceSettings = Object.fromEntries(
    Object.entries(current).filter(([key]) => localOnly[key]),
  );
  const next = settingsSchema.parse({ ...deviceSettings, ...value });
  if (next.algorithm === "rwkv" && !(await rwkvStatus(next)).ready) {
    next.algorithm = current.algorithm;
  }
  return next;
}
