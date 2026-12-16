import { AnkiTransfer } from "@/anki/components/AnkiTransfer";
import {
  ActionIcon,
  Alert,
  Anchor,
  Box,
  Button,
  Group,
  Menu,
  Modal,
  NumberInput,
  NavLink,
  Select,
  Stack,
  Table,
  Text,
  TextInput,
  VisuallyHidden,
} from "@mantine/core";
import { dictionariesClient } from "@/dictionaries/client";
import type { Dictionary } from "@/dictionaries/model";
import { frequencyDictionaries } from "@/dictionaries/storage";
import { languageLabel, languageName } from "@/languages/codes";
import { LanguageSelect } from "@/languages/components/LanguageSelect";
import { settingsClient } from "@/settings/client";
import type { Settings } from "@/settings/model";
import { useChanges } from "@/shared/hooks/useChanges";
import { PageHeader } from "@/shared/ui/PageHeader";
import { number, t } from "@/shared/i18n/i18n";
import { TaskAlerts } from "@/shared/ui/TaskAlerts";
import { ErrorBox } from "@/shared/ui/ErrorBox";
import { srsClient } from "@/srs/client";
import { rescheduleCards } from "@/srs/optimize";
import { useSrsProgress } from "@/srs/progress";
import { DeckEditor } from "@/srs/components/DeckEditor";
import { DeckReviewEditor } from "@/srs/components/DeckReviewEditor";
import { deckPathLabel } from "@/srs/deck-tree";
import { StudyStatistics } from "@/srs/components/StudyStatistics";
import type { StatisticsScope } from "@/srs/statistics";
import { ReviewStatistics } from "@/srs/components/ReviewStatistics";
import { WordListExport } from "@/srs/components/WordListExport";
import type { Responses } from "@/srs/contracts";
import type { useSync } from "@/sync/hooks/useSync";
import {
  ChartNoAxesColumn,
  ChevronDown,
  ChevronRight,
  FolderPlus,
  Pencil,
  CalendarClock,
  Eraser,
  List,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Trash2,
  Languages,
  ListOrdered,
  SlidersHorizontal,
  Dumbbell,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";

type DeckAction = {
  language: string;
  deckId: string;
  name: string;
  operation: "refresh" | "clear" | "clearNew" | "delete" | "reschedule";
  dictionaryId?: string;
};

export function StudyPage({
  settings,
  setSettings,
  sync,
  overview: languages,
  overviewError,
}: {
  settings: Settings;
  setSettings: (settings: Settings) => void;
  sync: ReturnType<typeof useSync>;
  overview: Responses["studyOverview"] | undefined;
  overviewError: string;
}) {
  const status = sync.status;
  const canSync = !!status?.connected && !status.authorizationRequired;
  const syncBusy = !!status?.running || !!sync.operation;
  const syncWarning =
    status?.configured && !syncBusy
      ? !status.connected
        ? t("sync_not_connected")
        : status.authorizationRequired
          ? sync.authorizationMessage
          : status.pending
            ? t("sync_local_pending")
            : !status.lastSuccess
              ? t("sync_never_synced")
              : ""
      : "";
  const [dictionaries, setDictionaries] = useState<Dictionary[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [statistics, setStatistics] = useState<string>();
  const [reviewDeck, setReviewDeck] = useState<{
    language: string;
    id: string;
  }>();
  const [busy, setBusy] = useState(false);
  const srsProgress = useSrsProgress();
  const [modal, setModal] = useState<"language" | "deck" | null>(null);
  const [deckEditor, setDeckEditor] = useState<{
    language: string;
    id?: string;
    parentId: string | null;
  } | null>(null);
  const [confirmation, setConfirmation] = useState<DeckAction | null>(null);
  const [refreshSource, setRefreshSource] = useState<string | null>(null);
  const [exportWords, setExportWords] = useState(false);
  const [language, setLanguage] = useState(settings.studyLanguage);
  const [dictionaryId, setDictionaryId] = useState("");
  const [limit, setLimit] = useState<string | number>(1000);
  const [name, setName] = useState("");
  const loadDictionaries = useCallback(() => {
    void dictionariesClient({ action: "dictionaries" })
      .then(setDictionaries)
      .catch((error) => setError(error.message));
  }, []);
  useEffect(loadDictionaries, [loadDictionaries]);
  useChanges(loadDictionaries, ["settings", "dictionaries"]);
  const frequencySources = frequencyDictionaries(
    dictionaries,
    settings.frequencyPreferences,
  ).filter((dictionary) => dictionary.enabled);
  const sources = frequencySources.filter(
    (dictionary) => dictionary.language === language,
  );
  const refreshSources = frequencySources.filter(
    (dictionary) => dictionary.language === confirmation?.language,
  );
  const confirmingRefresh = confirmation?.operation === "refresh";
  const source =
    sources.find((dictionary) => dictionary.id === dictionaryId) || sources[0];
  async function start(language: string, deckId?: string) {
    location.hash = `review/session/${language}${deckId ? `/${encodeURIComponent(deckId)}` : ""}`;
  }
  async function submit() {
    setBusy(true);
    setError("");
    try {
      if (modal === "language") {
        setSettings(
          await settingsClient({
            action: "setSettings",
            value: {
              studyLanguages: [
                ...new Set([...settings.studyLanguages, language]),
              ],
            },
          }),
        );
      } else if (source) {
        await srsClient({
          action: "createFrequencyDeck",
          dictionaryId: source.id,
          limit: Number(limit),
          name:
            name.trim() ||
            t("frequency_deck_default_name", {
              dictionary: source.index.title,
              count: Number(limit),
            }),
        });
      }
      setModal(null);
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function manageDeck(action: DeckAction | null, dictionaryId?: string) {
    if (!action) return;
    // The dialog would cover the progress and result alerts.
    setConfirmation(null);
    setBusy(true);
    setError("");
    setNotice("");
    try {
      let rescheduled = { count: 0, optimized: false };
      if (action.operation === "reschedule") {
        rescheduled = await rescheduleCards(settings, {
          language: action.language,
          deckId: action.deckId,
        });
      } else {
        await srsClient({
          action: "manageDeck",
          language: action.language,
          deckId: action.deckId,
          operation: action.operation,
          dictionaryId,
        });
      }
      setNotice(
        action.operation === "refresh"
          ? t("study_deck_refreshed", { name: action.name })
          : action.operation === "reschedule"
            ? [
                rescheduled.optimized && t("srs_fsrs_optimized"),
                t("study_deck_rescheduled", { count: rescheduled.count }),
              ]
                .filter(Boolean)
                .join(" ")
            : "",
      );
    } catch (error) {
      setNotice("");
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const statisticsOptions = [
    { value: "collection", label: t("srs_stats_collection") },
    ...(languages ?? []).flatMap(({ language, decks }) => {
      const label = languageLabel(language);
      return [
        { value: JSON.stringify({ language }), label },
        {
          value: JSON.stringify({ language, deckId: "mined" }),
          label: `${label} / ${t("study_mined_words")}`,
        },
        ...decks.map((deck) => ({
          value: JSON.stringify({ language, deckId: deck.id }),
          label: `${label} / ${deckPathLabel(deck.name)}`,
        })),
      ];
    }),
  ];
  const rows = languages?.map((row) => (
    <StudyRows
      key={row.language}
      row={row}
      busy={busy}
      start={start}
      showStatistics={(scope) => setStatistics(JSON.stringify(scope))}
      editReview={(id) => setReviewDeck({ language: row.language, id })}
      edit={(id, parentId) =>
        setDeckEditor({ language: row.language, id, parentId })
      }
      manage={(action) => {
        if (
          action.operation === "refresh" &&
          frequencySources.some(
            (dictionary) =>
              dictionary.id === action.dictionaryId &&
              dictionary.language === action.language,
          )
        ) {
          void manageDeck(action);
          return;
        }
        setError("");
        setRefreshSource(null);
        setConfirmation(action);
      }}
    />
  ));
  const reviewDeckRow = languages?.find(
    (row) => row.language === reviewDeck?.language,
  );
  const reviewDeckOptions =
    reviewDeckRow &&
    (reviewDeck?.id === "mined"
      ? {
          id: "mined",
          name: t("study_mined_words"),
          reviewSettings: reviewDeckRow.mined.reviewSettings,
        }
      : reviewDeckRow.decks.find((deck) => deck.id === reviewDeck?.id));
  return (
    <Stack>
      <PageHeader
        title={t("study_languages")}
        actions={
          <>
            {status?.configured && (
              <ActionIcon
                variant="subtle"
                aria-label={t(canSync ? "sync_now" : "sync_title")}
                title={t(canSync ? "sync_now" : "sync_title")}
                loading={syncBusy}
                onClick={() => {
                  if (canSync && !status?.choice) void sync.syncNow();
                  else location.hash = "settings/sync";
                }}
              >
                <RefreshCw aria-hidden size={16} />
              </ActionIcon>
            )}
            <Menu>
              <Menu.Target>
                <ActionIcon
                  variant="subtle"
                  aria-label={t("add")}
                  disabled={busy}
                >
                  <Plus aria-hidden size={20} />
                </ActionIcon>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Item
                  leftSection={<Languages aria-hidden size={16} />}
                  onClick={() => {
                    setLanguage(settings.studyLanguage);
                    setModal("language");
                  }}
                >
                  {t("study_add_language")}
                </Menu.Item>
                <Menu.Item
                  leftSection={<FolderPlus size={16} />}
                  onClick={() => {
                    setError("");
                    setDeckEditor({
                      language: settings.studyLanguage,
                      parentId: null,
                    });
                  }}
                >
                  {t("study_add_deck")}
                </Menu.Item>
                <Menu.Item
                  leftSection={<ListOrdered aria-hidden size={16} />}
                  onClick={() => {
                    setLanguage(settings.studyLanguage);
                    setName("");
                    setModal("deck");
                  }}
                >
                  {t("frequency_deck_add")}
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
            <ActionIcon
              variant="subtle"
              aria-label={t("srs_stats_title")}
              title={t("srs_stats_title")}
              onClick={() => setStatistics("collection")}
            >
              <ChartNoAxesColumn size={16} aria-hidden />
            </ActionIcon>
            <AnkiTransfer
              settings={settings}
              onComplete={loadDictionaries}
              onExportWordList={() => setExportWords(true)}
            />
          </>
        }
      />
      {exportWords && (
        <WordListExport
          language={settings.studyLanguage}
          languages={languages ?? []}
          onClose={() => setExportWords(false)}
        />
      )}
      {status?.choice ? (
        <Alert color="yellow">
          <Anchor href="#settings/sync">{t("sync_choose_copy")}</Anchor>
        </Alert>
      ) : (
        syncWarning && <Alert color="yellow">{syncWarning}</Alert>
      )}
      <ErrorBox error={sync.errorMessage} />
      <TaskAlerts
        busy={busy && !srsProgress}
        error={modal || confirmation ? "" : error || overviewError}
        notice={notice}
        onDismissError={() => setError("")}
        onDismissNotice={() => setNotice("")}
      />
      {languages && (
        <Box>
          <Table
            aria-label={t("study_language_deck")}
            layout="fixed"
            horizontalSpacing={0}
            verticalSpacing={0}
            tabularNums
            withRowBorders={false}
            highlightOnHover
            highlightOnHoverColor="color-mix(in srgb, var(--mantine-color-accent-6) 8%, transparent)"
          >
            <Table.Thead>
              <Table.Tr>
                <Table.Th p={0}>
                  <VisuallyHidden>{t("study_language_deck")}</VisuallyHidden>
                </Table.Th>
                <Table.Th p={0} w={{ base: "2.125rem", sm: "3.5rem" }}>
                  <VisuallyHidden>{t("new")}</VisuallyHidden>
                </Table.Th>
                <Table.Th p={0} w={{ base: "2.125rem", sm: "3.5rem" }}>
                  <VisuallyHidden>{t("srs_queue_learning")}</VisuallyHidden>
                </Table.Th>
                <Table.Th p={0} w={{ base: "2.125rem", sm: "3.5rem" }}>
                  <VisuallyHidden>{t("due")}</VisuallyHidden>
                </Table.Th>
                <Table.Th p={0} w="calc(2.75rem + var(--mantine-spacing-xs))">
                  <VisuallyHidden>{t("study_deck_actions")}</VisuallyHidden>
                </Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>{rows}</Table.Tbody>
          </Table>
        </Box>
      )}
      <ReviewStatistics />
      {statistics && (
        <StudyStatistics
          initial={statistics}
          options={statisticsOptions}
          onClose={() => setStatistics(undefined)}
        />
      )}
      {deckEditor && languages && (
        <DeckEditor
          selection={deckEditor}
          overview={languages}
          onClose={() => setDeckEditor(null)}
          onSaved={() => setDeckEditor(null)}
        />
      )}
      {reviewDeck && reviewDeckOptions && (
        <DeckReviewEditor
          deck={{ ...reviewDeckOptions, language: reviewDeck.language }}
          defaults={settings}
          onClose={() => setReviewDeck(undefined)}
          onSaved={() => setReviewDeck(undefined)}
        />
      )}
      <Modal
        closeButtonProps={{ "aria-label": t("close"), size: "xl" }}
        opened={modal !== null}
        onClose={() => {
          if (!busy) setModal(null);
        }}
        title={t(
          modal === "language" ? "study_add_language" : "frequency_deck_add",
        )}
        closeOnClickOutside={!busy}
        closeOnEscape={!busy}
        withCloseButton={!busy}
      >
        <Stack>
          <ErrorBox error={error} />
          {modal === "language" ? (
            <LanguageSelect
              label={t("language")}
              value={language}
              onChange={setLanguage}
              disabled={busy}
            />
          ) : (
            <Select
              label={t("language")}
              value={language}
              data={settings.studyLanguages.map((value) => ({
                value,
                label: languageLabel(value),
              }))}
              onChange={(value) => {
                if (value) setLanguage(value);
              }}
              disabled={busy}
            />
          )}
          {modal === "deck" && (
            <>
              <Select
                label={t("frequency_deck_dictionary")}
                data={sources.map((dictionary) => ({
                  value: dictionary.id,
                  label: dictionary.index.title,
                }))}
                value={source?.id || null}
                onChange={(value) => setDictionaryId(value || "")}
                nothingFoundMessage={t("frequency_deck_dictionary_missing")}
                disabled={busy || !sources.length}
              />
              {!sources.length && (
                <Text variant="supporting">
                  {t("frequency_deck_dictionary_missing")}
                </Text>
              )}
              <NumberInput
                label={t("frequency_deck_count")}
                min={1}
                max={10000}
                value={limit}
                onChange={setLimit}
                disabled={busy}
              />
              <TextInput
                label={t("frequency_deck_name")}
                value={name}
                onChange={(event) => setName(event.currentTarget.value)}
                maxLength={200}
                disabled={busy}
              />
              <Text variant="supporting">{t("frequency_deck_help")}</Text>
            </>
          )}
          <Group justify="flex-end">
            <Button
              onClick={() => void submit()}
              variant="filled"
              loading={busy}
              disabled={
                !language ||
                (modal === "deck" &&
                  (!source ||
                    !Number.isInteger(Number(limit)) ||
                    Number(limit) < 1 ||
                    Number(limit) > 10000))
              }
            >
              {t(
                modal === "language"
                  ? "study_add_language"
                  : "frequency_deck_add",
              )}
            </Button>
          </Group>
        </Stack>
      </Modal>
      <Modal
        opened={confirmation !== null}
        onClose={() => {
          if (!busy) setConfirmation(null);
        }}
        title={t(
          confirmingRefresh
            ? "study_refresh_deck"
            : confirmation?.operation === "reschedule"
              ? "study_reschedule_deck_title"
              : confirmation?.operation === "delete"
                ? "study_delete_deck_title"
                : confirmation?.operation === "clearNew"
                  ? "study_clear_new_title"
                  : "study_clear_deck_title",
          { name: confirmation?.name },
        )}
        closeOnClickOutside={!busy}
        closeOnEscape={!busy}
        withCloseButton={!busy}
      >
        <Stack>
          <ErrorBox error={error} />
          {confirmingRefresh ? (
            <>
              <Text variant="supporting">
                {t(
                  refreshSources.length
                    ? "frequency_deck_choose_replacement"
                    : "frequency_deck_dictionary_missing",
                )}
              </Text>
              {refreshSources.length > 0 && (
                <Select
                  label={t("frequency_deck_dictionary")}
                  data={refreshSources.map((dictionary) => ({
                    value: dictionary.id,
                    label: dictionary.index.title,
                  }))}
                  value={refreshSource}
                  onChange={setRefreshSource}
                  disabled={busy}
                />
              )}
            </>
          ) : (
            <Text>
              {t(
                confirmation?.operation === "reschedule"
                  ? "study_reschedule_deck_confirm"
                  : confirmation?.operation === "delete"
                    ? "study_delete_deck_confirm"
                    : confirmation?.operation === "clearNew"
                      ? "study_clear_new_confirm"
                      : "study_clear_deck_confirm",
              )}
            </Text>
          )}
          <Group justify="flex-end">
            <Button onClick={() => setConfirmation(null)} disabled={busy}>
              {t("cancel")}
            </Button>
            <Button
              color={
                confirmingRefresh || confirmation?.operation === "reschedule"
                  ? undefined
                  : "red"
              }
              variant="filled"
              onClick={() =>
                void manageDeck(
                  confirmation,
                  confirmingRefresh ? (refreshSource ?? undefined) : undefined,
                )
              }
              disabled={
                confirmingRefresh &&
                !refreshSources.some(
                  (dictionary) => dictionary.id === refreshSource,
                )
              }
              loading={busy}
            >
              {t(
                confirmingRefresh
                  ? "study_refresh_deck"
                  : confirmation?.operation === "reschedule"
                    ? "study_reschedule_deck"
                    : confirmation?.operation === "delete"
                      ? "study_delete_deck"
                      : confirmation?.operation === "clearNew"
                        ? "study_clear_new"
                        : "study_clear_deck",
              )}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  );
}

function StudyRows({
  row,
  busy,
  start,
  manage,
  edit,
  editReview,
  showStatistics,
}: {
  showStatistics: (scope: StatisticsScope) => void;
  row: Responses["studyOverview"][number];
  busy: boolean;
  start: (language: string, deckId?: string) => Promise<void>;
  manage: (action: DeckAction) => void;
  edit: (id: string | undefined, parentId: string | null) => void;
  editReview: (id: string) => void;
}) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const parents = new Map(row.decks.map(({ id, parentId }) => [id, parentId]));
  const hasChild = new Set(parents.values());
  const visible = row.decks.filter((deck) => {
    let parentId = deck.parentId;
    while (parentId) {
      if (collapsed.has(parentId)) return false;
      parentId = parents.get(parentId) ?? null;
    }
    return true;
  });
  return (
    <>
      {[
        {
          ...row,
          id: undefined,
          name: languageLabel(row.language),
          label: languageLabel(row.language),
          depth: -1,
          parentId: null,
        },
        ...(collapsed.has(row.language)
          ? []
          : [
              {
                ...row.mined,
                id: "mined",
                name: t("study_mined_words"),
                label: t("study_mined_words"),
                depth: 0,
                parentId: null,
              },
              ...visible,
            ]),
      ].map((deck) => {
        // Grammar drills cover German paradigms only for now.
        const drill = row.language === "de" && (
          <Menu.Item
            component="a"
            href={`#drill/${row.language}${deck.id ? `/${encodeURIComponent(deck.id)}` : ""}`}
            leftSection={<Dumbbell size={16} />}
          >
            {t("drill_open")}
          </Menu.Item>
        );
        const actions = !deck.id ? (
          drill && (
            <Menu position="bottom-end" withinPortal>
              <Menu.Target>
                <ActionIcon
                  variant="subtle"
                  aria-label={t("study_deck_actions_for", {
                    language: languageName(row.language),
                    name: deck.label,
                  })}
                  onClick={(event) => event.stopPropagation()}
                  disabled={busy}
                >
                  <MoreHorizontal aria-hidden size={20} />
                </ActionIcon>
              </Menu.Target>
              <Menu.Dropdown onClick={(event) => event.stopPropagation()}>
                {drill}
              </Menu.Dropdown>
            </Menu>
          )
        ) : (
          <Menu position="bottom-end" withinPortal>
            <Menu.Target>
              <ActionIcon
                variant="subtle"
                aria-label={t("study_deck_actions_for", {
                  language: languageName(row.language),
                  name: deckPathLabel(deck.name),
                })}
                onClick={(event) => event.stopPropagation()}
                disabled={busy}
              >
                <MoreHorizontal aria-hidden size={20} />
              </ActionIcon>
            </Menu.Target>
            <Menu.Dropdown onClick={(event) => event.stopPropagation()}>
              <Menu.Item
                component="a"
                href={`#words/${row.language}/${encodeURIComponent(deck.id!)}`}
                leftSection={<List size={16} />}
              >
                {t("study_view_words")}
              </Menu.Item>
              {drill}
              <Menu.Item
                leftSection={<ChartNoAxesColumn size={16} />}
                onClick={() =>
                  showStatistics({ language: row.language, deckId: deck.id })
                }
              >
                {t("srs_stats_title")}
              </Menu.Item>
              {"dictionaryId" in deck && deck.dictionaryId && (
                <Menu.Item
                  leftSection={<RefreshCw size={16} />}
                  onClick={() =>
                    manage({
                      language: row.language,
                      deckId: deck.id!,
                      name: deckPathLabel(deck.name),
                      operation: "refresh",
                      dictionaryId: deck.dictionaryId,
                    })
                  }
                >
                  {t("study_refresh_deck")}
                </Menu.Item>
              )}
              <Menu.Item
                leftSection={<CalendarClock size={16} />}
                disabled={!deck.wordCount}
                onClick={() =>
                  manage({
                    language: row.language,
                    deckId: deck.id!,
                    name: deckPathLabel(deck.name),
                    operation: "reschedule",
                  })
                }
              >
                {t("study_reschedule_deck")}
              </Menu.Item>
              <Menu.Item
                leftSection={<SlidersHorizontal size={16} />}
                onClick={() => editReview(deck.id!)}
              >
                {t("deck_review_settings")}
              </Menu.Item>
              {deck.id !== "mined" && (
                <>
                  <Menu.Item
                    leftSection={<Pencil size={16} />}
                    onClick={() => edit(deck.id, deck.parentId)}
                  >
                    {t("study_edit_deck")}
                  </Menu.Item>
                  <Menu.Item
                    leftSection={<FolderPlus size={16} />}
                    onClick={() => edit(undefined, deck.id!)}
                  >
                    {t("study_add_subdeck")}
                  </Menu.Item>
                </>
              )}
              <Menu.Divider />
              <Menu.Item
                color="red"
                leftSection={<Eraser size={16} />}
                disabled={!deck.wordCount}
                onClick={() =>
                  manage({
                    language: row.language,
                    deckId: deck.id!,
                    name: deckPathLabel(deck.name),
                    operation: "clearNew",
                  })
                }
              >
                {t("study_clear_new")}
              </Menu.Item>
              <Menu.Item
                color="red"
                leftSection={<Eraser size={16} />}
                disabled={!deck.wordCount}
                onClick={() =>
                  manage({
                    language: row.language,
                    deckId: deck.id!,
                    name: deckPathLabel(deck.name),
                    operation: "clear",
                  })
                }
              >
                {t("study_clear_deck")}
              </Menu.Item>
              {deck.id !== "mined" && (
                <Menu.Item
                  color="red"
                  leftSection={<Trash2 size={16} />}
                  onClick={() =>
                    manage({
                      language: row.language,
                      deckId: deck.id!,
                      name: deckPathLabel(deck.name),
                      operation: "delete",
                    })
                  }
                >
                  {t("study_delete_deck")}
                </Menu.Item>
              )}
            </Menu.Dropdown>
          </Menu>
        );
        const labelButton = (
          <NavLink
            component="button"
            label={deck.label}
            title={deck.label}
            flex={1}
            miw={0}
            noWrap
            p={0}
            bg="transparent"
            fw={deck.id ? undefined : 600}
            disabled={busy}
            aria-disabled={!deck.total || busy}
            onClick={(event) => {
              event.stopPropagation();
              if (deck.total) void start(row.language, deck.id);
            }}
          />
        );
        const key = deck.id ?? row.language;
        const hasChildren = !deck.id || hasChild.has(deck.id);
        const name = (
          <Group gap={0} wrap="nowrap" miw={0}>
            {hasChildren ? (
              <ActionIcon
                aria-label={t(
                  collapsed.has(key)
                    ? "study_expand_deck"
                    : "study_collapse_deck",
                  { name: deck.label },
                )}
                aria-expanded={!collapsed.has(key)}
                disabled={busy}
                onClick={(event) => {
                  event.stopPropagation();
                  setCollapsed((previous) => {
                    const next = new Set(previous);
                    if (next.has(key)) next.delete(key);
                    else next.add(key);
                    return next;
                  });
                }}
              >
                {collapsed.has(key) ? (
                  <ChevronRight size={20} />
                ) : (
                  <ChevronDown size={20} />
                )}
              </ActionIcon>
            ) : deck.id ? (
              <Box
                w={{ base: "var(--mantine-spacing-xs)", sm: "2.75rem" }}
                flex="0 0 auto"
              />
            ) : null}
            {labelButton}
          </Group>
        );
        return (
          <Table.Tr
            key={deck.id || row.language}
            onClick={() => {
              if (!busy && deck.total) void start(row.language, deck.id);
            }}
            style={{ cursor: busy || !deck.total ? "default" : "pointer" }}
          >
            <Table.Td
              pl={
                deck.depth > 0
                  ? {
                      base: `calc(var(--mantine-spacing-xs) * ${Math.min(deck.depth, 3)})`,
                      sm: `calc(var(--mantine-spacing-md) * ${deck.depth})`,
                    }
                  : 0
              }
            >
              {name}
            </Table.Td>
            {(
              [
                ["new", deck.fresh, "blue"],
                ["srs_queue_learning", deck.learning, "orange"],
                ["due", deck.due, "green"],
              ] as const
            ).map(([label, count, color]) => (
              <Table.Td key={label} ta="right">
                <Text
                  component="span"
                  c={count ? color : "var(--mantine-color-dimmed)"}
                  title={t(label)}
                  aria-label={`${t(label)}: ${number(count)}`}
                >
                  {number(count)}
                </Text>
              </Table.Td>
            ))}
            <Table.Td ta="right" pl="xs">
              {actions}
            </Table.Td>
          </Table.Tr>
        );
      })}
    </>
  );
}
