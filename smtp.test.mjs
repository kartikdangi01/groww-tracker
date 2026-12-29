import assert from "node:assert/strict";
import test from "node:test";
import { sendSmtp } from "./smtp.mjs";

test("delivers email over implicit TLS with multiline replies", async () => {
  const responses = ["220 mail ready", "250-example.org\r\n250 AUTH PLAIN", "235 authenticated",
    "250 sender", "250 recipient", "354 send message", "250 queued"];
  const writes = [];
  let input;
  let socketClosed = false;
  function connect(address, options) {
    assert.deepEqual(address, { hostname: "smtp.example.org", port: 465 });
    assert.deepEqual(options, { secureTransport: "on" });
    return {
      readable: new ReadableStream({ start(controller) {
        input = controller;
        input.enqueue(new TextEncoder().encode(responses.shift() + "\r\n"));
      } }),
      writable: new WritableStream({ write(data) {
        writes.push(new TextDecoder().decode(data));
        input.enqueue(new TextEncoder().encode(responses.shift() + "\r\n"));
      } }),
      close: async () => { socketClosed = true; }
    };
  }
  await sendSmtp(connect, {
    SMTP_HOST: "smtp.example.org", SMTP_USER: "sender@example.org", SMTP_PASSWORD: "mock"
  }, { id: "groww-monitor/123", subject: "Test alert", text: "SANDUMA +3%",
    attachment: { name: "other-companies.html", contentType: "text/html", text: "<p>Full list</p>" } });
  assert.match(writes[1], /^AUTH PLAIN /);
  assert.equal(writes[3], "RCPT TO:<sender@example.org>\r\n");
  assert.match(writes[5], /Message-ID: <groww-monitor-123@example.org>/);
  assert.match(writes[5], /Content-Type: multipart\/mixed; boundary=/);
  assert.match(writes[5], /Content-Disposition: attachment; filename="other-companies.html"/);
  assert.ok(writes[5].includes(Buffer.from("<p>Full list</p>").toString("base64")));
  assert.ok(writes[5].endsWith("\r\n.\r\n"));
  assert.ok(socketClosed);
});

