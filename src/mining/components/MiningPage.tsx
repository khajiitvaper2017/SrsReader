import {
  ActionIcon,
  Alert,
  Anchor,
  Button,
  Checkbox,
  FileInput,
  Group,
  Paper,
  SegmentedControl,
  Select,
  Stack,
  Text,
  Textarea,
  TextInput,
  Title,
} from "@mantine/core";
import { Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { languageLabel } from "@/languages/codes";
import {
  analyzeMiningSource,
  loadMiningSource,
  type MiningPreview,
} from "@/mining/analysis";
import {
  joinableDeck,
  miningGroups,
  miningSplits,
  refreshMinedSentences,
  saveMiningDeck,
  type MiningSplit,
} from "@/mining/decks";
import { miningFileTypes, readMiningFile } from "@/mining/files";
import { captureMiningPage, type MiningSource } from "@/mining/source";
import type { MiningRecord } from "@/mining/parsed";
import { db } from "@/platform/database/db";
import type { Settings } from "@/settings/model";
import { i18n, t } from "@/shared/i18n/i18n";
import { ErrorBox } from "@/shared/ui/ErrorBox";
import { PageHeader } from "@/shared/ui/PageHeader";
import { TaskAlerts } from "@/shared/ui/TaskAlerts";
import type { ImportProgress } from "@/shared/download";
import type { Deck } from "@/srs/deck-model";

type SourceKind = "page" | "text" | "file" | "saved";

function deckName(title: string) {
  return title
    .replace(/:{2,}|\p{Cc}/gu, " ")
    .trim()
    .slice(0, 200);
}

export function MiningPage({
  settings,
  tabId,
}: {
  settings: Settings;
  tabId?: number;
}) {
  const [sourceKind, setSourceKind] = useState<SourceKind>(
    tabId === undefined ? "text" : "page",
  );
  const [page, setPage] = useState<MiningSource>();
  const [pageError, setPageError] = useState("");
  const [language, setLanguage] = useState(settings.studyLanguage);
  const selectedLanguage = settings.studyLanguages.includes(language)
    ? language
    : (settings.studyLanguages[0] ?? "");
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState("");
  const [records, setRecords] = useState<MiningRecord[]>([]);
  const [recordId, setRecordId] = useState<string | null>(null);
  const [decks, setDecks] = useState<Deck[]>([]);
  const [preview, setPreview] = useState<MiningPreview>();
  const [split, setSplit] = useState<MiningSplit>("none");
  const [excluded, setExcluded] = useState<string[]>([]);
  const [busy, setBusy] = useState<"analyzing" | "saving" | "refreshing">();
  const [progress, setProgress] = useState<ImportProgress>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [saved, setSaved] =
    useState<Awaited<ReturnType<typeof saveMiningDeck>>>();
  const groups = preview ? miningGroups(preview.words, split) : [];
  const selectedGroups = groups.filter(
    (group) => !excluded.includes(group.key),
  );
  const selectedCount = selectedGroups.reduce(
    (sum, group) => sum + group.words.length,
    0,
  );

  async function loadRecords() {
    const records = await db.miningSources.toArray();
    setRecords(records.sort((a, b) => b.created - a.created));
    return records;
  }
  useEffect(() => {
    void loadRecords().catch((error: Error) => setError(error.message));
  }, []);

  useEffect(() => {
    if (tabId === undefined) return;
    let active = true;
    void captureMiningPage(tabId).then(
      (source) => {
        if (active) setPage(source);
      },
      (error: Error) => {
        if (active) setPageError(error.message);
      },
    );
    return () => {
      active = false;
    };
  }, [tabId]);

  function clearPreview() {
    setPreview(undefined);
    setError("");
    setNotice("");
    setSaved(undefined);
  }

  async function open(record: MiningRecord) {
    const [result, decks] = await Promise.all([
      loadMiningSource(record, settings),
      db.decks.where("language").equals(record.language).toArray(),
    ]);
    setPreview(result);
    setDecks(decks);
    if (!result.hasRanks && split === "dictionary") setSplit("source");
    setExcluded([]);
  }

  async function openRecord(id: string | null) {
    clearPreview();
    setRecordId(id);
    const record = records.find((record) => record.id === id);
    if (!record) return;
    setName(deckName(record.title) || t("mining_pasted_text"));
    setBusy("analyzing");
    try {
      await open(record);
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(undefined);
    }
  }

  async function deleteRecord(id: string) {
    clearPreview();
    setRecordId(null);
    try {
      await db.miningSources.delete(id);
      if (!(await loadRecords()).length) setSourceKind("text");
    } catch (error) {
      setError((error as Error).message);
    }
  }

  async function analyze() {
    clearPreview();
    setBusy("analyzing");
    const phase = t("mining_analyzing");
    setProgress({ phase, done: 0, total: 0 });
    try {
      const source =
        sourceKind === "page"
          ? page
          : sourceKind === "file"
            ? file && (await readMiningFile(file))
            : { text, title: name.trim() || t("mining_pasted_text"), url: "" };
      if (!source) return;
      if (!name.trim())
        setName(deckName(source.title) || t("mining_pasted_text"));
      const record = await analyzeMiningSource(
        source,
        selectedLanguage,
        settings,
        (processed, total) => setProgress({ phase, done: processed, total }),
      );
      await Promise.all([open(record), loadRecords()]);
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setProgress(undefined);
      setBusy(undefined);
    }
  }

  async function save() {
    if (!preview) return;
    setError("");
    setNotice("");
    setSaved(undefined);
    setBusy("saving");
    try {
      setSaved(await saveMiningDeck(name, split, selectedGroups, preview));
      // Keep the words that were left out ready for another deck.
      await open(preview.source);
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(undefined);
    }
  }

  async function refreshSentences() {
    if (!preview) return;
    setError("");
    setNotice("");
    setBusy("refreshing");
    try {
      setNotice(
        t("mining_refreshed", { count: await refreshMinedSentences(preview) }),
      );
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(undefined);
    }
  }

  const canAnalyze =
    sourceKind !== "saved" &&
    selectedLanguage &&
    (sourceKind === "page"
      ? !!page
      : sourceKind === "file"
        ? !!file
        : !!text.trim());

  return (
    <Stack gap="md" maw={700}>
      <PageHeader title={t("mining_title")} />
      <Stack
        component="form"
        gap="sm"
        onSubmit={(event) => {
          event.preventDefault();
          if (canAnalyze && !busy) void analyze();
        }}
      >
        <SegmentedControl
          fullWidth
          aria-label={t("mining_source")}
          value={sourceKind}
          disabled={!!busy}
          onChange={(value) => {
            setSourceKind(value as SourceKind);
            setRecordId(null);
            setName("");
            clearPreview();
          }}
          data={[
            { value: "text", label: t("mining_text") },
            { value: "file", label: t("mining_file") },
            ...(records.length
              ? [{ value: "saved", label: t("mining_saved_sources") }]
              : []),
            ...(tabId === undefined
              ? []
              : [{ value: "page", label: t("mining_web_page") }]),
          ]}
        />
        {sourceKind === "text" && (
          <Textarea
            label={t("mining_pasted_text")}
            value={text}
            disabled={!!busy}
            minRows={5}
            onChange={(event) => {
              setText(event.currentTarget.value);
              clearPreview();
            }}
          />
        )}
        {sourceKind === "file" && (
          <FileInput
            label={t("mining_source_file")}
            placeholder={t("mining_file_formats")}
            accept={miningFileTypes}
            value={file}
            disabled={!!busy}
            clearable
            onChange={(file) => {
              setFile(file);
              setName("");
              clearPreview();
            }}
          />
        )}
        {sourceKind === "page" &&
          (pageError ? (
            <ErrorBox error={pageError} />
          ) : (
            <Text
              variant="supporting"
              role={page ? undefined : "status"}
              style={{ overflowWrap: "anywhere" }}
            >
              {page?.title ?? t("mining_reading_page")}
            </Text>
          ))}
        {sourceKind === "saved" ? (
          <Group align="flex-end" wrap="nowrap" gap="xs">
            <Select
              flex={1}
              miw={0}
              label={t("mining_saved_source")}
              value={recordId}
              allowDeselect={false}
              data={records.map((record) => ({
                value: record.id,
                label: `${record.title || t("mining_pasted_text")} (${languageLabel(record.language)})`,
              }))}
              disabled={!!busy}
              onChange={(value) => void openRecord(value)}
            />
            <ActionIcon
              variant="subtle"
              color="red"
              title={t("mining_delete_source")}
              aria-label={t("mining_delete_source")}
              disabled={!recordId || !!busy}
              onClick={() => void deleteRecord(recordId!)}
            >
              <Trash2 aria-hidden size={16} />
            </ActionIcon>
          </Group>
        ) : (
          <Select
            label={t("study_language")}
            value={selectedLanguage || null}
            allowDeselect={false}
            data={settings.studyLanguages.map((value) => ({
              value,
              label: languageLabel(value),
            }))}
            disabled={!!busy}
            onChange={(value) => {
              if (!value) return;
              setLanguage(value);
              clearPreview();
            }}
          />
        )}
        <TextInput
          label={t("study_deck_name")}
          value={name}
          maxLength={200}
          disabled={!!busy}
          onChange={(event) => setName(event.currentTarget.value)}
        />
        {sourceKind !== "saved" && (
          <Group>
            <Button
              type="submit"
              loading={busy === "analyzing"}
              disabled={!canAnalyze || !!busy}
            >
              {t("mining_analyze")}
            </Button>
          </Group>
        )}
      </Stack>
      <TaskAlerts
        busy={!!busy}
        progress={progress}
        error={error}
        notice={notice}
        onDismissError={() => setError("")}
        onDismissNotice={() => setNotice("")}
      />
      {saved && (
        <Alert color="green" role="status">
          <Stack gap="xs">
            <Text>
              {t("mining_saved", { count: saved.count, name: saved.deck.name })}
            </Text>
            <Anchor href={`#words/${saved.deck.language}/${saved.deck.id}`}>
              {t("mining_view_deck")}
            </Anchor>
          </Stack>
        </Alert>
      )}
      {preview?.source.coverage !== undefined &&
        preview.source.coverage < 100 && (
          <Alert color="yellow">
            {t("mining_local_fallback", {
              percent: preview.source.coverage,
            })}
          </Alert>
        )}
      {preview && !preview.words.length && !saved && (
        <Text role="status">{t("mining_no_new_words")}</Text>
      )}
      {!!preview?.saved.length && (
        <Stack gap="xs" align="flex-start">
          <Button
            loading={busy === "refreshing"}
            disabled={!!busy}
            onClick={() => void refreshSentences()}
          >
            {t("mining_refresh_sentences")}
          </Button>
          <Text variant="supporting">{t("mining_refresh_sentences_help")}</Text>
        </Stack>
      )}
      {!!groups.length && (
        <Stack component="section" gap="sm">
          <Title order={2}>{t("mining_preview")}</Title>
          <Select
            label={t("mining_group_by")}
            value={split}
            allowDeselect={false}
            disabled={!!busy}
            onChange={(value) => {
              setSplit(value as MiningSplit);
              setExcluded([]);
            }}
            data={miningSplits.map((value) => ({
              value,
              label: t(`mining_split_${value}`),
              disabled: value === "dictionary" && !preview?.hasRanks,
            }))}
          />
          <Stack gap="xs">
            {groups.map((group) => (
              <Paper key={group.key} withBorder p="sm">
                <Stack gap="xs">
                  <Checkbox
                    label={t("mining_group_count", {
                      name: group.label,
                      count: group.words.length,
                    })}
                    checked={!excluded.includes(group.key)}
                    disabled={!!busy}
                    onChange={(event) =>
                      setExcluded(
                        event.currentTarget.checked
                          ? excluded.filter((key) => key !== group.key)
                          : [...excluded, group.key],
                      )
                    }
                  />
                  <Text
                    variant="supporting"
                    style={{ overflowWrap: "anywhere" }}
                  >
                    {new Intl.ListFormat(i18n.resolvedLanguage).format(
                      group.words.slice(0, 8).map((word) => word.lemma),
                    )}
                    {group.words.length > 8 ? "…" : ""}
                  </Text>
                </Stack>
              </Paper>
            ))}
          </Stack>
          <Group>
            <Button
              onClick={() => void save()}
              loading={busy === "saving"}
              disabled={!!busy || !name.trim() || !selectedCount}
            >
              {t(
                joinableDeck(decks, null, name.trim()).deck
                  ? "mining_add"
                  : "mining_create",
                { count: selectedCount },
              )}
            </Button>
          </Group>
        </Stack>
      )}
    </Stack>
  );
}
