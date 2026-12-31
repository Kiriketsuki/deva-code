// oxlint-disable effecttsgo/node-builtin-import -- generate independent opaque link and incarnation identifiers
import * as NodeCrypto from "node:crypto";

import {
  BotLinkId,
  BotOwnerLink,
  type BotDefinition,
  type BotError,
  type BotId,
  type BotLinkOwnerInput,
  type BotOwnerRight,
  type BotUnlinkOwnerInput,
  type EnvironmentId,
} from "@deva/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { ServerSettingsService } from "../serverSettings.ts";

type Target = Pick<
  BotOwnerLink,
  "environmentId" | "projectId" | "ownerThreadId" | "constitutionRevision"
>;
type Handle = Pick<BotUnlinkOwnerInput, "botId" | "linkId" | "linkRevision">;
type Profile = { definition: BotDefinition; epoch: number };
const denied = { _tag: "BotError", reason: "source_denied" } as const;
const conflict = { _tag: "BotError", reason: "revision_conflict" } as const;
const unavailable = { _tag: "BotError", reason: "unavailable" } as const;
const decode = Schema.decodeUnknownEffect(BotOwnerLink);
const validLink = Schema.is(BotOwnerLink);
const rightsJson = Schema.fromJsonString(BotOwnerLink.fields.rights);
const decodeRights = Schema.decodeUnknownEffect(rightsJson);
const encodeRights = Schema.encodeEffect(rightsJson);

