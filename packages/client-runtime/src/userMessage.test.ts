import { NEEDS_YOU_ANSWER_MESSAGE_PREFIX, needsYouAnswerMark } from "@deva/shared/needsYouAnswer";
import { describe, expect, it } from "vite-plus/test";

import { ComposerContextId } from "@deva/contracts";

import { resolveUserMessageFileCards, resolveUserMessagePresentation } from "./userMessage.ts";

describe("resolveUserMessageFileCards", () => {
  const file = {
    type: "file" as const,
    id: "report",
    name: "report.pdf",
    mimeType: "application/pdf",
    sizeBytes: 1024,
  };
  const record = {
    ...file,
    version: 1 as const,
    kind: "file" as const,
    contextId: ComposerContextId.make("report"),
    label: file.name,
    attachmentId: file.id,
  };
  const context = { version: 1 as const, records: [record] };
  const reference = "[report.pdf](deva-context://v1/file/report)";

  it("shows file cards for bare attachments and bound file references", () => {
    for (const text of ["", " \n", reference]) {
      expect(resolveUserMessageFileCards({ text, attachments: [file], context })).toEqual([file]);
    }
    expect(
      resolveUserMessageFileCards({
        text: `${reference}\n${reference}`,
        attachments: [file],
        context,
      }),
    ).toEqual([file]);
  });

  it("keeps words and unavailable or non-file references in the bubble", () => {
    for (const text of [
      `read ${reference}`,
      "[missing.pdf](deva-context://v1/file/missing)",
      "[report.pdf](deva-context://v1/mention/report)",
    ]) {
      expect(resolveUserMessageFileCards({ text, attachments: [file], context })).toBeNull();
    }
    expect(resolveUserMessageFileCards({ text: reference, attachments: [file] })).toBeNull();
    expect(
      resolveUserMessageFileCards({
        text: reference,
        attachments: [file],
        context: {
          version: 1,
          records: [
            {
              version: 1,
              kind: "file",
              contextId: record.contextId,
              label: file.name,
              payload: {},
            },
          ],
        },
      }),
    ).toBeNull();
    expect(
      resolveUserMessageFileCards({
        text: reference,
        attachments: [{ ...file, id: "other" }],
        context,
      }),
    ).toBeNull();
  });
});

describe("resolveUserMessagePresentation", () => {
  const id = "needs-you:0a1b2c3d-1111-4222-8333-444455556666";
  const answers = [
    "Answers to open questions:",
    `${needsYouAnswerMark(id, 1)}Color of the chart`,
    "- Answer: Blue; note: see [notes r2] and [needs-you:x r1] there",
    `${needsYouAnswerMark("quota:mcp:launch:0123:run:4", 12)}Usage limit`,
    "- Answer: Wait",
  ].join("\n");
  const answer = {
    id: `${NEEDS_YOU_ANSWER_MESSAGE_PREFIX}${id}`,
    role: "user",
    creationSource: "server",
    text: answers,
  } as const;

  it.each(["user", "system"] as const)("hides the card IDs of an answer by %s", (createdBy) => {
    expect(resolveUserMessagePresentation({ ...answer, createdBy }).text).toBe(
      [
        "Answers to open questions:",
        "Color of the chart",
        "- Answer: Blue; note: see [notes r2] and [needs-you:x r1] there",
        "Usage limit",
        "- Answer: Wait",
      ].join("\n"),
    );
  });

  it("hides them behind the line of an automated client", () => {
    const text = `Delivery retried by an automated client.\n${answers}`;
    expect(resolveUserMessagePresentation({ ...answer, text }).text).not.toContain(id);
  });

  it.each([
    ["the phone", { creationSource: "mobile" }],
    ["the web with the ID of an answer", { creationSource: "web" }],
    ["the server, but no answer", { id: "message-1" }],
  ] as const)("keeps the same characters in a message from %s", (_, other) => {
    expect(resolveUserMessagePresentation({ ...answer, ...other }).text).toBe(answers);
  });

  it("attributes a server message, such as the Needs You check, to Deva Code", () => {
    const text = "Deva Code check: create that Needs You card now.";
    expect(
      resolveUserMessagePresentation({
        role: "user",
        text,
        createdBy: "agent",
        creationSource: "server",
      }).attribution,
    ).toBe("t3code");
    expect(
      resolveUserMessagePresentation({
        role: "user",
        text,
        createdBy: "user",
        creationSource: "web",
      }).attribution,
    ).toBeNull();
  });
});
