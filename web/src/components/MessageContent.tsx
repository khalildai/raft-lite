import { useMemo, useState, type ReactNode } from "react";
import type { ChannelRecord } from "../../../src/shared/types.ts";

export interface MessageContentProps {
  content: string;
  channels?: ChannelRecord[];
  onJumpChannel?: (channelId: string) => void;
}

interface InlineRenderContext {
  channelByName: ReadonlyMap<string, ChannelRecord>;
  onJumpChannel?: (channelId: string) => void;
}

interface BlockSegment {
  kind: "text" | "codeblock";
  content: string;
  lang?: string;
}

function splitCodeBlocks(raw: string): BlockSegment[] {
  const segments: BlockSegment[] = [];
  const fenceRegex = /```([a-zA-Z0-9_+-]*)\n?([\s\S]*?)```/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = fenceRegex.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      segments.push({
        kind: "text",
        content: raw.slice(lastIndex, match.index),
      });
    }
    segments.push({
      kind: "codeblock",
      lang: match[1] || undefined,
      content: match[2].replace(/\n$/, ""),
    });
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < raw.length) {
    segments.push({
      kind: "text",
      content: raw.slice(lastIndex),
    });
  }

  return segments.length > 0 ? segments : [{ kind: "text", content: raw }];
}

function renderChannelJumpButton(
  key: string,
  channelToken: string,
  matchedChannel: ChannelRecord,
  onJumpChannel: (channelId: string) => void,
): ReactNode {
  return (
    <button
      key={key}
      type="button"
      onClick={() => onJumpChannel(matchedChannel.id)}
      title={`前往 #${matchedChannel.name}`}
      className="font-mono text-[13.4px] text-[#18181A] underline decoration-[#D4D4DC] hover:decoration-[#18181A] underline-offset-[3px] transition cursor-pointer"
    >
      {channelToken}
    </button>
  );
}

function resolveChannelMatch(
  afterHash: string,
  channelByName: ReadonlyMap<string, ChannelRecord>,
): { slug: string; channel: ChannelRecord } | null {
  if (channelByName.size === 0) return null;

  const fullMatch = /^([a-z0-9_\u4e00-\u9fa5][a-z0-9_\u4e00-\u9fa5-]*)/i.exec(afterHash);
  if (fullMatch) {
    const fullSlug = fullMatch[1]!;
    if (!/^\d+$/.test(fullSlug)) {
      const found = channelByName.get(fullSlug.toLowerCase());
      if (found) {
        return { slug: fullSlug, channel: found };
      }
    }
  }

  const asciiMatch = /^([a-z0-9][a-z0-9_-]*)/i.exec(afterHash);
  if (asciiMatch) {
    const asciiSlug = asciiMatch[1]!;
    if (!/^\d+$/.test(asciiSlug)) {
      const found = channelByName.get(asciiSlug.toLowerCase());
      if (found) {
        return { slug: asciiSlug, channel: found };
      }
    }
  }

  return null;
}

