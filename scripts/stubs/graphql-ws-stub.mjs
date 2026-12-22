// Build-time stand-in for `graphql-ws` in the background service worker.
//
// @lightsparkdev/core (a dependency of the Spark SDK) imports `graphql-ws`
// for GraphQL subscriptions. The wallet only issues plain HTTP queries and
// mutations, and the service-worker build disables code splitting, so esbuild
// would otherwise inline graphql-ws together with the whole `graphql`
// reference implementation (parser, validator, executor).
//
// The Requester constructor calls createClient eagerly and discards the
// promise, so createClient must not throw: it returns an inert client whose
// `subscribe` fails loudly if a subscription is ever attempted.
export function createClient() {
  const unavailable = () => {
    throw new Error("graphql-ws subscriptions are not available in the extension build");
  };
  return {
    subscribe: unavailable,
    iterate: unavailable,
    on: () => () => {},
    dispose: () => {},
    terminate: () => {},
  };
}
