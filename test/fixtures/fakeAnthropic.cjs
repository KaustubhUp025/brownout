// A stand-in for the Anthropic API. It asks for one `shell` call per turn, then
// ends with the brownout JSON.
// Usage: node fakeAnthropic.cjs <port> '<JSON list of commands>'
const http = require("node:http");

const port = Number(process.argv[2]);
const commands = JSON.parse(process.argv[3]);
const answered = new Set();

function log(tag, value) {
  console.log(`${tag} ${JSON.stringify(value)}`);
}

function sendJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function sendMessage(res, model, block, delta, stopReason) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  send("message_start", {
    message: {
      id: `msg_fake_${Date.now()}`,
      type: "message",
      role: "assistant",
      model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 }
    }
  });
  send("content_block_start", { index: 0, content_block: block });
  send("content_block_delta", { index: 0, delta });
  send("content_block_stop", { index: 0 });
  send("message_delta", { delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 1 } });
  send("message_stop", {});
  res.end();
}

function sendText(res, model, text) {
  sendMessage(res, model, { type: "text", text: "" }, { type: "text_delta", text }, "end_turn");
}

function recordToolResults(messages) {
  const last = messages[messages.length - 1];
  if (!last || !Array.isArray(last.content)) return;
  for (const part of last.content) {
    if (part.type !== "tool_result" || answered.has(part.tool_use_id)) continue;
    // Tirion sends back its own call ids, so match by order: one call per turn means
    // the n-th new result answers the n-th command.
    const index = answered.size;
    answered.add(part.tool_use_id);
    log("TOOL_RESULT", { command: commands[index], is_error: part.is_error === true, content: part.content });
  }
}

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", () => {
    const pathname = new URL(req.url, "http://fake").pathname;
    if (req.method !== "POST" || !pathname.endsWith("/messages")) {
      log("NOT_FOUND", { method: req.method, url: req.url });
      sendJson(res, 404, { type: "error", error: { type: "not_found_error", message: "not found" } });
      return;
    }

    let body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch (err) {
      log("BAD_REQUEST", { message: String(err) });
      sendJson(res, 400, { type: "error", error: { type: "invalid_request_error", message: "bad JSON" } });
      return;
    }

    const tools = (body.tools ?? []).map((tool) => tool.name);
    log("REQUEST", { url: req.url, tools });
    recordToolResults(body.messages ?? []);

    // A side request without the shell tool must not use up a command.
    if (!tools.includes("shell")) {
      sendText(res, body.model, "ok");
      return;
    }

    const index = answered.size;
    if (index < commands.length) {
      log("TOOL_CALL", { command: commands[index] });
      sendMessage(
        res,
        body.model,
        { type: "tool_use", id: `toolu_fake_${index}`, name: "shell", input: {} },
        { type: "input_json_delta", partial_json: JSON.stringify({ command: commands[index] }) },
        "tool_use"
      );
      return;
    }

    sendText(res, body.model, 'Finished.\n{"brownout":"done","changed":[],"summary":"ran the scripted commands"}');
  });
});

server.listen(port, "0.0.0.0", () => console.log("READY"));
