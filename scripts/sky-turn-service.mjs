// Only Sky 0.8.5 lacks native end-of-turn forwarding. The original service
// handles discovery, policy, approvals, actions, audio and all output.
import { skyClient } from "./sky-route.mjs";

const client = skyClient(process.env.NODE_REPL_NODE_MODULE_DIRS);
const sky = await import(client.service.href);
let active;

export function handleRpc(request) {
  if (client.forwardTurn && request?.type === "execute") {
    let metadata = globalThis.nodeRepl?.requestMeta?.["x-codex-turn-metadata"];
    if (typeof metadata === "string" || ArrayBuffer.isView(metadata)) {
      metadata = JSON.parse(Buffer.from(metadata).toString("utf8"));
    }
    active = metadata && {
      session_id: metadata.session_id,
      thread_id: metadata.thread_id,
      turn_id: metadata.turn_id,
    };
  }
  return sky.handleRpc(request);
}

if (client.forwardTurn) {
  const { MacNativePipeTransport } = await import(new URL("native-pipe.js", client.mac).href);
  globalThis.nodeRepl?.addTurnEndedHandler?.({
    timeoutMs: 4000,
    async run(event) {
      if (!active?.turn_id || event.turn_id !== active.turn_id) return;
      const metadata = active;
      const threadID = metadata.thread_id ?? metadata.session_id;
      const session = event.hook_event_name === "SubagentStop" ? threadID : metadata.session_id ?? threadID;
      if (!threadID || event.session_id !== session) return;
      active = undefined;
      // Construct the transport around a new connection to an existing socket.
      // Its factory would try to launch a missing native app on this release.
      const pipe = await globalThis.nodeRepl.nativePipe.createConnection(process.env.SKY_CUA_SERVICE_NATIVE_PIPE_PATH);
      try {
        const control = new MacNativePipeTransport(pipe, "CodexComputerUseIPC-5");
        await control.request({
          requestType: "ComputerUseIPCCodexTurnEndedRequest",
          request: { threadID, turnID: metadata.turn_id },
          codexMetadata: metadata,
          timeoutSeconds: 4,
        });
      } finally {
        pipe.end();
      }
    },
  });
}
