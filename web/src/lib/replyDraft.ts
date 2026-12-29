import { nanoid } from "nanoid";

export interface ReplyQuote {
  id: string;
  before: string;
  text: string;
}

export interface ReplyDraft {
  quotes: ReplyQuote[];
  text: string;
}

export interface StoredReplyDraft {
  version: 1;
  quotes: Omit<ReplyQuote, "id">[];
  text: string;
}

export interface ComposerDraft {
  text: string;
  replyDraft?: StoredReplyDraft;
}

function joinParagraphs(parts: string[]): string {
  return parts.reduce((joined, part) => {
    if (!joined || !part) return joined + part;
    const trailing = joined.match(/(?:\r?\n){1,2}$/)?.[0].match(/\n/g)?.length ?? 0;
    const leading = part.match(/^(?:\r?\n){1,2}/)?.[0].match(/\n/g)?.length ?? 0;
    return joined + "\n".repeat(Math.max(0, 2 - trailing - leading)) + part;
  }, "");
}

export function serializeReplyDraft(draft: Omit<StoredReplyDraft, "version">): string {
  if (draft.quotes.length === 0) return draft.text;
  return joinParagraphs([
    ...draft.quotes.flatMap((quote) => [
      quote.before,
      quote.text
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n"),
    ]),
    draft.text,
  ]);
}

export function snapshotReplyDraft(draft: ReplyDraft): StoredReplyDraft | undefined {
  if (draft.quotes.length === 0) return undefined;
  return {
    version: 1,
    quotes: draft.quotes.map(({ before, text }) => ({ before, text })),
    text: draft.text,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Unannotated or unsupported drafts remain plain text, never inferred cards. */
export function readComposerDraft(value: unknown): ComposerDraft | undefined {
  if (typeof value === "string") return { text: value };
  if (!isRecord(value) || typeof value.text !== "string") return undefined;
  const plain = { text: value.text };
  const saved = value.replyDraft;
  if (
    !isRecord(saved) ||
    saved.version !== 1 ||
    typeof saved.text !== "string" ||
    !Array.isArray(saved.quotes) ||
    saved.quotes.length === 0
  )
    return plain;
  const quotes: StoredReplyDraft["quotes"] = [];
  for (const quote of saved.quotes) {
    if (!isRecord(quote) || typeof quote.before !== "string" || typeof quote.text !== "string")
      return plain;
    quotes.push({ before: quote.before, text: quote.text });
  }
  const replyDraft: StoredReplyDraft = { version: 1, quotes, text: saved.text };
  return serializeReplyDraft(replyDraft) === value.text ? { ...plain, replyDraft } : plain;
}

export function restoreReplyDraft(text: string, replyDraft?: StoredReplyDraft): ReplyDraft {
  const saved = readComposerDraft({ text, replyDraft })?.replyDraft;
  return saved
    ? { quotes: saved.quotes.map((quote) => ({ ...quote, id: nanoid() })), text: saved.text }
    : { quotes: [], text };
}

export interface ReplyQuoteTarget {
  /** Quote id whose `before` text holds the caret, or `null` for the tail text. */
  textId: string | null;
  start: number;
  end: number;
}

function splitAtQuoteCaret(source: string, start: number, end: number): [string, string] {
  const from = Math.max(0, Math.min(start, source.length));
  const to = Math.max(from, Math.min(end, source.length));
  let before = source.slice(0, from);
  let after = source.slice(to);
  // Drop a single line break right at the split boundary so inserting a quote card
  // between two lines does not leave an empty line above or below the card.
  if (before.endsWith("\n")) before = before.slice(0, -1);
  if (after.startsWith("\n")) after = after.slice(1);
  return [before, after];
}

export function appendReplyQuote(
  draft: { quotes?: ReplyQuote[]; text: string },
  text: string,
): ReplyDraft {
  return {
    quotes: [
      ...(draft.quotes ?? []),
      { id: nanoid(), before: draft.text, text: text.replace(/\r\n?/g, "\n") },
    ],
    text: "",
  };
}

/**
 * Insert a quote at `target` (splitting the focused text block at its caret/selection),
 * or append at the end of the draft when no target is supplied.
 */
export function insertReplyQuote(
  draft: { quotes?: ReplyQuote[]; text: string },
  text: string,
  target?: ReplyQuoteTarget,
): { draft: ReplyDraft; nextTextId: string | null; caret: number } {
  if (!target) {
    return { draft: appendReplyQuote(draft, text), nextTextId: null, caret: 0 };
  }
  const quotes = draft.quotes ?? [];
  const normalized = text.replace(/\r\n?/g, "\n");
  if (target.textId === null) {
    const [before, after] = splitAtQuoteCaret(draft.text, target.start, target.end);
    return {
      draft: {
        quotes: [...quotes, { id: nanoid(), before, text: normalized }],
        text: after,
      },
      nextTextId: null,
      caret: 0,
    };
  }
  const index = quotes.findIndex((quote) => quote.id === target.textId);
  if (index < 0) {
    return { draft: appendReplyQuote(draft, text), nextTextId: null, caret: 0 };
  }
  const existing = quotes[index]!;
  const [before, after] = splitAtQuoteCaret(existing.before, target.start, target.end);
  return {
    draft: {
      quotes: [
        ...quotes.slice(0, index),
        { id: nanoid(), before, text: normalized },
        { ...existing, before: after },
        ...quotes.slice(index + 1),
      ],
      text: draft.text,
    },
    nextTextId: existing.id,
    caret: 0,
  };
}

/** `first` followed by `second` as a new paragraph, keeping both drafts' cards. */
export function appendReplyDraft(first: ReplyDraft, second: ReplyDraft): ReplyDraft {
  const [head, ...rest] = second.quotes;
  if (!head) return { quotes: first.quotes, text: joinParagraphs([first.text, second.text]) };
  return {
    quotes: [
      ...first.quotes,
      { ...head, before: joinParagraphs([first.text, head.before]) },
      ...rest,
    ],
    text: second.text,
  };
}

export function removeReplyQuote(draft: ReplyDraft, id: string): ReplyDraft {
  const index = draft.quotes.findIndex((quote) => quote.id === id);
  if (index < 0) return draft;
  const quotes = [...draft.quotes];
  const [removed] = quotes.splice(index, 1);
  const next = quotes[index];
  if (next) {
    quotes[index] = { ...next, before: joinParagraphs([removed!.before, next.before]) };
    return { ...draft, quotes };
  }
  return { quotes, text: joinParagraphs([removed!.before, draft.text]) };
}

/** `draft` with the text before quote `id`, or after every quote when `id` is null, set to `text`. */
export function withReplyText(draft: ReplyDraft, id: string | null, text: string): ReplyDraft {
  if (id === null) return { ...draft, text };
  return {
    ...draft,
    quotes: draft.quotes.map((quote) => (quote.id === id ? { ...quote, before: text } : quote)),
  };
}

/** The text the user wrote in `draft`, without its quotes. */
export function authoredReplyText(draft: ReplyDraft): string {
  return [...draft.quotes.map((quote) => quote.before), draft.text].join("\n");
}