export const make = Effect.fn("BotOwnerLinks.make")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const settings = Option.getOrUndefined(yield* Effect.serviceOption(ServerSettingsService));

  const live = Effect.fn("BotOwnerLinks.live")(
    function* (target: Target) {
      const [row] = yield* sql<{ customRole: string | null }>`
      SELECT c.custom_role_id AS customRole
      FROM orchestration_v2_projection_threads t
      JOIN thread_constitutions c ON c.thread_id = t.thread_id
      JOIN projection_projects p ON p.project_id = t.project_id
      WHERE t.thread_id = ${target.ownerThreadId} AND t.project_id = ${target.projectId}
        AND p.deleted_at IS NULL AND p.archived_at IS NULL
        AND t.deleted_at IS NULL AND t.archived_at IS NULL
        AND COALESCE(json_extract(t.payload_json, '$.handoff.state'), 'failed') = 'failed'
        AND c.thread_role = 'owner' AND c.revision = ${target.constitutionRevision}
        AND NOT EXISTS (SELECT 1 FROM bot_thread_origins b WHERE b.thread_id = t.thread_id)
    `;
      if (!row) return false;
      if (row.customRole === null) return true;
      return (
        !!settings &&
        (yield* settings.getSettings).threadCustomRoles.find((role) => role.id === row.customRole)
          ?.baseRole === "owner"
      );
    },
    Effect.mapError(() => unavailable),
  );

  const read = Effect.fn("BotOwnerLinks.read")(
    function* (home: EnvironmentId, botId: BotId, linkId?: BotLinkId) {
      const rows = yield* sql<{ rightsJson: string; expiry: string | null }>`
      SELECT bot_id AS botId, link_id AS linkId, environment_id AS environmentId,
        project_id AS projectId, owner_thread_id AS ownerThreadId, incarnation, revision, epoch,
        constitution_revision AS constitutionRevision, policy_digest AS policyDigest,
        rights_json AS rightsJson, state, expires_at AS expiry
      FROM bot_owner_links WHERE home_id = ${home} AND bot_id = ${botId}
        ${linkId !== undefined ? sql`AND link_id = ${linkId}` : sql`AND state = 'active'`}
      ORDER BY link_id
    `;
      return yield* Effect.forEach(rows, ({ rightsJson, expiry, ...row }) =>
        Effect.gen(function* () {
          return yield* decode({
            ...row,
            rights: yield* decodeRights(rightsJson),
            ...(expiry === null ? {} : { expiresAt: expiry }),
          });
        }),
      );
    },
    Effect.mapError(() => unavailable),
  );

  const current = Effect.fn("BotOwnerLinks.current")(function* (
    { definition, epoch }: Profile,
    link: BotOwnerLink,
    right: BotOwnerRight,
  ) {
    return (
      link.botId === definition.ref.botId &&
      link.environmentId === definition.ref.homeEnvironmentId &&
      link.state === "active" &&
      link.epoch === epoch &&
      definition.allowedProjects.includes(link.projectId) &&
      definition.role.rights.includes(right) &&
      link.rights.includes(right) &&
      (!link.expiresAt || DateTime.isGreaterThan(link.expiresAt, yield* DateTime.now)) &&
      (yield* live(link))
    );
  });

  const requireRight = Effect.fn("BotOwnerLinks.requireRight")(function* (
    profile: Profile,
    handle: Handle,
    right: BotOwnerRight,
  ) {
    const [link] = yield* read(
      profile.definition.ref.homeEnvironmentId,
      handle.botId,
      handle.linkId,
    );
    if (
      !link ||
      link.linkId !== handle.linkId ||
      link.revision !== handle.linkRevision ||
      !(yield* current(profile, link, right))
    )
      return yield* Effect.fail(denied);
    return link;
  });

  const add = Effect.fn("BotOwnerLinks.add")(function* (
    { definition, epoch }: Profile,
    input: BotLinkOwnerInput,
    grant: { policyDigest: string; expiresAt?: DateTime.Utc },
  ): Effect.fn.Return<BotOwnerLink, BotError> {
    const { botId, environmentId, projectId, ownerThreadId, constitutionRevision, rights } = input;
    const now = yield* DateTime.now;
    if (
      definition.state === "archived" ||
      environmentId !== definition.ref.homeEnvironmentId ||
      !definition.allowedProjects.includes(projectId) ||
      !rights.length ||
      !rights.every((right) => definition.role.rights.includes(right)) ||
      (grant.expiresAt && !DateTime.isGreaterThan(grant.expiresAt, now)) ||
      !(yield* live(input))
    )
      return yield* Effect.fail(denied);

    const link: BotOwnerLink = {
      botId,
      environmentId,
      projectId,
      ownerThreadId,
      constitutionRevision,
      rights,
      revision: 1,
      epoch,
      linkId: BotLinkId.make(NodeCrypto.randomUUID()),
      incarnation: NodeCrypto.randomUUID(),
      state: "active",
      policyDigest: grant.policyDigest,
      ...(grant.expiresAt ? { expiresAt: grant.expiresAt } : {}),
    };
    if (!validLink(link)) return yield* Effect.fail(denied);
    const encodedRights = yield* encodeRights(rights).pipe(Effect.mapError(() => unavailable));
    const home = definition.ref.homeEnvironmentId;
    // Retire stale links that the manager can no longer see before claiming the same target.
    yield* sql`
      UPDATE bot_owner_links SET revision = revision + 1,
        state = CASE WHEN expires_at <= ${DateTime.formatIso(now)} THEN 'expired' ELSE 'revoked' END
      WHERE home_id = ${home} AND bot_id = ${botId} AND environment_id = ${environmentId}
        AND project_id = ${projectId} AND owner_thread_id = ${ownerThreadId} AND state = 'active'
        AND (expires_at <= ${DateTime.formatIso(now)} OR epoch <> ${epoch}
          OR constitution_revision <> ${constitutionRevision} OR policy_digest <> ${link.policyDigest})
    `.pipe(Effect.mapError(() => unavailable));
    const inserted = yield* sql`
      INSERT INTO bot_owner_links (home_id, bot_id, link_id, environment_id, project_id,
        owner_thread_id, incarnation, revision, epoch, constitution_revision, policy_digest,
        rights_json, state, expires_at)
      VALUES (${home}, ${botId}, ${link.linkId}, ${environmentId}, ${projectId},
        ${ownerThreadId}, ${link.incarnation}, 1, ${epoch}, ${constitutionRevision},
        ${link.policyDigest}, ${encodedRights}, 'active',
        ${link.expiresAt ? DateTime.formatIso(link.expiresAt) : null})
      ON CONFLICT DO NOTHING RETURNING link_id
    `.pipe(Effect.mapError(() => unavailable));
    if (!inserted.length) return yield* Effect.fail(conflict);
    return link;
  });

  const revoke = Effect.fn("BotOwnerLinks.revoke")(function* (home: EnvironmentId, input: Handle) {
    const rows = yield* sql`
      UPDATE bot_owner_links SET state = 'revoked', revision = revision + 1
      WHERE home_id = ${home} AND bot_id = ${input.botId} AND link_id = ${input.linkId}
        AND revision = ${input.linkRevision} AND state = 'active' RETURNING link_id
    `.pipe(Effect.mapError(() => unavailable));
    if (!rows.length) return yield* Effect.fail(conflict);
  });

  return { read, live, current, requireRight, add, revoke };
});
