// Types for the bindings and exports that tests reach through `cloudflare:workers`.
declare namespace Cloudflare {
  interface Env {
    MATCH_ROOM: DurableObjectNamespace<import("../src/index").MatchRoom>
  }
  interface Exports {
    default: Fetcher
  }
}
