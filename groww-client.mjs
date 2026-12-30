const origin = "https://api.groww.in";
const tokenUrl = origin + "/v1/token/api/access";
const tokenKey = "groww-read-session";
const reads = new Set([
  "/v1/holdings/user",
  "/v1/live-data/ltp",
  "/v1/live-data/ohlc",
  "/v1/live-data/quote",
  "/v1/historical/candles"
]);

export async function totp(secret, now = Date.now(), digits = 6) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const letters = secret.replace(/[\s=-]/g, "").toUpperCase();
  if (!/^[A-Z2-7]+$/.test(letters)) throw new Error("Invalid Groww TOTP secret format");
  const bytes = [];
  let bits = 0;
  let buffer = 0;
  for (const letter of letters) {
    buffer = (buffer << 5) | alphabet.indexOf(letter);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >>> bits) & 255);
    }
  }
  if (!bytes.length) throw new Error("Invalid Groww TOTP secret length");
  const counter = new DataView(new ArrayBuffer(8));
  counter.setBigUint64(0, BigInt(Math.floor(now / 30_000)));
  const key = await crypto.subtle.importKey("raw", new Uint8Array(bytes),
    { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const mac = new DataView(await crypto.subtle.sign("HMAC", key, counter));
  const offset = mac.getUint8(mac.byteLength - 1) & 15;
  const value = (mac.getUint32(offset) & 0x7fffffff) % (10 ** digits);
  return String(value).padStart(digits, "0");
}

async function request(url, init, label) {
  try {
    return await fetch(url, {
      ...init, signal: AbortSignal.timeout(8_000), redirect: "error"
    });
  } catch {
    throw new Error(label + " connection failed");
  }
}

async function readJson(response, label) {
  if (!response.ok) {
    const format = response.headers.get("content-type") || "";
    let reason = "";
    if (response.status === 403) {
      if (format.includes("application/json")) {
        try {
          const body = await response.json();
          if (/^[A-Z0-9_-]{2,24}$/.test(body?.error?.code || "")) reason = " (" + body.error.code + ")";
        } catch {}
      } else if (format.includes("text/html")) reason = " (HTML denial)";
    }
    const error = new Error(label + " HTTP " + response.status + reason);
    error.httpStatus = response.status;
    throw error;
  }
  try {
    return await response.json();
  } catch {
    throw new Error(label + " returned invalid JSON");
  }
}

export class Groww {
  constructor(env, storage, day) {
    this.manual = env.GROWW_ACCESS_TOKEN?.trim();
    this.totpKey = env.GROWW_TOTP_TOKEN?.trim();
    this.totpSecret = env.GROWW_TOTP_SECRET?.trim();
    this.storage = storage;
    this.day = day;
  }

  async #exchangeToken(rejected) {
    if (!this.totpKey || !this.totpSecret) {
      throw new Error("Set GROWW_TOTP_TOKEN and GROWW_TOTP_SECRET for automatic renewal");
    }
    const cached = await this.storage.get(tokenKey);
    if (cached?.day === this.day && cached.value && cached.value !== rejected) return cached.value;

    const response = await request(tokenUrl, {
      method: "POST",
      headers: { Authorization: "Bearer " + this.totpKey, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ key_type: "totp", totp: await totp(this.totpSecret) })
    }, "Groww token renewal");
    const result = await readJson(response, "Groww token renewal");
    if (typeof result.token !== "string" || !result.token.trim() || result.isActive === false) {
      throw new Error("Groww token renewal did not return an active access token");
    }
    const value = result.token.trim();
    await this.storage.put(tokenKey, { day: this.day, value });
    return value;
  }

  #token(rejected) {
    if (this.manual) return this.manual;
    if (!this.renewal) {
      this.renewal = this.#exchangeToken(rejected).finally(() => { this.renewal = undefined; });
    }
    return this.renewal;
  }

  async get(path, params) {
    if (!reads.has(path)) throw new Error("Unsupported Groww read endpoint");
    const url = new URL(path, origin);
    url.search = new URLSearchParams(params);
    const label = "Groww " + path;
    const read = token => request(url, {
      method: "GET",
      headers: { Authorization: "Bearer " + token, Accept: "application/json", "X-API-VERSION": "1.0" }
    }, label);

    const token = await this.#token();
    let response = await read(token);
    if (response.status === 401 && !this.manual) {
      await response.body?.cancel().catch(() => {});
      response = await read(await this.#token(token));
    } else if (response.status === 401) {
      throw new Error("Groww access token rejected. Replace the manual GROWW_ACCESS_TOKEN.");
    }
    const result = await readJson(response, label);
    if (result.status !== "SUCCESS" || result.payload == null) {
      throw new Error(label + " returned an unsuccessful response");
    }
    return result.payload;
  }
}

