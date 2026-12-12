import { usePronunciation } from "@/audio/hooks/usePronunciation";
import { playsPlural } from "@/audio/preferences";
import { stopAudio } from "@/audio/playback";
import type { CardDocument } from "@/cards/model";
import type { Settings } from "@/settings/model";
import type { ReviewWordSummary } from "@/vocabulary/model";
import { notifications } from "@mantine/notifications";
import { notifyAutoBury } from "@/srs/auto-bury-notice";
import { useChanges } from "@/shared/hooks/useChanges";
import { srsClient } from "@/srs/client";
import type { Request, Responses } from "@/srs/contracts";
import { useReviewClock } from "@/srs/hooks/useReviewClock";
import { useReviewControls } from "@/srs/hooks/useReviewControls";
import { useReviewPreload } from "@/srs/hooks/useReviewPreload";
import { useTimedReview } from "@/srs/hooks/useTimedReview";
import type { Schedule } from "@/srs/model";
import { queueGroup, type QueueProgress } from "@/srs/queue-order";
import { dayStart, studyDay } from "@/srs/study-day";
import { syncClient } from "@/sync/client";
import { reviewSyncLock } from "@/sync/contracts";
import { startReader } from "@/reader/controller";
import { useCallback, useEffect, useRef, useState } from "react";
import { ContentScriptContext } from "wxt/utils/content-script-context";

export type SessionAnswer = {
  id: string;
  rating: number;
  introduced: boolean;
  recall: boolean;
  durationMs: number;
};

