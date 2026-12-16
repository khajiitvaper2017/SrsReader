import {
  Button,
  Checkbox,
  Group,
  Menu,
  Modal,
  Select,
  Stack,
} from "@mantine/core";
import {
  Check,
  ChevronDown,
  FolderInput,
  Moon,
  Pause,
  Play,
  Trash2,
  X,
} from "lucide-react";
import { useState } from "react";
import { t } from "@/shared/i18n/i18n";
import { deckPathLabel, type DeckNode } from "@/srs/deck-tree";
import type { useWords } from "@/vocabulary/hooks/useWords";

/** Selects all listed words and changes the selected ones together. */
export function WordSelection({
  controller,
  decks,
  deckId,
}: {
  controller: ReturnType<typeof useWords>;
  decks: DeckNode[];
  deckId?: string;
}) {
  const { checked, total, managing, toggleAllChecked, manageChecked } =
    controller;
  const [moving, setMoving] = useState(false);
  const [target, setTarget] = useState<string | null>(null);
  const targets = [
    { value: "mined", label: t("study_mined_words") },
    // Frequency decks keep only the words in their list.
    ...decks
      .filter((deck) => !deck.dictionaryId)
      .map((deck) => ({ value: deck.id, label: deckPathLabel(deck.name) })),
  ].filter((deck) => deck.value !== deckId);
  return (
    <Group justify="space-between" px="sm" mih={36}>
      <Checkbox
        label={
          checked.size
            ? t("words_selected", { count: checked.size })
            : t("words_select_all")
        }
        checked={checked.size > 0 && checked.size >= total}
        indeterminate={checked.size > 0 && checked.size < total}
        disabled={managing}
        onChange={toggleAllChecked}
      />
      {checked.size > 0 && (
        <Menu position="bottom-end">
          <Menu.Target>
            <Button
              variant="light"
              loading={managing}
              rightSection={<ChevronDown aria-hidden size={16} />}
            >
              {t("actions")}
            </Button>
          </Menu.Target>
          <Menu.Dropdown>
            <Menu.Item
              leftSection={<FolderInput size={16} />}
              onClick={() => {
                setTarget(null);
                setMoving(true);
              }}
            >
              {t("words_move")}
            </Menu.Item>
            <Menu.Item
              leftSection={<Moon size={16} />}
              onClick={() => void manageChecked("bury")}
            >
              {t("words_bury")}
            </Menu.Item>
            <Menu.Item
              leftSection={<Pause size={16} />}
              onClick={() => void manageChecked("suspend")}
            >
              {t("suspend")}
            </Menu.Item>
            <Menu.Item
              leftSection={<Play size={16} />}
              onClick={() => void manageChecked("resume")}
            >
              {t("resume")}
            </Menu.Item>
            <Menu.Divider />
            <Menu.Item
              leftSection={<Check size={16} />}
              onClick={() => void manageChecked("master")}
            >
              {t("master")}
            </Menu.Item>
            <Menu.Item
              leftSection={<X size={16} />}
              onClick={() => void manageChecked("unmaster")}
            >
              {t("unmaster")}
            </Menu.Item>
            <Menu.Divider />
            <Menu.Item
              color="red"
              leftSection={<Trash2 size={16} />}
              onClick={() => void manageChecked("delete")}
            >
              {t("words_delete")}
            </Menu.Item>
          </Menu.Dropdown>
        </Menu>
      )}
      <Modal
        opened={moving}
        onClose={() => setMoving(false)}
        title={t("words_move")}
      >
        <Stack>
          <Select
            label={t("words_deck")}
            searchable
            data={targets}
            value={target}
            onChange={setTarget}
          />
          <Button
            disabled={!target}
            onClick={() => {
              setMoving(false);
              void manageChecked("move", target!);
            }}
          >
            {t("words_move_action")}
          </Button>
        </Stack>
      </Modal>
    </Group>
  );
}
