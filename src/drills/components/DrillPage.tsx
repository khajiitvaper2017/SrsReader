import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Group,
  Loader,
  Paper,
  Progress,
  SegmentedControl,
  Stack,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useDrillSession } from "@/drills/hooks/useDrillSession";
import {
  drillKinds,
  type DrillItem,
  type DrillKind,
  type DrillPool,
} from "@/drills/model";
import { languageLabel } from "@/languages/codes";
import { number, t } from "@/shared/i18n/i18n";
import { Empty } from "@/shared/ui/Empty";
import { ErrorBox } from "@/shared/ui/ErrorBox";
import { PageHeader } from "@/shared/ui/PageHeader";

const featureOrder = ["Case", "Person", "Number", "Tense", "Mood"];

/** What the item asks for, such as "Genitive · Singular" or "Article". */
function drillPrompt(item: DrillItem) {
  if (item.kind === "article") return t("drill_prompt_article");
  if (item.kind === "plural") return t("study_form_plural");
  const cell = item.cell ?? {};
  if (cell.VerbForm === "Part") return t("study_form_participle");
  return featureOrder
    .filter((feature) => cell[feature])
    .map((feature) =>
      t(`sentence_grammar.values.${feature}.${cell[feature]}`, {
        defaultValue: cell[feature],
        nsSeparator: false,
      }),
    )
    .join(" · ");
}

function Question({
  item,
  answered,
  onAnswer,
  onNext,
}: {
  item: DrillItem;
  answered: { answer: string; correct: boolean } | null;
  onAnswer: (answer: string) => void;
  onNext: () => void;
}) {
  const [text, setText] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (answered) next.current?.focus();
    else input.current?.focus();
  }, [answered]);
  function submit(event: FormEvent) {
    event.preventDefault();
    if (answered) onNext();
    else onAnswer(text);
  }
  return (
    <Paper component="form" onSubmit={submit}>
      <Stack>
        <Stack gap={4}>
          <Group gap="xs">
            <Title order={2} lang="de">
              {item.lemma}
            </Title>
            {item.missed && (
              <Badge variant="light" color="orange">
                {t("drill_missed_before")}
              </Badge>
            )}
          </Group>
          <Text>{drillPrompt(item)}</Text>
        </Stack>
        {item.choices ? (
          <Group grow>
            {item.choices.map((choice, index) => (
              <Button
                key={choice}
                lang="de"
                variant={
                  answered && item.answers.includes(choice)
                    ? "filled"
                    : "default"
                }
                color={
                  answered?.answer === choice && !answered.correct
                    ? "red"
                    : undefined
                }
                disabled={!!answered}
                aria-keyshortcuts={String(index + 1)}
                onClick={() => onAnswer(choice)}
              >
                {choice}
              </Button>
            ))}
          </Group>
        ) : (
          <TextInput
            ref={input}
            lang="de"
            label={t("drill_answer")}
            value={text}
            readOnly={!!answered}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            onChange={(event) => setText(event.currentTarget.value)}
          />
        )}
        {answered && (
          <Alert
            color={answered.correct ? "green" : "red"}
            title={t(answered.correct ? "drill_correct" : "drill_incorrect")}
          >
            <Text lang="de">
              {t("drill_expected", { answer: item.answers.join(" / ") })}
            </Text>
          </Alert>
        )}
        <Group justify="flex-end">
          {answered ? (
            <Button ref={next} type="submit">
              {t("drill_next")}
            </Button>
          ) : (
            !item.choices && (
              <Button type="submit" disabled={!text.trim()}>
                {t("drill_check")}
              </Button>
            )
          )}
        </Group>
      </Stack>
    </Paper>
  );
}