function renderInlineMentions(
  text: string,
  keyPrefix: string,
  ctx: InlineRenderContext,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  const tokenRegex = /@[\p{L}\p{N}_-]+|#[a-z0-9_\u4e00-\u9fa5][a-z0-9_\u4e00-\u9fa5-]*/giu;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    const tokenStart = match.index;
    const prevChar = tokenStart > 0 ? text[tokenStart - 1]! : "";
    const rawToken = match[0];

    if (rawToken.startsWith("@")) {
      if (prevChar && /[A-Za-z0-9_@]/.test(prevChar)) {
        continue;
      }

      if (tokenStart > lastIndex) {
        nodes.push(text.slice(lastIndex, tokenStart));
      }

      nodes.push(
        <span key={`${keyPrefix}-m-${idx++}`} className="font-medium text-[#18181A]">
          {rawToken}
        </span>,
      );

      lastIndex = tokenStart + rawToken.length;
      continue;
    }

    if (!ctx.onJumpChannel || (prevChar && /[A-Za-z0-9_#/]/.test(prevChar))) {
      continue;
    }

    const resolved = resolveChannelMatch(text.slice(tokenStart + 1), ctx.channelByName);
    if (!resolved) {
      continue;
    }

    const channelToken = text.slice(tokenStart, tokenStart + 1 + resolved.slug.length);
    if (tokenStart > lastIndex) {
      nodes.push(text.slice(lastIndex, tokenStart));
    }

    nodes.push(
      renderChannelJumpButton(
        `${keyPrefix}-ch-${idx++}`,
        channelToken,
        resolved.channel,
        ctx.onJumpChannel,
      ),
    );

    lastIndex = tokenStart + channelToken.length;
    tokenRegex.lastIndex = lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

function renderBoldAndMentions(
  text: string,
  keyPrefix: string,
  ctx: InlineRenderContext,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  const boldRegex = /\*\*([^*]+)\*\*/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = boldRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(
        ...renderInlineMentions(text.slice(lastIndex, match.index), `${keyPrefix}-bm-${idx}`, ctx),
      );
    }
    nodes.push(
      <strong key={`${keyPrefix}-b-${idx++}`} className="font-medium text-[#18181A]">
        {renderInlineMentions(match[1] ?? "", `${keyPrefix}-bi-${idx}`, ctx)}
      </strong>,
    );
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    nodes.push(...renderInlineMentions(text.slice(lastIndex), `${keyPrefix}-btail`, ctx));
  }

  return nodes;
}

function renderInlineRich(
  text: string,
  keyPrefix: string,
  ctx: InlineRenderContext,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  const inlineCodeRegex = /`([^`\n]+)`/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = inlineCodeRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(
        ...renderBoldAndMentions(text.slice(lastIndex, match.index), `${keyPrefix}-t-${idx}`, ctx),
      );
    }
    const codeText = match[1]!;
    const codeChannelMatch = /^#([a-z0-9_\u4e00-\u9fa5][a-z0-9_\u4e00-\u9fa5-]*)$/i.exec(codeText);
    const codeSlug = codeChannelMatch?.[1];
    const matchedChannel =
      codeSlug && !/^\d+$/.test(codeSlug) && ctx.onJumpChannel
        ? ctx.channelByName.get(codeSlug.toLowerCase())
        : undefined;

    if (matchedChannel && ctx.onJumpChannel) {
      nodes.push(
        renderChannelJumpButton(
          `${keyPrefix}-chc-${idx++}`,
          codeText,
          matchedChannel,
          ctx.onJumpChannel,
        ),
      );
    } else {
      nodes.push(
        <code key={`${keyPrefix}-c-${idx++}`} className="font-mono text-[13.4px] text-[#18181A]">
          {codeText}
        </code>,
      );
    }
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    nodes.push(...renderBoldAndMentions(text.slice(lastIndex), `${keyPrefix}-tail`, ctx));
  }

  return nodes;
}

function isTableRow(line: string): boolean {
  const t = line.trim();
  return t.startsWith("|") && t.endsWith("|") && t.length > 2;
}

function isTableSeparator(line: string): boolean {
  const t = line.trim();
  return /^\|[\s:|-]+\|$/.test(t) && t.includes("-");
}

function parseTableCells(line: string): string[] {
  return line
    .trim()
    .slice(1, -1)
    .split("|")
    .map((c) => c.trim());
}

function renderStructuredTextBlocks(
  raw: string,
  segIdx: number,
  ctx: InlineRenderContext,
): ReactNode[] {
  const lines = raw.split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let keySeq = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    if (/^(-{3,}|\*{3,})$/.test(trimmed)) {
      blocks.push(<hr key={`hr-${segIdx}-${keySeq++}`} className="border-t border-[#EAEAEF] my-2" />);
      i++;
      continue;
    }

    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1]!.length;
      const sizeCls =
        level === 1
          ? "text-[15.5px] font-medium"
          : level === 2
            ? "text-[14.8px] font-medium"
            : "text-[14px] font-medium";
      blocks.push(
        <div key={`h-${segIdx}-${keySeq++}`} className={`${sizeCls} text-[#18181A] pt-1`}>
          {renderInlineRich(headingMatch[2]!, `h-${segIdx}-${keySeq}`, ctx)}
        </div>,
      );
      i++;
      continue;
    }

    if (isTableRow(line) && i + 1 < lines.length && isTableSeparator(lines[i + 1]!)) {
      const headers = parseTableCells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && isTableRow(lines[i]!)) {
        rows.push(parseTableCells(lines[i]!));
        i++;
      }
      const tableKey = `tbl-${segIdx}-${keySeq++}`;
      blocks.push(
        <div key={tableKey} className="overflow-x-auto my-2">
          <table className="w-full border-collapse text-left text-[13.5px] leading-[1.55] tabular-nums">
            <thead>
              <tr>
                {headers.map((h, hIdx) => (
                  <th
                    key={hIdx}
                    className="py-[5px] pr-3 last:pr-0 font-normal text-[12.5px] text-[#8E8E96] border-b border-[#D4D4DC]"
                  >
                    {renderInlineRich(h, `${tableKey}-th-${hIdx}`, ctx)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rIdx) => (
                <tr key={rIdx}>
                  {headers.map((_, cIdx) => (
                    <td
                      key={cIdx}
                      className="py-[5px] pr-3 last:pr-0 text-[#18181A] border-b border-[#EAEAEF] align-top"
                    >
                      {renderInlineRich(row[cIdx] ?? "", `${tableKey}-td-${rIdx}-${cIdx}`, ctx)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i]!.trim().startsWith(">")) {
        quoteLines.push(lines[i]!.trim().replace(/^>\s?/, ""));
        i++;
      }
      const qKey = `q-${segIdx}-${keySeq++}`;
      blocks.push(
        <blockquote
          key={qKey}
          className="pl-3 border-l border-[#D4D4DC] text-[#52525B] space-y-1 my-1.5"
        >
          {quoteLines.map((ql, qIdx) => (
            <div key={qIdx}>{renderInlineRich(ql, `${qKey}-${qIdx}`, ctx)}</div>
          ))}
        </blockquote>,
      );
      continue;
    }

    if (/^[-*•]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i]!.trim())) {
        items.push(lines[i]!.trim().replace(/^[-*•]\s+/, ""));
        i++;
      }
      const ulKey = `ul-${segIdx}-${keySeq++}`;
      blocks.push(
        <ul key={ulKey} className="list-none space-y-1 my-1.5">
          {items.map((item, idx) => (
            <li key={idx}>· {renderInlineRich(item, `${ulKey}-${idx}`, ctx)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i]!.trim())) {
        items.push(lines[i]!.trim().replace(/^\d+[.)]\s+/, ""));
        i++;
      }
      const olKey = `ol-${segIdx}-${keySeq++}`;
      blocks.push(
        <ol key={olKey} className="list-none space-y-1 my-1.5">
          {items.map((item, idx) => (
            <li key={idx}>
              {idx + 1}. {renderInlineRich(item, `${olKey}-${idx}`, ctx)}
            </li>
          ))}
        </ol>,
      );
      continue;
    }

    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i]!.trim() !== "" &&
      !/^(#{1,4}\s+|[-*•]\s+|\d+[.)]\s+|>\s?|(-{3,}|\*{3,})$)/.test(lines[i]!.trim()) &&
      !(isTableRow(lines[i]!) && i + 1 < lines.length && isTableSeparator(lines[i + 1]!))
    ) {
      paraLines.push(lines[i]!);
      i++;
    }
    const pKey = `p-${segIdx}-${keySeq++}`;
    blocks.push(
      <p key={pKey} className="whitespace-pre-wrap m-0">
        {renderInlineRich(paraLines.join("\n"), pKey, ctx)}
      </p>,
    );
  }

  return blocks;
}

function CodeBlockLines({ content }: { lang?: string; content: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Ignore clipboard failures
    }
  };

  return (
    <div className="group/code relative my-2.5 pl-3 border-l border-[#D4D4DC]">
      <button
        type="button"
        onClick={() => void handleCopy()}
        className="opacity-0 group-hover/code:opacity-100 focus:opacity-100 absolute right-0 top-0 bg-[#FFFFFF]/90 pl-2 text-[11.5px] text-[#8E8E96] hover:text-[#18181A] transition cursor-pointer"
      >
        {copied ? "已复制" : "复制"}
      </button>
      <pre className="overflow-x-auto no-scrollbar font-mono text-[12px] leading-[1.65] text-[#52525B] m-0">
        <code>{content}</code>
      </pre>
    </div>
  );
}

export function MessageContent({ content, channels, onJumpChannel }: MessageContentProps) {
  const channelByName = useMemo(() => {
    const map = new Map<string, ChannelRecord>();
    if (!channels) return map;
    for (const ch of channels) {
      const normalized = ch.name.trim().replace(/^#+/, "").toLowerCase();
      if (normalized) {
        map.set(normalized, ch);
      }
    }
    return map;
  }, [channels]);

  const inlineCtx = useMemo<InlineRenderContext>(
    () => ({ channelByName, onJumpChannel }),
    [channelByName, onJumpChannel],
  );

  const segments = splitCodeBlocks(content);

  return (
    <div className="space-y-1.5 text-[15.2px] leading-[1.84] font-light text-[#18181A] break-words">
      {segments.map((seg, i) => {
        if (seg.kind === "codeblock") {
          return <CodeBlockLines key={i} lang={seg.lang} content={seg.content} />;
        }

        const trimmed = seg.content.replace(/^\n+|\n+$/g, "");
        if (!trimmed) return null;

        return (
          <div key={i} className="space-y-1.5">
            {renderStructuredTextBlocks(trimmed, i, inlineCtx)}
          </div>
        );
      })}
    </div>
  );
}
