import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import { useElementSize, useMediaQuery } from "@mantine/hooks";
import { browser } from "wxt/browser";
import { lookupClient } from "@/lookup/client";
import { escapeHtml } from "@/cards/snapshot";
import { useCardMedia } from "@/media/hooks/useCardMedia";
import { CardViewer } from "@/cards/components/CardViewer";
import { reviewAnswerMaxLength } from "@/cards/model";
import { installCardGestures } from "@/cards/sandbox/input";
import type { CardGesture, CardSelection } from "@/cards/sandbox/protocol";
import { fieldText } from "@/cards/field-text";
import { SentenceTranslation } from "@/translation/components/SentenceTranslation";
import type { ReadingContext } from "@/vocabulary/model";
import { CardTools } from "@/cards/components/CardTools";
import { ChevronRight, FilePenLine, RefreshCw } from "lucide-react";
import { refreshNote, saveNoteFields } from "@/cards/storage";
import { rpc } from "@/platform/messaging/send";
import {
  Badge,
  ActionIcon,
  Box,
  Button,
  Group,
  HoverCard,
  Menu,
  Modal,
  Paper,
  Progress,
  ScrollArea,
  Stack,
  Text,
} from "@mantine/core";
import { AudioButton } from "@/audio/components/AudioButton";
import { playBlob } from "@/audio/playback";
import { playsPlural } from "@/audio/preferences";
import { FrequencyBadge } from "@/dictionaries/components/FrequencyBadge";
import type { Settings } from "@/settings/model";
import { number, t } from "@/shared/i18n/i18n";
import { ErrorBox } from "@/shared/ui/ErrorBox";
import { Ratings } from "@/srs/components/Ratings";
import { useReviewSession } from "@/srs/hooks/useReviewSession";
import { SessionProgress } from "@/srs/components/SessionProgress";
import { SessionSummary } from "@/srs/components/SessionSummary";
import { vocabularyClient } from "@/vocabulary/client";
import classes from "./ReviewPage.module.css";
import {
  ArrowLeft,
  CalendarClock,
  Check,
  Eye,
  Pause,
  Play,
  Timer,
  Trash2,
  Undo2,
  MoreHorizontal,
} from "lucide-react";

/** Puts a swiped card back in place at once, without animating its return. */
function settleSwipe(panel: HTMLElement) {
  if (!panel.dataset.reviewSwipe && !panel.dataset.reviewSwipeOut) return;
  panel.style.transition = "none";
  delete panel.dataset.reviewSwipe;
  delete panel.dataset.reviewSwipeOut;
  void panel.offsetWidth;
  panel.style.transition = "";
}

