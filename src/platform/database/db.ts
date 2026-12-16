import type { AudioRecord } from "@/audio/model";
import type {
  Dictionary,
  DictionaryMedia,
  Entry,
  EntryMatch,
  Frequency,
  Ipa,
  LookupResult,
  Phrase,
  Tag,
} from "@/dictionaries/model";
import { defineSchema } from "@/platform/database/schema";
import {
  installMediaLinks,
  type MediaLink,
} from "@/platform/database/media-links";
import type { AnalysisRecord } from "@/languages/analysis";
import type { CachedSentence } from "@/examples/sentence-model";
import type { Deck } from "@/srs/deck-model";
import type { DrillMiss } from "@/drills/model";
import type { MiningRecord } from "@/mining/parsed";
import type { Settings } from "@/settings/model";
import type {
  RwkvCard,
  RwkvEntity,
  RwkvMeta,
} from "@/srs/engines/rwkv/records";
import type { Review, SrsMeta } from "@/srs/history";
import type { Vocabulary } from "@/vocabulary/model";
import type {
  NoteType,
  Note,
  Card,
  CardAsset,
  AnkiReview,
} from "@/cards/model";
import type { ImportTask } from "@/imports/model";
import type { MediaIndexRow, SyncMeta } from "@/sync/model";
import { installSyncTracking } from "@/sync/tracking";
import Dexie, { type Table } from "dexie";

type StoredMedia<T> = Omit<T, "blob"> & { blob: Blob | MediaLink };

class ReaderDatabase extends Dexie {
  syncMedia!: Table<MediaIndexRow, string>;
  drillMisses!: Table<DrillMiss, string>;
  miningSources!: Table<MiningRecord, string>;
  syncMeta!: Table<SyncMeta, string>;
  noteTypes!: Table<NoteType, string>;
  notes!: Table<Note, string>;
  cards!: Table<Card, string>;
  cardAssets!: Table<CardAsset, string, StoredMedia<CardAsset>>;
  ankiReviews!: Table<AnkiReview, string>;
  importTasks!: Table<ImportTask, string>;
  importFiles!: Table<{ id: string; blob: Blob }, string>;
  sentences!: Table<CachedSentence, string>;
  decks!: Table<Deck, string>;
  analyses!: Table<AnalysisRecord, string>;
  srsMeta!: Table<SrsMeta, string>;
  rwkvMeta!: Table<RwkvMeta, string>;
  rwkvEntities!: Table<RwkvEntity, string>;
  rwkvCards!: Table<RwkvCard, string>;
  dictionaries!: Table<Dictionary, string>;
  entries!: Table<Entry, string>;
  entryMatches!: Table<EntryMatch, string>;
  frequencies!: Table<Frequency, string>;
  ipa!: Table<Ipa, string>;
  tags!: Table<Tag, string>;
  dictionaryMedia!: Table<DictionaryMedia, string>;
  archives!: Table<{ id: string; blob: Blob }, string>;
  phrases!: Table<Phrase, string>;
  vocabulary!: Table<Vocabulary, string>;
  reviews!: Table<Review, string>;
  audio!: Table<AudioRecord, string, StoredMedia<AudioRecord>>;
  settings!: Table<
    { id: string; value: Omit<Settings, "studyLanguage" | "nativeLanguage"> },
    string
  >;
  nechybujte!: Table<{ term: string; result: LookupResult }, string>;
  spanishdict!: Table<{ term: string; result: LookupResult }, string>;
  exampleCorpora!: Table<
    { language: string; corpus: Blob; count: number; updated: number },
    string
  >;
  morphology!: Table<
    { language: string; data: Blob; count: number; updated: number },
    string
  >;

  constructor() {
    super("srs-reader");
    defineSchema(this);
    installMediaLinks(this);
    installSyncTracking(this);
  }
}
export const db = new ReaderDatabase();
