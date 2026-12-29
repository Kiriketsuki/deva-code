import type { RpcSession } from "../rpc/session.ts";

// A new session can send the same sequence and data. Neither a version nor a wall clock
// identifies the connection that answered. Keep no strong reference to the session or its data.
const delivered = new WeakMap<RpcSession, WeakSet<object>>();

export function queueSession(session: RpcSession) {
  let values = delivered.get(session);
  if (!values) {
    values = new WeakSet();
    delivered.set(session, values);
  }
  return values;
}
