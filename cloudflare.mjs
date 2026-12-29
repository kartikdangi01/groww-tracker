import { connect } from "cloudflare:sockets";
import worker, { Monitor as MonitorCore } from "./worker.mjs";
import { sendSmtp } from "./smtp.mjs";

export class Monitor extends MonitorCore {
  constructor(ctx, env) {
    super(ctx, env, pending => sendSmtp(connect, env, pending));
  }
}

export default worker;

