// oxlint-disable effecttsgo/node-builtin-import -- Deterministic tests use temp directories and links.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { expect, it } from "@effect/vitest";
import * as HostProcess from "@deva/shared/HostProcess";
import * as Effect from "effect/Effect";

import { kiokuRepoDirRefusal } from "./kiokuRepoDir.ts";

const withHome = (run: (home: string, outside: string) => void) => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "deva-kioku-n1-"));
  try {
    const home = NodePath.join(root, "home");
    const outside = NodePath.join(root, "outside");
    NodeFS.mkdirSync(NodePath.join(home, ".deva-code"), { recursive: true });
    NodeFS.mkdirSync(NodePath.join(home, ".t3", "userdata"), { recursive: true });
    NodeFS.mkdirSync(outside);
    run(home, outside);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
};

// A junction needs no privilege on Windows and acts as a symlink elsewhere.
const link = (target: string, path: string) => NodeFS.symlinkSync(target, path, "junction");

it.effect("N1: a lexical path inside Deva runtime state is refused", () =>
  Effect.gen(function* () {
    const platform = yield* HostProcess.Platform;
    withHome((home, outside) => {
      expect(
        kiokuRepoDirRefusal(NodePath.join(home, ".deva-code", "kioku"), home, platform),
      ).toMatch(/runtime state/);
      expect(kiokuRepoDirRefusal(NodePath.join(outside, "kioku"), home, platform)).toBeNull();
      expect(kiokuRepoDirRefusal("relative/kioku", home, platform)).toMatch(/absolute/);
    });
  }),
);

it.effect("N1: a link into live user data is refused, also with a leaf that does not exist", () =>
  Effect.gen(function* () {
    const platform = yield* HostProcess.Platform;
    withHome((home, outside) => {
      const toDeva = NodePath.join(outside, "to-deva");
      const toUserdata = NodePath.join(outside, "to-userdata");
      link(NodePath.join(home, ".deva-code"), toDeva);
      link(NodePath.join(home, ".t3", "userdata"), toUserdata);

      for (const target of [
        toDeva,
        NodePath.join(toDeva, "kioku"),
        NodePath.join(toUserdata, "a", "b", "kioku"),
      ]) {
        expect(kiokuRepoDirRefusal(target, home, platform), target).toMatch(/runtime state/);
      }
    });
  }),
);

it.effect(
  "N1: a link to a safe directory passes, and a home that is itself a link is refused",
  () =>
    Effect.gen(function* () {
      const platform = yield* HostProcess.Platform;
      withHome((home, outside) => {
        const safeLink = NodePath.join(outside, "to-safe");
        NodeFS.mkdirSync(NodePath.join(outside, "elsewhere"));
        link(NodePath.join(outside, "elsewhere"), safeLink);
        expect(kiokuRepoDirRefusal(NodePath.join(safeLink, "kioku"), home, platform)).toBeNull();

        const linkedHome = NodePath.join(outside, "linked-home");
        link(home, linkedHome);
        expect(
          kiokuRepoDirRefusal(NodePath.join(home, ".deva-code", "kioku"), linkedHome, platform),
        ).toMatch(/runtime state/);
      });
    }),
);
