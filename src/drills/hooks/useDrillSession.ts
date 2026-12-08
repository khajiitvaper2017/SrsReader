import { useState } from "react";
import { drillsClient } from "@/drills/client";
import {
  drillKinds,
  matchesDrillAnswer,
  type DrillItem,
  type DrillKind,
  type DrillPool,
} from "@/drills/model";

const sessionSize = 20;

export type DrillResult = { item: DrillItem; answer: string; correct: boolean };

/** One free-practice drill: setup, questions, and a summary. */
export function useDrillSession(language: string, deckId?: string) {
  const [kinds, setKinds] = useState<DrillKind[]>([...drillKinds]);
  const [pool, setPool] = useState<DrillPool>("mature");
  const [items, setItems] = useState<DrillItem[] | null>(null);
  const [results, setResults] = useState<DrillResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const index = results.length;
  const current = items?.[index];
  const [answered, setAnswered] = useState<DrillResult | null>(null);

  async function start() {
    setLoading(true);
    setError("");
    setResults([]);
    setAnswered(null);
    try {
      setItems(
        await drillsClient({
          action: "drillItems",
          language,
          deckId,
          pool,
          kinds,
          limit: sessionSize,
        }),
      );
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setLoading(false);
    }
  }

  function answer(text: string) {
    if (!current || answered || !text.trim()) return;
    const correct = current.answers.some((expected) =>
      matchesDrillAnswer(text, expected),
    );
    setAnswered({ item: current, answer: text.trim(), correct });
    void drillsClient({
      action: "drillAnswer",
      language,
      id: current.id,
      cardId: current.cardId,
      correct,
    }).catch((failure: Error) => setError(failure.message));
  }

  function next() {
    if (!answered) return;
    setResults((previous) => [...previous, answered]);
    setAnswered(null);
  }

  function reset() {
    setItems(null);
    setResults([]);
    setAnswered(null);
  }

  return {
    kinds,
    setKinds,
    pool,
    setPool,
    items,
    current,
    index,
    answered,
    results,
    done: !!items?.length && index >= items.length,
    loading,
    error,
    start,
    answer,
    next,
    reset,
  };
}