/** Free grammar practice over the learned words of a language or deck. */
export function DrillPage({
  language,
  deckId,
}: {
  language: string;
  deckId?: string;
}) {
  const session = useDrillSession(language, deckId);
  const { current, answered, items, results } = session;
  useEffect(() => {
    if (!current?.choices || answered) return;
    const choices = current.choices;
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.altKey || event.metaKey) return;
      const choice = choices[Number(event.key) - 1];
      if (choice) session.answer(choice);
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  });
  const correct = results.filter((result) => result.correct).length;
  const missed = results.filter((result) => !result.correct);
  return (
    <Stack maw="36rem" mx="auto">
      <PageHeader
        title={t("drill_title", { language: languageLabel(language) })}
        back={{
          label: t("drill_back"),
          onClick: () => {
            location.hash = "review";
          },
        }}
      />
      <ErrorBox error={session.error} />
      {session.loading ? (
        <Group justify="center" py="xl" role="status" aria-label={t("loading")}>
          <Loader size="sm" />
        </Group>
      ) : !items ? (
        <Paper>
          <Stack>
            <Checkbox.Group
              label={t("drill_kinds")}
              value={session.kinds}
              onChange={(value) => session.setKinds(value as DrillKind[])}
            >
              <Stack gap="xs" mt="xs">
                {drillKinds.map((kind) => (
                  <Checkbox
                    key={kind}
                    value={kind}
                    label={t(`drill_kind_${kind}`)}
                    description={t(`drill_kind_${kind}_description`)}
                  />
                ))}
              </Stack>
            </Checkbox.Group>
            <Stack gap={4}>
              <Text fw={500} id="drill-pool">
                {t("drill_pool")}
              </Text>
              <SegmentedControl
                aria-labelledby="drill-pool"
                value={session.pool}
                onChange={(value) => session.setPool(value as DrillPool)}
                data={[
                  { value: "mature", label: t("drill_pool_mature") },
                  { value: "reviewed", label: t("drill_pool_reviewed") },
                ]}
              />
              <Text variant="supporting">
                {t(`drill_pool_${session.pool}_description`)}
              </Text>
            </Stack>
            <Group justify="flex-end">
              <Button
                disabled={!session.kinds.length}
                onClick={() => void session.start()}
              >
                {t("drill_start")}
              </Button>
            </Group>
          </Stack>
        </Paper>
      ) : !items.length ? (
        <Empty title={t("drill_empty_title")}>
          <Stack align="center">
            {t("drill_empty")}
            <Button variant="default" onClick={session.reset}>
              {t("drill_change_settings")}
            </Button>
          </Stack>
        </Empty>
      ) : current ? (
        <>
          <Stack gap={4}>
            <Progress
              value={(session.index / items.length) * 100}
              aria-label={t("drill_progress", {
                current: number(session.index + 1),
                total: number(items.length),
              })}
            />
            <Text variant="supporting" ta="right">
              {t("drill_progress", {
                current: number(session.index + 1),
                total: number(items.length),
              })}
            </Text>
          </Stack>
          <Question
            key={current.id}
            item={current}
            answered={answered}
            onAnswer={session.answer}
            onNext={session.next}
          />
        </>
      ) : (
        <Paper>
          <Stack>
            <Title order={2}>
              {t("drill_result", {
                correct: number(correct),
                total: number(results.length),
              })}
            </Title>
            {missed.length > 0 && (
              <Stack gap="xs">
                <Title order={3}>{t("drill_missed")}</Title>
                {missed.map(({ item, answer }) => (
                  <Stack key={item.id} gap={0}>
                    <Text>
                      <Text span fw={600} lang="de">
                        {item.lemma}
                      </Text>
                      {` · ${drillPrompt(item)}`}
                    </Text>
                    <Text lang="de">
                      {t("drill_expected", {
                        answer: item.answers.join(" / "),
                      })}
                    </Text>
                    <Text variant="supporting" lang="de">
                      {t("drill_your_answer", { answer })}
                    </Text>
                  </Stack>
                ))}
              </Stack>
            )}
            <Group justify="flex-end">
              <Button variant="default" onClick={session.reset}>
                {t("drill_change_settings")}
              </Button>
              <Button onClick={() => void session.start()}>
                {t("drill_again")}
              </Button>
            </Group>
          </Stack>
        </Paper>
      )}
    </Stack>
  );
}
