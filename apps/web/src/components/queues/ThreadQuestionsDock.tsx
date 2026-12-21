import type { ScopedThreadRef } from "@deva/contracts";
import { T, useGT } from "gt-react";
import { ChevronDownIcon, ChevronUpIcon, CirclePlayIcon } from "lucide-react";
import { useImperativeHandle, useRef, useState, type Ref } from "react";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { QuestionForm } from "./QuestionForm";
import { questionCount, type OpenQuestionItem } from "./ThreadQuestionsDock.logic";

export function ThreadQuestionsDock({
  threadRef,
  items,
  working,
  openInbox,
  ref,
}: {
  threadRef: ScopedThreadRef;
  items: readonly OpenQuestionItem[];
  working: boolean;
  openInbox: () => void;
  ref?: Ref<{ expand: () => void }>;
}) {
  const gt = useGT();
  const [collapsed, setCollapsed] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  useImperativeHandle(ref, () => ({
    expand() {
      setCollapsed(false);
      toggle.current?.focus();
    },
  }));
  return (
    <section
      aria-label={gt`Questions`}
      className="mx-auto mb-2 flex max-h-[48dvh] w-full max-w-[41.25rem] flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-lg"
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-border/70 bg-muted/30 px-3 py-2">
        <h3 className="text-sm font-semibold">
          <T>Questions</T>
        </h3>
        <Badge size="sm" variant="secondary">
          {questionCount(items)}
        </Badge>
        <span className="ms-auto flex items-center gap-1 text-xs text-muted-foreground">
          {working && (
            <CirclePlayIcon aria-hidden="true" className="size-3.5 text-success-foreground" />
          )}
          {working ? <T>Agent still working</T> : <T>Agent idle</T>}
        </span>
        <Button
          ref={toggle}
          size="icon-xs"
          variant="ghost"
          aria-expanded={!collapsed}
          aria-label={collapsed ? gt`Expand questions` : gt`Collapse questions`}
          onClick={() => setCollapsed(!collapsed)}
        >
          {collapsed ? <ChevronUpIcon /> : <ChevronDownIcon />}
        </Button>
      </div>
      <QuestionForm
        items={items}
        threadRef={threadRef}
        collapsed={collapsed}
        openInbox={openInbox}
      />
    </section>
  );
}