export function ReviewPage({
  settings,
  deckId,
}: {
  settings: Settings;
  deckId?: string;
}) {
  const {
    timer,
    readingRef,
    answers,
    studyMore,
    preload,
    queue,
    revealed,
    times,
    error,
    setError,
    busy,
    canUndo,
    example,
    setExample,
    word,
    context,
    contexts,
    sentenceLoading,
    refresh,
    gradeWord,
    bury,
    leaveCard,
    patchNote,
    playAudio,
    reveal,
    undo,
  } = useReviewSession({ settings, deckId });
  const [lookupSession, setLookupSession] = useState("");
  const [toolsNote, setToolsNote] = useState("");
  const [selection, setSelection] = useState<CardSelection>();
  const touch = useMediaQuery("(pointer: coarse)");
  const [savingAnswer, setSavingAnswer] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  function handleGesture(gesture: CardGesture, progress?: number) {
    const panel = readingRef.current;
    if (panel && progress === 0) {
      delete panel.dataset.reviewSwipe;
      return;
    }
    if (busy || lookupSession || toolsNote) return;
    if (progress !== undefined) {
      if (panel) {
        panel.dataset.reviewSwipe = gesture;
        const limit = gesture === "reveal" ? 1 : 8;
        panel.style.setProperty(
          "--review-swipe-progress",
          String(Math.min(progress, limit)),
        );
      }
      return;
    }
    if (gesture === "reveal") {
      if (!revealed) reveal();
      return;
    }
    if (!revealed) {
      if (panel) delete panel.dataset.reviewSwipe;
      return;
    }
    // The card flies off screen while the next one is shown.
    if (panel) panel.dataset.reviewSwipeOut = gesture;
    void gradeWord(gesture === "again" ? 1 : 3).finally(() => {
      if (panel?.dataset.reviewSwipeOut) settleSwipe(panel);
    });
  }
  const handleViewportGesture = useEffectEvent(handleGesture);
  useEffect(() => {
    const target = viewport.current;
    if (!target || !word?.id) return;
    const panel = readingRef.current;
    const stop = installCardGestures(
      target,
      revealed ? "back" : "front",
      handleViewportGesture,
      () => target.scrollTop + target.clientHeight >= target.scrollHeight - 1,
      false,
      handleViewportGesture,
    );
    return () => {
      stop();
      if (panel) settleSwipe(panel);
    };
  }, [word?.id, revealed]);
  const displayedCard = useRef("");
  const cardReady = useCallback((id: string) => {
    if (displayedCard.current !== id && viewport.current)
      viewport.current.scrollTop = 0;
    displayedCard.current = id;
  }, []);
  const openLookup = useCallback(
    (term: string) => {
      if (!word) return;
      void lookupClient({
        action: "createSession",
        term,
        context:
          context?.surface === term
            ? { ...context, language: word.language }
            : {
                language: word.language,
                sentence: term,
                surface: term,
                start: 0,
                end: term.length,
                url: location.href,
                title: document.title,
                mined: Date.now(),
              },
      })
        .then(setLookupSession)
        .catch((error: Error) => setError(error.message));
    },
    [word?.language, context],
  );
  const sentenceAudio = useCardMedia(
    word?.wordId || "",
    "audio",
    context?.sentence || "",
    queue?.document?.note.id,
  );
  const translationContext = useMemo((): ReadingContext | undefined => {
    const document = queue?.document;
    if (!document?.noteType.id.startsWith("reader:")) return;
    if (context) return context;
    const { sentence, translation } = document.noteType.bindings;
    if (sentence === undefined) return;
    const text = fieldText(document.note.fields[sentence] || "");
    if (!text) return;
    return {
      sentence: text,
      surface: text,
      start: 0,
      end: text.length,
      url: "",
      title: "",
      mined: document.note.created,
      translation:
        translation === undefined
          ? undefined
          : {
              text: fieldText(document.note.fields[translation] || ""),
              language: settings.nativeLanguage,
            },
    };
  }, [queue?.document, context, settings.nativeLanguage]);
  const translationKey = JSON.stringify([
    word?.noteId,
    translationContext?.sentence,
    settings.nativeLanguage,
  ]);
  const [displayTranslation, setDisplayTranslation] = useState<{
    key: string;
    value?: ReadingContext["translation"];
  }>();
  const initialTranslation =
    translationContext?.customTranslations?.[settings.nativeLanguage] ??
    (translationContext?.translation?.language === settings.nativeLanguage
      ? translationContext.translation.text
      : "");
  const translationText = !settings.showSentenceTranslation
    ? ""
    : displayTranslation?.key === translationKey
      ? displayTranslation.value?.text || ""
      : settings.autoTranslateSentences ||
          translationContext?.customTranslations?.[settings.nativeLanguage]
        ? initialTranslation
        : "";
  const { ref: headerRef, height: headerHeight } = useElementSize();
  const image = queue?.document?.noteType.bindings.image;
  const hasBackground = !!(
    queue?.document?.noteType.id.startsWith("reader:") &&
    image !== undefined &&
    queue.document.note.fields[image]
  );
  const viewerDocument = useMemo(() => {
    const document = queue?.document;
    if (!word || !document?.noteType.id.startsWith("reader:")) return document;
    const { note, noteType, study } = document;
    const fields = [...note.fields];
    const bindings = noteType.bindings;
    if (context && bindings.sentence !== undefined) {
      const { sentence, surface, start, end } = context;
      fields[bindings.sentence] = surface
        ? `${escapeHtml(sentence.slice(0, start))}<mark style="color:inherit;background:var(--mantine-color-violet-light)">${escapeHtml(surface)}</mark>${escapeHtml(sentence.slice(end))}`
        : escapeHtml(sentence);
    }
    if (bindings.translation !== undefined)
      fields[bindings.translation] = escapeHtml(translationText);
    // The header plays this sentence's recording next to the word audio.
    if (context && bindings.sentenceAudio !== undefined)
      fields[bindings.sentenceAudio] = "";
    return {
      ...document,
      note: { ...note, fields },
      // Only inset the text. The picture extends behind the review toolbar.
      noteType: hasBackground
        ? {
            ...noteType,
            css:
              noteType.css +
              `body.card{padding-top:calc(${headerHeight}px + var(--mantine-spacing-md,1rem))}`,
          }
        : noteType,
      // The grammar label describes the card's own sentence only.
      study:
        study && note.encounter && context !== note.encounter.context
          ? { ...study, grammar: undefined }
          : study,
    };
  }, [queue?.document, context, translationText, hasBackground, headerHeight]);
  const sentenceRecording =
    context && revealed ? sentenceAudio?.media?.blob : undefined;
  async function useSelectedAnswer(text: string) {
    if (!word || !revealed || savingAnswer) return;
    setSelection(undefined);
    setSavingAnswer(true);
    setError("");
    // The answer shows at once; the card is saved behind it.
    patchNote(word.noteId, { reviewAnswer: text });
    try {
      await saveNoteFields(word.noteId, { reviewAnswer: text });
      void rpc({ action: "invalidate" }).catch(() => {});
    } catch (error) {
      setError((error as Error).message);
      refresh();
    } finally {
      setSavingAnswer(false);
    }
  }
  const canSaveSelection =
    revealed &&
    selection &&
    selection.text.length <= reviewAnswerMaxLength &&
    selection.text !== viewerDocument?.note.reviewAnswer;
  const back = (
    <ActionIcon
      component="a"
      href="#review"
      title={t("study_end_session")}
      aria-label={t("study_end_session")}
    >
      <ArrowLeft aria-hidden size={16} />
    </ActionIcon>
  );
  return (
    <Stack
      data-srs-reader-review
      mih="calc(100dvh - var(--app-shell-header-offset, 0px) - 2 * var(--mantine-spacing-md))"
      h={
        word
          ? "calc(100dvh - var(--app-shell-header-offset, 0px) - 2 * var(--mantine-spacing-md))"
          : undefined
      }
      gap="xs"
    >
      {!word && <Group>{back}</Group>}
      {word && queue && (
        <SessionProgress queue={queue} answers={answers} back={back}>
          <Group gap={4} wrap="nowrap" justify="flex-end" align="center">
            <ActionIcon
              variant={timer.enabled ? "light" : "subtle"}
              title={t(
                timer.enabled ? "timed_review_disable" : "timed_review_enable",
              )}
              aria-label={t(
                timer.enabled ? "timed_review_disable" : "timed_review_enable",
              )}
              aria-pressed={timer.enabled}
              disabled={busy}
              onClick={timer.toggle}
            >
              <Timer aria-hidden size={16} />
            </ActionIcon>
            <Menu>
              <Menu.Target>
                <ActionIcon
                  title={t("actions")}
                  aria-label={t("actions")}
                  disabled={busy}
                >
                  <MoreHorizontal aria-hidden size={16} />
                </ActionIcon>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Item
                  leftSection={<FilePenLine aria-hidden size={16} />}
                  onClick={() => setToolsNote(queue.document!.note.id)}
                >
                  {t("card_edit")}
                </Menu.Item>
                {timer.enabled && timer.phase && (
                  <Menu.Item
                    leftSection={
                      timer.manualPaused ? (
                        <Play aria-hidden size={16} />
                      ) : (
                        <Pause aria-hidden size={16} />
                      )
                    }
                    onClick={timer.togglePause}
                  >
                    {t(
                      timer.manualPaused
                        ? "timed_review_resume"
                        : "timed_review_pause",
                    )}
                  </Menu.Item>
                )}
                {queue.document!.note.wordId &&
                  queue.document!.noteType.bindings.definitions !==
                    undefined && (
                    <Menu.Item
                      leftSection={<RefreshCw aria-hidden size={16} />}
                      onClick={() =>
                        void refreshNote(word.noteId)
                          .then(refresh)
                          .catch((error: Error) => setError(error.message))
                      }
                    >
                      {t("refresh_from_dictionary")}
                    </Menu.Item>
                  )}
                <Menu.Item
                  leftSection={<Check aria-hidden="true" size={16} />}
                  disabled={busy || !word.wordId}
                  onClick={() =>
                    void leaveCard(async (card) => {
                      await vocabularyClient({
                        action: "known",
                        id: card.wordId!,
                        term: card.lemma,
                        value: true,
                      });
                    })
                  }
                >
                  {t("master")}
                </Menu.Item>
                <Menu.Item
                  leftSection={<Pause aria-hidden="true" size={16} />}
                  disabled={busy}
                  onClick={() =>
                    void leaveCard(async (card) => {
                      await vocabularyClient({
                        action: "suspend",
                        cardId: card.id,
                        value: true,
                      });
                    })
                  }
                >
                  {t("suspend")}
                </Menu.Item>
                <Menu.Item
                  leftSection={<CalendarClock aria-hidden size={16} />}
                  disabled={busy}
                  onClick={() => void bury()}
                >
                  {t("bury_card")}
                </Menu.Item>
                {word.wordId && (
                  <Menu.Item
                    color="red"
                    leftSection={<Trash2 aria-hidden size={16} />}
                    disabled={busy}
                    onClick={() => {
                      const contextual = !!queue.document!.note.encounter;
                      if (
                        !confirm(
                          t(
                            contextual
                              ? "delete_contextual_card_confirm"
                              : "delete_word_and_recording_confirm",
                            { lemma: word.lemma },
                          ),
                        )
                      )
                        return;
                      void leaveCard(async (card) => {
                        await vocabularyClient({
                          action: "deleteWord",
                          id: card.wordId!,
                          // A card from a reading context is forgotten alone.
                          ...(contextual ? { cardId: card.id } : {}),
                        });
                      });
                    }}
                  >
                    {t("forget")}
                  </Menu.Item>
                )}
              </Menu.Dropdown>
            </Menu>
          </Group>
        </SessionProgress>
      )}
      {word && queue?.document && (
        <CardTools
          key={queue.document.note.id}
          opened={toolsNote === queue.document.note.id}
          onClose={() => setToolsNote("")}
          document={queue.document}
          settings={settings}
          context={context}
          onChanged={(saved) => {
            if (saved) patchNote(queue.document!.note.id, saved);
            refresh();
          }}
        />
      )}
      {word && timer.enabled && settings.timedReview.showBar && (
        <HoverCard
          events={{ hover: true, focus: true, touch: false }}
          disabled={!timer.phase}
          role="tooltip"
          withArrow
        >
          <HoverCard.Target>
            <Progress
              data-srs-reader
              tabIndex={timer.phase ? 0 : undefined}
              aria-label={t("timed_review_countdown")}
              value={
                timer.phase && timer.duration
                  ? (timer.seconds / timer.duration) * 100
                  : 0
              }
              size="xs"
              color={
                timer.phase === "fail" || timer.expired ? "red" : undefined
              }
              transitionDuration={!timer.phase || timer.paused ? 0 : 1000}
            />
          </HoverCard.Target>
          <HoverCard.Dropdown>
            <Stack gap={0} align="center">
              <Text variant="supporting">
                {t(
                  timer.phase === "fail"
                    ? "timed_review_again_in"
                    : timer.phase === "question"
                      ? "timed_review_question"
                      : "timed_review_answer",
                )}
              </Text>
              <Text
                role="timer"
                aria-live="off"
                fw={600}
                style={{ fontVariantNumeric: "tabular-nums" }}
              >
                {number(Math.floor(timer.seconds / 60))}:
                {number(timer.seconds % 60, {
                  minimumIntegerDigits: 2,
                })}
              </Text>
              {timer.paused && (
                <Text variant="supporting">{t("timed_review_paused")}</Text>
              )}
              {timer.expired && (
                <Text role="status">{t("timed_review_expired")}</Text>
              )}
            </Stack>
          </HoverCard.Dropdown>
        </HoverCard>
      )}
      <Modal
        closeButtonProps={{ "aria-label": t("close"), size: "xl" }}
        opened={!!lookupSession}
        onClose={() => setLookupSession("")}
        title={t("dictionary_lookup")}
        size="lg"
      >
        <Box
          component="iframe"
          src={
            lookupSession
              ? `${browser.runtime.getURL("/lookup.html")}?session=${encodeURIComponent(lookupSession)}`
              : undefined
          }
          title={t("dictionary_lookup")}
          w="100%"
          h="70dvh"
          style={{ border: 0 }}
        />
      </Modal>
      <ErrorBox error={error} />
      {word ? (
        <>
          <Box flex={1} mih={0} className={classes.swipeViewport}>
            <Paper
              data-review-card
              className={classes.swipeCard}
              ref={readingRef}
              p={0}
              h="100%"
              mih={0}
              pos="relative"
            >
              <ScrollArea
                viewportRef={viewport}
                h="100%"
                type="auto"
                scrollbars="y"
                offsetScrollbars={hasBackground ? false : "y"}
                overscrollBehavior="contain"
                onScrollPositionChange={() => setSelection(undefined)}
                viewportProps={{ tabIndex: 0 }}
                styles={{ content: { minHeight: "100%" } }}
              >
                <Stack gap="xs" pos="relative">
                  <Group
                    ref={headerRef}
                    pos={hasBackground ? "absolute" : undefined}
                    top={0}
                    w="100%"
                    style={{ zIndex: 1 }}
                    data-review-card-header
                    data-srs-reader
                    px="md"
                    pt="md"
                    gap="xs"
                    wrap="nowrap"
                  >
                    <Badge>
                      {t(
                        [
                          "new",
                          "srs_queue_learning",
                          "review",
                          "srs_queue_relearning",
                        ][word.card!.state]!,
                      )}
                    </Badge>
                    <Group gap={4} flex={1} justify="flex-end" miw={0}>
                      {revealed &&
                        translationContext &&
                        settings.showSentenceTranslation && (
                          <SentenceTranslation
                            key={translationKey}
                            compact
                            context={translationContext}
                            language={word.language}
                            settings={settings}
                            autoTranslate={settings.autoTranslateSentences}
                            onDisplayChange={(value) =>
                              setDisplayTranslation({
                                key: translationKey,
                                value,
                              })
                            }
                          >
                            {(button, _translation, failure) => (
                              <>
                                {button}
                                {failure}
                              </>
                            )}
                          </SentenceTranslation>
                        )}
                      {word.wordId && (
                        <>
                          <FrequencyBadge
                            word={{ ...word, id: word.wordId, forms: [] }}
                            loadFrequencies={preload.loadFrequencies}
                          />
                          <AudioButton
                            noteId={word.noteId}
                            cardId={word.id}
                            word={{ ...word, id: word.wordId }}
                            followingForm={
                              revealed && playsPlural(settings, word.language)
                                ? queue?.document?.study?.plural
                                : undefined
                            }
                            settings={settings}
                            onError={setError}
                            prepareRecording={preload.loadAudio}
                          />
                        </>
                      )}
                      {sentenceRecording && (
                        <AudioButton
                          recording={sentenceRecording}
                          sentence={context?.sentence}
                          settings={settings}
                          onError={setError}
                        />
                      )}
                      {contexts.length > 1 && (
                        <ActionIcon
                          onClick={() =>
                            setExample((example + 1) % contexts.length)
                          }
                          title={t("another_example")}
                          aria-label={t("another_example")}
                        >
                          <ChevronRight aria-hidden size={16} />
                        </ActionIcon>
                      )}
                    </Group>
                  </Group>
                  <CardViewer
                    document={viewerDocument!}
                    wordAudio={word.wordId ? "toolbar" : undefined}
                    loadAssets={preload.loadAssets}
                    onReady={cardReady}
                    loading={
                      !!viewerDocument?.noteType.id.startsWith("reader:") &&
                      settings.front === "sentence" &&
                      sentenceLoading
                    }
                    revealed={revealed}
                    settings={settings}
                    onError={setError}
                    onLookup={openLookup}
                    onGesture={handleGesture}
                    onAutoplayFallback={() => {
                      // The answer side starts with the sentence recording, as
                      // it did when the card itself held it.
                      if (sentenceRecording)
                        void playBlob(
                          sentenceRecording,
                          settings.normalizeAudio,
                          true,
                        ).catch(() => {});
                      else void playAudio(undefined, true);
                    }}
                    onSelectionChange={setSelection}
                  />
                </Stack>
              </ScrollArea>
              {revealed ? (
                <>
                  <Badge
                    color="red"
                    data-swipe-cue="again"
                    aria-hidden="true"
                    className={classes.swipeCue}
                  >
                    {t("again")}
                  </Badge>
                  <Badge
                    color="green"
                    data-swipe-cue="good"
                    aria-hidden="true"
                    className={classes.swipeCue}
                  >
                    {t("good")}
                  </Badge>
                </>
              ) : (
                <Badge
                  data-swipe-cue="reveal"
                  aria-hidden="true"
                  className={classes.swipeCue}
                >
                  {t("show_answer")}
                </Badge>
              )}
            </Paper>
          </Box>
          {selection?.text && (
            <Menu
              opened
              onChange={(opened) => {
                if (!opened) setSelection(undefined);
              }}
              position="bottom"
              offset={touch ? 24 : undefined}
              floatingStrategy="fixed"
              trapFocus={false}
              returnFocus={false}
              menuItemTabIndex={0}
            >
              <Menu.Target>
                <Box
                  pos="fixed"
                  left={selection.x}
                  top={selection.y}
                  w={0}
                  h={0}
                  aria-hidden
                />
              </Menu.Target>
              <Menu.Dropdown onMouseDown={(event) => event.preventDefault()}>
                <Menu.Item
                  onClick={() => openLookup(selection.text.slice(0, 256))}
                >
                  {t("dictionary_lookup")}
                </Menu.Item>
                {canSaveSelection && (
                  <Menu.Item
                    disabled={busy || savingAnswer}
                    onClick={() => void useSelectedAnswer(selection.text)}
                  >
                    {t("review_answer_use_selection")}
                  </Menu.Item>
                )}
              </Menu.Dropdown>
            </Menu>
          )}
          <Group component="footer" wrap="nowrap" align="center" gap={4}>
            <ActionIcon
              size="input-md"
              title={t("undo_last_review")}
              aria-label={t("undo_last_review")}
              disabled={!canUndo || busy}
              onClick={() => void undo()}
            >
              <Undo2 aria-hidden size={16} />
            </ActionIcon>
            <Box display="grid" flex={1} miw={0}>
              <Box
                style={{
                  gridArea: "1 / 1",
                  visibility: revealed ? "hidden" : "visible",
                }}
                aria-hidden={revealed}
                inert={revealed}
              >
                <Button
                  fullWidth
                  h="var(--button-height)"
                  py={0}
                  onClick={reveal}
                  disabled={busy}
                  variant="filled"
                  leftSection={<Eye aria-hidden="true" size={16} />}
                >
                  {t("show_answer")}
                </Button>
              </Box>
              <Box
                style={{
                  gridArea: "1 / 1",
                  visibility: revealed ? "visible" : "hidden",
                }}
                aria-hidden={!revealed}
                inert={!revealed}
              >
                <Ratings
                  times={times}
                  disabled={busy || !revealed}
                  onlyAgainGood={settings.onlyAgainGood}
                  onGrade={(rating) => void gradeWord(rating)}
                />
              </Box>
            </Box>
          </Group>
        </>
      ) : (
        <Stack flex={1} justify="center" align="center">
          {queue && !busy && (
            <SessionSummary
              answers={answers}
              queue={queue}
              settings={settings}
              busy={busy}
              canUndo={canUndo}
              onStudyMore={() => void studyMore()}
              onUndo={() => void undo()}
            />
          )}
        </Stack>
      )}
    </Stack>
  );
}
