"""python tatoeba.py deu_sentences_detailed.tsv.bz2 dicts/tatoeba/de-v1.zip

Use spaCy 3.8 with de_core_news_sm 3.8.0. Pin the printed count and digest
in examples/import.ts when publishing a new archive.
"""
import bz2
import hashlib
import json
import multiprocessing
import sys
import unicodedata
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

import spacy


def parse_batch(batch):
    results = []
    for doc in nlp.pipe(batch, batch_size=128):
        matches = {}
        for token in doc:
            if not token.is_alpha or token.tag_ == "PTKVZ":
                continue
            lemma = token.lemma_
            if token.pos_ == "VERB":
                for child in token.children:
                    if child.dep_ == "svp" and not lemma.startswith(child.lower_):
                        lemma = child.lower_ + lemma
            # Offsets consumed by String.slice are UTF-16 code units.
            start = len(doc.text[:token.idx].encode("utf-16-le")) // 2
            end = start + len(token.text.encode("utf-16-le")) // 2
            matches.setdefault((lemma, token.pos_), (start, end))
        results.append(matches)
    return results


if __name__ == "__main__":
    nlp = spacy.load("de_core_news_sm", exclude=["ner"])
    sentences = {}
    with bz2.open(sys.argv[1], "rt", encoding="utf8") as source:
        for line in source:
            number, code, text, author = line.split("\t")[:4]
            if code == "deu" and author != r"\N" and 4 <= len(text) <= 220:
                sentences.setdefault(unicodedata.normalize("NFC", text), (int(number), author))

    texts = sorted(sentences, key=lambda s: (abs(len(s) - 55), sentences[s][0]))
    shards = [{} for _ in range(128)]
    used = set()
    batches = [texts[i:i + 512] for i in range(0, len(texts), 512)]
    with multiprocessing.get_context("fork").Pool(5) as pool:
        for i, batch in enumerate(pool.imap(parse_batch, batches)):
            for text, matches in zip(batches[i], batch, strict=True):
                number, author = sentences[text]
                for (lemma, pos), (start, end) in matches.items():
                    shard = shards[sum(lemma.encode()) % len(shards)]
                    rows = shard.setdefault(lemma, {}).setdefault(pos, [])
                    if len(rows) < 8:
                        rows.append([number, text, author, start, end])
                        used.add(number)
            if i % 100 == 0:
                print(i * 512, len(texts), flush=True)

    path = Path(sys.argv[2])
    path.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(path, "w", compression=ZIP_DEFLATED) as archive:
        archive.writestr("LICENSE.txt", "Sentences by the named Tatoeba contributors, CC BY 2.0 FR\n"
                         "https://creativecommons.org/licenses/by/2.0/fr/\n"
                         "Source: https://tatoeba.org/en/sentences/show/{id}\n"
                         "Each row contains id, sentence, author, start and end.\n"
                         "Indexed with spaCy de_core_news_sm 3.8.0.\n")
        for i, shard in enumerate(shards):
            archive.writestr(f"{i}.json", json.dumps(shard, ensure_ascii=False, separators=(",", ":")))
    print(len(used), hashlib.sha256(path.read_bytes()).hexdigest())