export function useReviewSession({
  settings,
  deckId,
}: {
  settings: Settings;
  deckId?: string;
}) {
  const [queue, setQueue] = useState<Responses["queue"]>();
  const [answers, setAnswers] = useState<SessionAnswer[]>([]);
  const limits =
    useRef<Extract<Request, { action: "queue" }>["limits"]>(undefined);
  const [revealed, setRevealed] = useState(false);
  const [preview, setPreview] = useState<{
    id: string;
    version: number;
    times: number[];
  }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const queueRevision = useRef(0);
  const previous = useRef<QueueProgress | undefined>(undefined);
  const beforeLastGrade = useRef<{
    id: string;
    previous?: QueueProgress;
  }>(undefined);
  const [last, setLast] = useState(sessionStorage.getItem("last-review") || "");
  // Grades save after the next card shows, so undo reads the latest saved
  // review here once that work has finished, not from an earlier render.
  const lastRef = useRef(last);
  function setLastReview(id: string) {
    lastRef.current = id;
    setLast(id);
    if (id) sessionStorage.setItem("last-review", id);
    else sessionStorage.removeItem("last-review");
  }
  const [example, setExample] = useState(0);
  const readingRef = useRef<HTMLDivElement>(null);
  const word = queue?.words[0];
  const reviewing = !!word || busy || (!queue && !error);
  useEffect(() => {
    if (!reviewing) return;
    const pending = new AbortController();
    const { promise, resolve } = Promise.withResolvers<void>();
    void navigator.locks
      .request(
        reviewSyncLock,
        { mode: "shared", signal: pending.signal },
        () => promise,
      )
      .then(() => syncClient({ action: "syncReviewEnded" }))
      .catch((error) => {
        if (!pending.signal.aborted) console.warn(error);
      });
    return () => {
      pending.abort();
      resolve();
    };
  }, [reviewing]);
  const times =
    preview?.id === word?.id && preview?.version === word?.srsVersion
      ? preview?.times || []
      : [];
  const activeCardId = useRef<string | undefined>(undefined);
  activeCardId.current = word?.id;
  useEffect(() => {
    if (!word || !readingRef.current) return;
    const ctx = new ContentScriptContext("review-reader");
    startReader(ctx, {
      root: readingRef.current!,
      scope: "extensionPages",
      settings,
      language: word.language,
    });
    return () => ctx.abort();
  }, [word?.id, word?.card?.reps, settings]);
  const preload = useReviewPreload(settings, queue);
  const { play: playAudio, cancel: cancelAudio } = usePronunciation({
    noteId: word?.noteId,
    cardId: word?.id,
    word: word?.wordId ? { ...word, id: word.wordId } : undefined,
    followingForm:
      revealed && word && playsPlural(settings, word.language)
        ? queue?.document?.study?.plural
        : undefined,
    settings,
    onError: setError,
    prepareRecording: preload.loadAudio,
  });
  const [sentences, setSentences] = useState<{
    id: string;
    contexts: Responses["sentenceExamples"];
    loading: boolean;
  }>({ id: "", contexts: [], loading: false });
  const encounter = queue?.document?.noteType.id.startsWith("reader:")
    ? queue.document.note.encounter
    : undefined;
  const splitFrequency = queue?.document?.note.frequency?.split;
  const contexts = encounter
    ? [encounter.context]
    : !splitFrequency && sentences.id === word?.id
      ? sentences.contexts
      : [];
  const sentenceLoading =
    !encounter &&
    !splitFrequency &&
    !!word?.wordId &&
    (sentences.id !== word.id || sentences.loading);
  const context = encounter?.context ?? contexts[example];
  const [sentenceRevision, refreshSentences] = useState(0);
  const sentencesChanged = useCallback(
    () => refreshSentences((value) => value + 1),
    [],
  );
  useChanges(sentencesChanged, ["vocabulary"]);
  useEffect(() => {
    if (encounter || splitFrequency) return;
    let alive = true;
    setSentences((current) =>
      current.id === word?.id
        ? current
        : { id: word?.id || "", contexts: [], loading: !!word?.wordId },
    );
    if (word?.wordId)
      void preload
        .loadSentences(word.wordId)
        .then((value) => {
          if (alive) {
            setSentences({ id: word.id, contexts: value, loading: false });
          }
        })
        .catch((error) => {
          if (alive) {
            setSentences((current) => ({ ...current, loading: false }));
            setError(error.message);
          }
        });
    return () => {
      alive = false;
    };
  }, [
    word?.id,
    word?.version,
    encounter,
    splitFrequency,
    settings,
    sentenceRevision,
    preload,
  ]);
  const duration = useReviewClock(`${word?.id}:${word?.card?.reps}`);
  const fetchQueue = useCallback(
    async (currentCardId?: string) => {
      const value = await srsClient({
        action: "queue",
        currentCardId,
        previous: previous.current,
        language: settings.studyLanguage,
        deckId,
        limits: limits.current,
      });
      const first = value.words[0];
      if (first && value.document) {
        const prepared = await preload.loadDocument(first, value.document);
        if (prepared)
          value.document = { ...value.document, study: prepared.study };
      }
      return value;
    },
    [deckId, settings.studyLanguage, preload],
  );
  // Server work for cards already left behind runs here in order, so the
  // next card shows at once and queue refreshes wait until it is saved.
  const pending = useRef(0);
  const work = useRef<Promise<unknown>>(Promise.resolve());
  const leaving = useRef<Promise<void>>(Promise.resolve());
  const undoing = useRef(false);
  const loadQueue = useCallback(
    (preserveCurrent: boolean) => {
      if (busyRef.current || pending.current) return;
      const revision = ++queueRevision.current;
      void fetchQueue(preserveCurrent ? activeCardId.current : undefined)
        .then((value) => {
          if (revision !== queueRevision.current) return;
          if (value.words[0]?.id !== activeCardId.current) {
            setRevealed(false);
            setExample(0);
          }
          setQueue(value);
        })
        .catch((error) => {
          if (revision === queueRevision.current) setError(error.message);
        });
    },
    [fetchQueue],
  );
  const load = useCallback(() => loadQueue(false), [loadQueue]);
  const refresh = useCallback(() => loadQueue(true), [loadQueue]);
  function inBackground(task: () => Promise<void>) {
    pending.current++;
    const run = work.current.then(task);
    work.current = run.catch(() => {});
    void run
      .catch((failure: Error) => setError(failure.message))
      .finally(() => {
        if (--pending.current === 0) refresh();
      });
    return run;
  }
  /** Shows the next prepared card without waiting for the server. */
  async function advance() {
    const current = queue;
    const next = current?.words[1];
    if (!current || !next) return false;
    const document = await preload.loadDocument(next).catch(() => undefined);
    if (!document) return false;
    ++queueRevision.current;
    setRevealed(false);
    setExample(0);
    setQueue({
      ...current,
      words: current.words.slice(1),
      document,
      remaining: Math.max(0, current.remaining - 1),
    });
    return true;
  }
  /**
   * Leaves the current card for the next one and saves the change behind it.
   * Without a prepared next card, waits for the server and loads the queue.
   */
  async function leaveCard(
    task: (card: ReviewWordSummary) => Promise<void>,
    turn?: number,
  ) {
    if (!word || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    stopAudio();
    const left = Promise.withResolvers<void>();
    leaving.current = left.promise;
    const current = word;
    if (turn !== undefined) recordQueueTurn(current.card!, turn);
    try {
      if (await advance()) {
        void inBackground(() => task(current));
        return;
      }
      await inBackground(() => task(current));
      const revision = ++queueRevision.current;
      const value = await fetchQueue();
      if (revision === queueRevision.current) {
        setRevealed(false);
        setExample(0);
        setQueue(value);
      }
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      busyRef.current = false;
      setBusy(false);
      left.resolve();
    }
  }
  /** Shows a saved note edit at once instead of after the next queue load. */
  function patchNote(noteId: string, note: Partial<CardDocument["note"]>) {
    setQueue((current) =>
      current?.document?.note.id === noteId
        ? {
            ...current,
            document: {
              ...current.document,
              note: { ...current.document.note, ...note },
            },
          }
        : current,
    );
  }
  useEffect(() => {
    previous.current = undefined;
    beforeLastGrade.current = undefined;
  }, [deckId, settings.studyLanguage]);
  useEffect(() => {
    load();
    return () => {
      queueRevision.current++;
    };
  }, [load]);
  useChanges(refresh, [
    "vocabulary",
    "srs",
    "settings",
    "dictionaries",
    "dictionaryVisibility",
    "collection",
  ]);
  useEffect(() => {
    setRevealed(false);
    setExample(0);
    stopAudio();
  }, [word?.id, word?.card?.reps]);
  const revealedForPreview = settings.algorithm === "rwkv" && revealed;
  useEffect(() => {
    if (!word) return;
    let alive = true;
    void srsClient({
      action: "preview",
      id: word.id,
      cardId: word.id,
      durationMs: duration(),
    })
      .then((value) => {
        if (alive)
          setPreview({ id: word.id, version: word.srsVersion, times: value });
      })
      .catch((error) => {
        if (alive) setError(error.message);
      });
    return () => {
      alive = false;
    };
  }, [word?.id, word?.srsVersion, settings, revealedForPreview, duration]);
  useEffect(() => {
    if (!queue?.wakeAt) return;
    const timer = setTimeout(
      refresh,
      Math.min(Math.max(500, queue.wakeAt - Date.now() + 50), 60000),
    );
    return () => clearTimeout(timer);
  }, [queue, refresh]);
  useEffect(() => {
    function resumed() {
      if (!document.hidden) refresh();
    }
    document.addEventListener("visibilitychange", resumed);
    return () => document.removeEventListener("visibilitychange", resumed);
  }, [refresh]);
  function recordQueueTurn(card: Schedule, time: number) {
    const day = studyDay(time, settings.rolloverHour);
    const group = queueGroup(card, dayStart(day, settings.rolloverHour));
    if (group === "learning") return;
    const progress =
      previous.current?.day === day
        ? previous.current
        : { day, newSeen: 0, reviewsSeen: 0 };
    previous.current =
      group === "fresh"
        ? { ...progress, newSeen: progress.newSeen + 1 }
        : {
            ...progress,
            reviewsSeen: progress.reviewsSeen + 1,
            interdayReview: group,
          };
  }
  async function gradeWord(rating: number) {
    if (!word || !revealed) return;
    const durationMs = duration();
    const time = Date.now();
    const before = previous.current;
    await leaveCard(async (graded) => {
      const card = graded.card!;
      const result = await srsClient({
        action: "grade",
        id: graded.id,
        cardId: graded.id,
        rating,
        version: graded.srsVersion,
        source: "review",
        durationMs,
        time,
      });
      if (result.autoBuried) notifyAutoBury(result.reviewId);
      beforeLastGrade.current = { id: result.reviewId, previous: before };
      setLastReview(result.reviewId);
      setAnswers((answers) => [
        ...answers,
        {
          id: result.reviewId,
          rating,
          introduced: card.state === 0,
          recall:
            card.state === 2 ||
            (card.lastReviewAt !== null &&
              studyDay(card.lastReviewAt, settings.rolloverHour) <
                studyDay(time, settings.rolloverHour)),
          durationMs,
        },
      ]);
    }, time);
  }
  function reveal() {
    cancelAudio();
    setRevealed(true);
  }
  async function bury() {
    cancelAudio();
    await leaveCard(async (card) => {
      await srsClient({ action: "bury", cardId: card.id });
    }, Date.now());
  }
  const timer = useTimedReview({
    settings: settings.timedReview,
    identity: word ? `${word.id}:${word.card?.reps}` : "",
    newCard: word?.card?.state === 0,
    revealed,
    ready: !!word && !busy && !sentenceLoading,
    root: readingRef,
    onReveal: reveal,
    onFail: () => void gradeWord(1),
  });
  useReviewControls({
    settings,
    onGrade:
      word && revealed && !busy
        ? (rating) => void gradeWord(rating)
        : undefined,
    onFlip:
      word && !busy
        ? () => {
            if (revealed) void gradeWord(3);
            else reveal();
          }
        : undefined,
    onUndo: last && !busy ? () => void undo() : undefined,
    onPauseTimer: timer.enabled && timer.phase ? timer.togglePause : undefined,
  });
  async function undo() {
    if (undoing.current || (!lastRef.current && !pending.current)) return;
    undoing.current = true;
    try {
      // Undo the answer the user just gave: let the card change and the
      // grade save finish before choosing what to undo.
      await leaving.current;
      await work.current;
      const id = lastRef.current;
      if (!id || busyRef.current) return;
      busyRef.current = true;
      const revision = ++queueRevision.current;
      setBusy(true);
      setError("");
      try {
        const { cardId } = await srsClient({ action: "undo", id });
        const checkpoint = beforeLastGrade.current;
        previous.current =
          checkpoint?.id === id ? checkpoint.previous : undefined;
        beforeLastGrade.current = undefined;
        notifications.hide(id);
        setAnswers((answers) => answers.filter((answer) => answer.id !== id));
        setLastReview("");
        // Show the undone card again before anything else that is due.
        const value = await fetchQueue(cardId);
        if (revision === queueRevision.current) {
          setRevealed(false);
          setExample(0);
          setQueue(value);
        }
      } catch (error) {
        setError((error as Error).message);
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    } finally {
      undoing.current = false;
    }
  }
  async function studyMore() {
    if (busyRef.current || !queue) return;
    busyRef.current = true;
    const revision = ++queueRevision.current;
    setBusy(true);
    setError("");
    const before = limits.current;
    const beforeProgress = previous.current;
    previous.current = undefined;
    limits.current = {
      newLimit: queue.limits.newLimit + 10,
      reviewLimit:
        queue.limits.reviewLimit === null
          ? null
          : queue.limits.reviewLimit + 50,
    };
    try {
      const value = await fetchQueue();
      if (revision === queueRevision.current) {
        beforeLastGrade.current = undefined;
        setRevealed(false);
        setExample(0);
        setQueue(value);
      }
    } catch (error) {
      limits.current = before;
      previous.current = beforeProgress;
      setError((error as Error).message);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  return {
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
    last,
    example,
    setExample,
    word,
    context,
    contexts,
    sentenceLoading,
    load,
    refresh,
    gradeWord,
    bury,
    leaveCard,
    patchNote,
    playAudio,
    reveal,
    undo,
  };
}
