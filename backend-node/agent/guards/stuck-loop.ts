// Thrown by runExecutorLoop (inside runAgentTurn) when the loop-hardening
// check below fires -- caught one level up so it can still emit the exact
// same AgentErrorEvent + 'stuck' status and end the whole turn immediately,
// now that there can be more than one executor pass in flight (a stuck
// executor isn't worth waiting on a partner pass or a Judge for).
// lastResult carries runExecutorLoop's own closure-local lastToolResult out
// to the catch one level up, which otherwise has no way to see it -- see
// that catch's own doc comment for why this matters (real accomplished work,
// e.g. a file genuinely created just before the guard tripped, used to be
// silently discarded in favor of a content-free generic message).
export class StuckLoopError extends Error {
  constructor(public lastResult?: string | null) {
    super();
  }
}
