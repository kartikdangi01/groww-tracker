const encoder = new TextEncoder();
const mailbox = /^[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i;

function base64(value) {
  const bytes = encoder.encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function prepareMessage(env, pending) {
  const from = env.SMTP_USER;
  const to = env.ALERT_TO || from;
  if (!mailbox.test(from || "") || !mailbox.test(to || "")) {
    throw new Error("Configure valid SMTP_USER and ALERT_TO email addresses");
  }
  const messageId = pending.id.replace(/[^a-z0-9._-]/gi, "-") + "@" + from.split("@")[1];
  const encoded = value => base64(value).match(/.{1,76}/g)?.join("\r\n") || "";
  const headers = [
    "From: <" + from + ">",
    "To: <" + to + ">",
    "Subject: " + pending.subject.replace(/[\r\n]/g, " "),
    "Date: " + new Date().toUTCString(),
    "Message-ID: <" + messageId + ">",
    "MIME-Version: 1.0"
  ];
  const body = ["Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", encoded(pending.text)];
  if (pending.attachment) {
    const { name, contentType, text } = pending.attachment;
    if (!/^[a-zA-Z0-9._-]+$/.test(name) || contentType !== "text/html") throw new Error("Invalid email attachment");
    const boundary = "groww-" + crypto.randomUUID();
    headers.push('Content-Type: multipart/mixed; boundary="' + boundary + '"', "");
    body.unshift("--" + boundary);
    body.push("--" + boundary, "Content-Type: text/html; charset=UTF-8",
      'Content-Disposition: attachment; filename="' + name + '"',
      "Content-Transfer-Encoding: base64", "", encoded(text), "--" + boundary + "--");
  }
  return { from, to, data: [...headers, ...body, ".", ""].join("\r\n") };
}

export async function sendSmtp(connect, env, pending) {
  if (!env.SMTP_HOST || !env.SMTP_PASSWORD) {
    throw new Error("Configure SMTP_HOST and the mailbox app password");
  }
  const message = prepareMessage(env, pending);
  const port = Number(env.SMTP_PORT || 465);
  if (!Number.isInteger(port) || port < 1 || port > 65535 || port === 25) {
    throw new Error("Configure a valid implicit TLS SMTP port, usually 465");
  }
  const socket = connect({ hostname: env.SMTP_HOST, port }, { secureTransport: "on" });
  void socket.closed?.catch(() => {});
  const reader = socket.readable.getReader();
  const writer = socket.writable.getWriter();
  const decoder = new TextDecoder();
  let timer;
  let buffer = "";

  async function readLine() {
    while (!buffer.includes("\n")) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error("SMTP server closed the connection");
      buffer += decoder.decode(chunk.value, { stream: true });
      if (buffer.length > 32768) throw new Error("SMTP response too large");
    }
    const end = buffer.indexOf("\n");
    const line = buffer.slice(0, end).replace(/\r$/, "");
    buffer = buffer.slice(end + 1);
    return line;
  }

  async function expect(stage, allowed) {
    for (let lines = 0; lines < 100; lines++) {
      const line = await readLine();
      const reply = /^(\d{3})([ -])/.exec(line);
      if (!reply) throw new Error("Invalid SMTP response during " + stage);
      if (reply[2] === "-") continue;
      const status = Number(reply[1]);
      if (!allowed.includes(status)) throw new Error("SMTP " + stage + " failed with code " + status);
      return status;
    }
    throw new Error("Too many SMTP response lines");
  }

  async function command(text, stage, allowed) {
    await writer.write(encoder.encode(text + "\r\n"));
    return expect(stage, allowed);
  }

  async function deliver() {
    await expect("greeting", [220]);
    await command("EHLO monitor.local", "greeting", [250]);
    const auth = base64("\0" + env.SMTP_USER + "\0" + env.SMTP_PASSWORD);
    const authStatus = await command("AUTH PLAIN " + auth, "authentication", [235, 334]);
    if (authStatus === 334) await command(auth, "authentication", [235]);
    await command("MAIL FROM:<" + message.from + ">", "sender", [250]);
    await command("RCPT TO:<" + message.to + ">", "recipient", [250, 251]);
    await command("DATA", "body setup", [354]);
    await writer.write(encoder.encode(message.data));
    await expect("delivery", [250]);
  }

  try {
    await Promise.race([
      deliver(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("SMTP connection timed out")), 12_000);
      })
    ]);
  } finally {
    clearTimeout(timer);
    void socket.close().catch(() => {});
  }
}

