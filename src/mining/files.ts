import { BlobReader, TextWriter, ZipReader } from "@zip.js/zip.js";
import { DOMParser as HTMLParser } from "linkedom";
import { miningTextLimit, type MiningSource } from "@/mining/source";
import { t } from "@/shared/i18n/i18n";

const fileLimit = 32 * 1024 * 1024;
export const miningFileTypes = ".txt,.epub,.html,.htm,.xhtml";
const ignored =
  "head,script,style,noscript,template,svg,[hidden],[aria-hidden='true']";
const paragraphs = new Set(
  "address article aside blockquote dd div dl dt figcaption figure footer h1 h2 h3 h4 h5 h6 header hr li main nav ol p pre section table td th tr ul".split(
    " ",
  ),
);

function documentText(root: Node) {
  const parts: string[] = [];
  function visit(node: Node) {
    if (node.nodeType === Node.TEXT_NODE) {
      parts.push(node.nodeValue!.replace(/\s+/gu, " "));
      return;
    }
    const element =
      node.nodeType === Node.ELEMENT_NODE ? (node as Element) : null;
    if (element?.matches(ignored)) return;
    const tag = element?.localName?.toLowerCase() ?? "";
    if (tag === "br") parts.push("\n");
    const paragraph = paragraphs.has(tag);
    if (paragraph) parts.push("\n\n");
    for (const child of node.childNodes) visit(child);
    if (paragraph) parts.push("\n\n");
  }
  visit(root);
  return parts
    .join("")
    .replace(/[^\S\n]*\n[\s\n]*\n[^\S\n]*/gu, "\n\n")
    .trim();
}

function htmlText(text: string) {
  const document = new HTMLParser().parseFromString(text, "text/html");
  return documentText(document.querySelector("body") ?? document);
}

function xmlDocument(text: string) {
  const document = new DOMParser().parseFromString(text, "application/xml");
  if (document.querySelector("parsererror"))
    throw new Error(t("mining_invalid_epub"));
  return document;
}

async function epubSource(
  file: File,
  fallbackTitle: string,
): Promise<MiningSource> {
  const zip = new ZipReader(new BlobReader(file), {
    useWebWorkers: false,
    checkSignature: true,
  });
  try {
    const entries = new Map(
      (await zip.getEntries()).map((entry) => [entry.filename, entry]),
    );
    let total = 0;
    async function read(path: string) {
      const entry = entries.get(path);
      if (!entry || entry.directory) throw new Error(t("mining_invalid_epub"));
      total += entry.uncompressedSize;
      if (total > fileLimit) throw new Error(t("mining_file_too_large"));
      return entry.getData(new TextWriter());
    }
    const container = xmlDocument(await read("META-INF/container.xml"));
    const packagePath = container
      .getElementsByTagNameNS("*", "rootfile")[0]
      ?.getAttribute("full-path");
    if (!packagePath) throw new Error(t("mining_invalid_epub"));
    const book = xmlDocument(await read(packagePath));
    const title =
      book.getElementsByTagNameNS("*", "title")[0]?.textContent?.trim() ||
      fallbackTitle;
    const manifest = new Map(
      [...book.getElementsByTagNameNS("*", "item")].map((item) => [
        item.getAttribute("id"),
        item,
      ]),
    );
    const base = new URL(encodeURI(packagePath), "https://epub.invalid/");
    const chapters: string[] = [];
    let length = 0;
    for (const itemRef of book.getElementsByTagNameNS("*", "itemref")) {
      if (itemRef.getAttribute("linear") === "no") continue;
      const item = manifest.get(itemRef.getAttribute("idref"));
      const href = item?.getAttribute("href");
      if (!item || !href) throw new Error(t("mining_invalid_epub"));
      const mediaType = item.getAttribute("media-type");
      if (mediaType !== "application/xhtml+xml" && mediaType !== "text/html")
        continue;
      const chapter = new URL(href, base);
      if (chapter.origin !== base.origin)
        throw new Error(t("mining_invalid_epub"));
      const text = htmlText(
        await read(decodeURIComponent(chapter.pathname.slice(1))),
      );
      length += text.length + (chapters.length ? 2 : 0);
      if (length > miningTextLimit) throw new Error(t("mining_text_too_large"));
      if (text) chapters.push(text);
    }
    return { text: chapters.join("\n\n"), title, url: "" };
  } finally {
    await zip.close();
  }
}

export async function readMiningFile(file: File): Promise<MiningSource> {
  if (file.size > fileLimit) throw new Error(t("mining_file_too_large"));
  const extension = /\.[^.]+$/u.exec(file.name)?.[0].toLowerCase() ?? "";
  if (!miningFileTypes.split(",").includes(extension))
    throw new Error(t("mining_unsupported_file"));
  const title = file.name.slice(0, -extension.length) || file.name;
  if (extension === ".epub") return epubSource(file, title);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const encoding =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? "utf-16le"
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? "utf-16be"
        : "utf-8";
  const text = new TextDecoder(encoding).decode(bytes);
  return { text: extension === ".txt" ? text : htmlText(text), title, url: "" };
}
