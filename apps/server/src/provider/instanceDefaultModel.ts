import type { ServerProvider, ServerProviderModel, ServerSettings } from "@deva/contracts";
import { resolveModelFavoriteSlug } from "@deva/shared/serverSettings";

export type ModelPreferences =
  | { readonly hiddenModels: ReadonlyArray<string>; readonly modelOrder: ReadonlyArray<string> }
  | undefined;

/** The models the user has not hidden, in their chosen order. */
export function visibleModels(provider: ServerProvider, preferences: ModelPreferences) {
  const order = preferences?.modelOrder ?? [];
  const rank = new Map(order.map((slug, index) => [slug, index]));
  const rankOf = (model: ServerProviderModel) => rank.get(model.slug) ?? order.length;
  return provider.models
    .filter((model) => model.isCustom || !preferences?.hiddenModels?.includes(model.slug))
    .toSorted((a, b) => rankOf(a) - rankOf(b));
}

export function instanceDefaultModel(provider: ServerProvider, settings: ServerSettings) {
  const starred = new Set(
    (settings.favorites ?? [])
      .filter((favorite) => favorite.provider === provider.instanceId)
      .map((favorite) => resolveModelFavoriteSlug([provider], favorite)),
  );
  const models = visibleModels(provider, settings.providerModelPreferences?.[provider.instanceId]);
  return (models.find((model) => starred.has(model.slug)) ?? models[0] ?? provider.models[0])?.slug;
}
