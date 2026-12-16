import type { Settings } from "@/settings/model";
import { useChanges } from "@/shared/hooks/useChanges";
import { t } from "@/shared/i18n/i18n";
import { srsClient } from "@/srs/client";
import { db } from "@/platform/database/db";
import type { Deck } from "@/srs/deck-model";
import { deckTree } from "@/srs/deck-tree";
import { useDebouncedValue } from "@mantine/hooks";
import type { Request as SrsRequest } from "@/srs/contracts";
import { notifications } from "@mantine/notifications";
import type { Request } from "@/vocabulary/contracts";
import { vocabularyClient } from "@/vocabulary/client";
import type { SentenceExample } from "@/examples/model";
import { type WordWithCards } from "@/vocabulary/model";
import { useCallback, useEffect, useRef, useState } from "react";

export function useWords({
  settings,
  language,
  deckId,
  selected,
  setSelected,
}: {
  settings: Settings;
  language: string;
  deckId?: string;
  selected: string;
  setSelected: (id: string) => void;
}) {
  const [contexts, setContexts] = useState<SentenceExample[]>([]);
  const [words, setWords] = useState<WordWithCards[]>([]);
  const [decks, setDecks] = useState<Deck[]>();
  const overview = settings.studyLanguages.map((language) => ({
    language,
    decks: deckTree(decks?.filter((deck) => deck.language === language) ?? []),
  }));
  const [loading, setLoading] = useState(true);
  const pending = useRef(0);
  const [query, updateQuery] = useState("");
  const [filter, updateFilter] =
    useState<Extract<Request, { action: "words" }>["filter"]>("all");
  const [total, setTotal] = useState(0);
  const [search] = useDebouncedValue(query, 150);
  const [error, setError] = useState("");
  const [page, setPage] = useState(1);
  function setQuery(value: string) {
    updateQuery(value);
    setPage(1);
  }
  function setFilter(value: string) {
    updateFilter(value as typeof filter);
    setPage(1);
  }
  const loadDecks = useCallback(() => {
    void db.decks
      .toArray()
      .then(setDecks)
      .catch((error) => setError(error.message));
  }, []);
  useEffect(loadDecks, [loadDecks]);
  useChanges(loadDecks, ["collection"]);
  const load = useCallback(() => {
    const request = ++pending.current;
    setLoading(true);
    void vocabularyClient({
      action: "words",
      language,
      deckId,
      query: search,
      filter,
      page,
    })
      .then((result) => {
        if (request !== pending.current) return;
        setWords(result.words);
        setTotal(result.total);
        setPage(result.page);
        setError("");
      })
      .catch((error) => {
        if (request === pending.current) setError(error.message);
      })
      .finally(() => {
        if (request === pending.current) setLoading(false);
      });
  }, [language, deckId, search, filter, page]);
  useEffect(() => {
    load();
    return () => {
      pending.current++;
    };
  }, [load]);
  useChanges(load, [
    "vocabulary",
    "srs",
    "settings",
    "dictionaries",
    "collection",
  ]);
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [managing, setManaging] = useState(false);
  // Words outside the current list must not be changed by accident.
  useEffect(() => setChecked(new Set()), [language, deckId, search, filter]);
  function toggleChecked(id: string) {
    setChecked((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }
  function toggleAllChecked() {
    if (checked.size) return setChecked(new Set());
    void action(async () =>
      setChecked(
        new Set(
          await vocabularyClient({
            action: "wordIds",
            language,
            deckId,
            query: search,
            filter,
          }),
        ),
      ),
    );
  }
  async function manageChecked(
    operation: Extract<SrsRequest, { action: "manageWords" }>["operation"],
    targetDeckId?: string,
  ) {
    const count = checked.size;
    if (
      operation === "delete" &&
      !confirm(
        t(deckId ? "words_delete_from_deck_confirm" : "words_delete_confirm", {
          count,
        }),
      )
    )
      return;
    setManaging(true);
    await action(async () => {
      await srsClient({
        action: "manageWords",
        language,
        deckId,
        ids: [...checked],
        operation,
        targetDeckId,
      });
      if (operation === "delete" && checked.has(selected)) setSelected("");
      setChecked(new Set());
      notifications.show({
        message: t("words_updated", { count }),
        role: "status",
      });
    });
    setManaging(false);
  }
  const pages = Math.max(1, Math.ceil(total / 50));
  const [savedWord, setWord] = useState<WordWithCards>();
  const word =
    (savedWord?.id === selected ? savedWord : undefined) ||
    words.find((entry) => entry.id === selected);
  useEffect(() => {
    let alive = true;
    if (!selected) {
      setWord(undefined);
      return;
    }
    void vocabularyClient({ action: "word", id: selected })
      .then((value) => {
        if (alive) setWord(value);
      })
      .catch((error) => {
        if (alive) setError(error.message);
      });
    return () => {
      alive = false;
    };
  }, [selected, words]);
  useEffect(() => {
    let alive = true;
    setContexts([]);
    if (word)
      void srsClient({ action: "sentenceExamples", id: word.id })
        .then((value) => {
          if (alive) setContexts(value);
        })
        .catch((error) => {
          if (alive) setError(error.message);
        });
    return () => {
      alive = false;
    };
  }, [word?.id, word?.version]);
  async function action(task: () => Promise<unknown>) {
    try {
      setError("");
      await task();
    } catch (error) {
      setError((error as Error).message);
    }
  }
  function changeRetention(value: string | number) {
    if (!word) return;
    if (value === "" || (Number(value) >= 70 && Number(value) <= 99))
      void action(() =>
        vocabularyClient({
          action: "retentionOverride",
          id: word.id,
          value: value === "" ? null : Number(value) / 100,
        }),
      );
  }
  function refreshWord() {
    if (!word) return;
    return void action(() =>
      vocabularyClient({ action: "refreshWord", id: word.id }),
    );
  }
  function toggleMastery() {
    if (!word) return;
    return void action(() =>
      vocabularyClient({
        action: "known",
        id: word.id,
        term: word.lemma,
        value: !word.known,
      }),
    );
  }
  function toggleSuspension() {
    const card = word?.linkedCards.find((card) => card.id === word.cardId);
    if (!card) return;
    return void action(() =>
      vocabularyClient({
        action: "suspend",
        cardId: card.id,
        value: !card.suspended,
      }),
    );
  }
  function deleteWord() {
    if (!word) return;
    if (
      confirm(
        t("delete_word_and_recording_confirm", {
          lemma: word.lemma,
        }),
      )
    )
      void action(async () => {
        await vocabularyClient({
          action: "deleteWord",
          id: word.id,
        });
        setSelected("");
      });
  }
  return {
    load,
    query,
    setQuery,
    filter,
    setFilter,
    selected,
    setSelected,
    error,
    setError,
    word,
    total,
    overview,
    decksReady: decks !== undefined,
    loading,
    pageWords: words,
    checked,
    managing,
    toggleChecked,
    toggleAllChecked,
    manageChecked,
    page,
    pages,
    setPage,
    action,
    contexts,
    changeRetention,
    refreshWord,
    toggleMastery,
    toggleSuspension,
    deleteWord,
  };
}
