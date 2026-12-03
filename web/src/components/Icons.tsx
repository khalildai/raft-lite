import type { AgentStatus, TaskStatus } from "../../../src/shared/types.ts";

export function TaskStatusIcon({
  status,
  className = "w-3.5 h-3.5 shrink-0",
}: {
  status: TaskStatus;
  className?: string;
}) {
  if (status === "doing") {
    return (
      <svg className={`${className} text-[#1E2024]`} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.4" />
        <path d="M8 2a6 6 0 0 1 0 12V2z" fill="currentColor" />
      </svg>
    );
  }

  if (status === "done") {
    return (
      <svg className={`${className} text-[#7C828D]`} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <circle cx="8" cy="8" r="6.5" fill="currentColor" />
        <path
          d="M5.2 8.2l1.8 1.8 3.8-4"
          stroke="#FFFFFF"
          strokeWidth="1.45"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  return (
    <svg className={`${className} text-[#7C828D]`} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

export function AgentStatusDot({
  status,
  inverted = false,
}: {
  status: AgentStatus;
  inverted?: boolean;
}) {
  if (status === "working") {
    return (
      <span
        className={`w-1.5 h-1.5 rounded-full shrink-0 raft-working-dot ${
          inverted ? "bg-[#FFFFFF]" : "bg-[#1E2024]"
        }`}
        title="执行中"
      />
    );
  }
  if (status === "error") {
    return (
      <span
        className={`w-1.5 h-1.5 rounded-full border bg-transparent shrink-0 ${
          inverted ? "border-[#FFFFFF]" : "border-[#1E2024]"
        }`}
        title="执行异常"
      />
    );
  }
  return (
    <span
      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
        inverted ? "bg-[#FFFFFF]/55" : "bg-[#7C828D]/55"
      }`}
      title="空闲"
    />
  );
}

export function SearchIcon({ className = "w-3.5 h-3.5" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="7.25" cy="7.25" r="4.5" stroke="currentColor" strokeWidth="1.35" />
      <path d="M10.7 10.7l2.55 2.55" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  );
}

export function RaftGlyphIcon({ className = "w-3.5 h-3.5" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M2.5 10.5L8 4.2l5.5 6.3H2.5z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
      <path d="M2 12.6h12" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

export function CloseIcon({ className = "w-3.5 h-3.5" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M4 4l8 8M12 4l-8 8"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function PlusIcon({ className = "w-3.5 h-3.5" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M8 3.25v9.5M3.25 8h9.5"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function ChevronDownIcon({ className = "w-3.5 h-3.5" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M4.5 6.25L8 9.75l3.5-3.5"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function ArrowRightIcon({ className = "w-3 h-3" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M3.5 8h9M8.5 4l4 4-4 4"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function nextTaskStatus(status: TaskStatus): TaskStatus {
  if (status === "todo") return "doing";
  if (status === "doing") return "done";
  return "todo";
}

export function taskStatusLabel(status: TaskStatus): string {
  if (status === "doing") return "进行中";
  if (status === "done") return "已完成";
  return "待办";
}
