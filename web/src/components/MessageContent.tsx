import { useState, type ReactNode } from "react";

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

function renderInlineMentions(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const mentionRegex = /(^|[^\w@])(@[\p{L}\p{N}_-]+)/gu;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = mentionRegex.exec(text)) !== null) {
    const prefix = match[1];
    const mention = match[2];
    const mentionStart = match.index + prefix.length;

    if (mentionStart > lastIndex) {
      nodes.push(text.slice(lastIndex, mentionStart));
    }

    nodes.push(
      <span
        key={`${keyPrefix}-m-${idx++}`}
        className="inline-block px-1.5 py-0 rounded bg-[#F4F4F5] text-[#141416] font-medium text-[12.5px] align-baseline"
      >
        {mention}
      </span>,
    );

    lastIndex = mentionStart + mention.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

function renderBoldAndMentions(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const boldRegex = /\*\*([^*]+)\*\*/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = boldRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(
        ...renderInlineMentions(text.slice(lastIndex, match.index), `${keyPrefix}-bm-${idx}`),
      );
    }
    nodes.push(
      <strong key={`${keyPrefix}-b-${idx++}`} className="font-semibold text-[#141416]">
        {renderInlineMentions(match[1] ?? "", `${keyPrefix}-bi-${idx}`)}
      </strong>,
    );
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    nodes.push(...renderInlineMentions(text.slice(lastIndex), `${keyPrefix}-btail`));
  }

  return nodes;
}

function renderInlineRich(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const inlineCodeRegex = /`([^`\n]+)`/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = inlineCodeRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(
        ...renderBoldAndMentions(text.slice(lastIndex, match.index), `${keyPrefix}-t-${idx}`),
      );
    }
    nodes.push(
      <code
        key={`${keyPrefix}-c-${idx++}`}
        className="font-mono text-[12px] px-1.5 py-0.5 rounded bg-[#FAFAFA] border border-[#E5E5E7] text-[#141416]"
      >
        {match[1]}
      </code>,
    );
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    nodes.push(...renderBoldAndMentions(text.slice(lastIndex), `${keyPrefix}-tail`));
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

function renderStructuredTextBlocks(raw: string, segIdx: number): ReactNode[] {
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

    // Horizontal rule
    if (/^(-{3,}|\*{3,})$/.test(trimmed)) {
      blocks.push(<hr key={`hr-${segIdx}-${keySeq++}`} className="border-t border-[#E5E5E7] my-2" />);
      i++;
      continue;
    }

    // Heading (# / ## / ###)
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1]!.length;
      const sizeCls =
        level === 1
          ? "text-[14.5px] font-semibold"
          : level === 2
            ? "text-[13.5px] font-semibold"
            : "text-[13px] font-semibold";
      blocks.push(
        <div key={`h-${segIdx}-${keySeq++}`} className={`${sizeCls} text-[#141416] pt-1`}>
          {renderInlineRich(headingMatch[2]!, `h-${segIdx}-${keySeq}`)}
        </div>,
      );
      i++;
      continue;
    }

    // Markdown Table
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
        <div key={tableKey} className="overflow-x-auto rounded-md border border-[#E5E5E7] my-1.5">
          <table className="w-full border-collapse text-left text-[12px]">
            <thead className="bg-[#FAFAFA] border-b border-[#E5E5E7]">
              <tr>
                {headers.map((h, hIdx) => (
                  <th key={hIdx} className="px-2.5 py-1.5 font-medium text-[#141416]">
                    {renderInlineRich(h, `${tableKey}-th-${hIdx}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5E5E7]">
              {rows.map((row, rIdx) => (
                <tr key={rIdx} className="bg-[#FFFFFF]">
                  {headers.map((_, cIdx) => (
                    <td key={cIdx} className="px-2.5 py-1.5 text-[#52525B] align-top">
                      {renderInlineRich(row[cIdx] ?? "", `${tableKey}-td-${rIdx}-${cIdx}`)}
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

    // Blockquote (> ...)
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
          className="pl-3 border-l-2 border-[#E5E5E7] text-[#52525B] text-[13px] space-y-1 my-1"
        >
          {quoteLines.map((ql, qIdx) => (
            <div key={qIdx}>{renderInlineRich(ql, `${qKey}-${qIdx}`)}</div>
          ))}
        </blockquote>,
      );
      continue;
    }

    // Unordered list (- / *)
    if (/^[-*•]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i]!.trim())) {
        items.push(lines[i]!.trim().replace(/^[-*•]\s+/, ""));
        i++;
      }
      const ulKey = `ul-${segIdx}-${keySeq++}`;
      blocks.push(
        <ul key={ulKey} className="list-disc pl-5 space-y-1 my-0.5">
          {items.map((item, idx) => (
            <li key={idx}>{renderInlineRich(item, `${ulKey}-${idx}`)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    // Ordered list (1. / 1))
    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i]!.trim())) {
        items.push(lines[i]!.trim().replace(/^\d+[.)]\s+/, ""));
        i++;
      }
      const olKey = `ol-${segIdx}-${keySeq++}`;
      blocks.push(
        <ol key={olKey} className="list-decimal pl-5 space-y-1 my-0.5">
          {items.map((item, idx) => (
            <li key={idx}>{renderInlineRich(item, `${olKey}-${idx}`)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    // Regular paragraph (group consecutive plain lines)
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
        {renderInlineRich(paraLines.join("\n"), pKey)}
      </p>,
    );
  }

  return blocks;
}

function CodeBlockCard({ lang, content }: { lang?: string; content: string }) {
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
    <div className="rounded-md bg-[#FAFAFA] border border-[#E5E5E7] overflow-hidden my-1">
      <div className="px-3 py-1 border-b border-[#E5E5E7] flex items-center justify-between text-[11px] font-mono text-[#787880]">
        <span>{lang || "code"}</span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="text-[#787880] hover:text-[#141416] transition cursor-pointer"
        >
          {copied ? "已复制" : "复制"}
        </button>
      </div>
      <pre className="p-3 overflow-x-auto font-mono text-[12px] leading-relaxed text-[#141416] m-0">
        <code>{content}</code>
      </pre>
    </div>
  );
}

export function MessageContent({ content }: { content: string }) {
  const segments = splitCodeBlocks(content);

  return (
    <div className="mt-0.5 space-y-2 text-[13.5px] leading-relaxed text-[#141416] break-words">
      {segments.map((seg, i) => {
        if (seg.kind === "codeblock") {
          return <CodeBlockCard key={i} lang={seg.lang} content={seg.content} />;
        }

        const trimmed = seg.content.replace(/^\n+|\n+$/g, "");
        if (!trimmed) return null;

        return <div key={i} className="space-y-1.5">{renderStructuredTextBlocks(trimmed, i)}</div>;
      })}
    </div>
  );
}
