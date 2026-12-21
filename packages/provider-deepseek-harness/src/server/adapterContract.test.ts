import { ProviderInstanceId } from "@deva/contracts";
import { makeAcpContractDriver } from "@deva/provider-acp/testing";
import * as AdapterContract from "@deva/provider-testing/adapterContract";
import { resolveSelfInvocation } from "@deva/shared/nodeRuntime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as AcpRegistrySupport from "@deva/provider-acp-registry/server/AcpRegistrySupport";
import { makeAcpRegistryAdapter } from "@deva/provider-acp-registry/server";
import { deepSeekFlavor, toAcpSettings } from "./adapter.ts";
import { DeepSeekHarnessSettings } from "../settings.ts";

const FIXTURE_SETTINGS = toAcpSettings(
  Schema.decodeSync(DeepSeekHarnessSettings)({ enabled: true }),
);

const stubHttpLayer = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make((request) =>
    Effect.succeed(
      HttpClientResponse.fromWeb(request, Response.json({ version: "1.0.0", agents: [] })),
    ),
  ),
);

const acpRegistryLayer = AcpRegistrySupport.layerFromHost.pipe(Layer.provide(stubHttpLayer));

AdapterContract.suite("DeepSeekHarnessAdapter", {
  ...makeAcpContractDriver({
    driver: deepSeekFlavor.driver,
    defaultModel: "default",
    makeAdapter: ({ attach }) =>
      Effect.gen(function* () {
        const selfInvocation = yield* resolveSelfInvocation();
        return yield* makeAcpRegistryAdapter({
          instanceId: ProviderInstanceId.make("deepseek-contract"),
          settings: FIXTURE_SETTINGS,
          flavor: deepSeekFlavor,
          environment: {},
          selfInvocation,
          makeRuntime: (input) => Effect.succeed(attach(input)),
        });
      }),
  }),
  layer: acpRegistryLayer,
});
