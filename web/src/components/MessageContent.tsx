import type { ReactNode } from "react";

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

function renderTextWithInlineCode(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const inlineCodeRegex = /`([^`\n]+)`/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = inlineCodeRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(
        ...renderInlineMentions(text.slice(lastIndex, match.index), `${keyPrefix}-t-${idx}`),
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
    nodes.push(...renderInlineMentions(text.slice(lastIndex), `${keyPrefix}-tail`));
  }

  return nodes;
}

export function MessageContent({ content }: { content: string }) {
  const segments = splitCodeBlocks(content);

  return (
    <div className="mt-0.5 space-y-2 text-[13.5px] leading-relaxed text-[#141416] break-words">
      {segments.map((seg, i) => {
        if (seg.kind === "codeblock") {
          return (
            <div
              key={i}
              className="rounded-md bg-[#FAFAFA] border border-[#E5E5E7] overflow-hidden"
            >
              {seg.lang && (
                <div className="px-3 py-1 border-b border-[#E5E5E7] text-[11px] font-mono text-[#787880]">
                  {seg.lang}
                </div>
              )}
              <pre className="p-3 overflow-x-auto font-mono text-[12px] leading-relaxed text-[#141416] m-0">
                <code>{seg.content}</code>
              </pre>
            </div>
          );
        }

        const trimmed =
          segments.length > 1 ? seg.content.replace(/^\n+|\n+$/g, "") : seg.content;
        if (!trimmed) return null;

        return (
          <p key={i} className="whitespace-pre-wrap m-0">
            {renderTextWithInlineCode(trimmed, `seg-${i}`)}
          </p>
        );
      })}
    </div>
  );
}
