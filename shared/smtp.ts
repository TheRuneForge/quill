// Minimal SMTP-klient byggd på Workers' cloudflare:sockets API.
// Stödjer STARTTLS (587) och direkt TLS (465), AUTH LOGIN.

import { connect } from "cloudflare:sockets";
import {
  sanitizeAttachmentFilename,
  validateContentType,
  validateMailboxAddress,
} from "./input-safety";
export { escapeHtml } from "./html";

export interface SmtpConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  fromAddress: string;
}

import { SmtpError, SmtpTransportError, UncertainDeliveryError } from "./smtp-failure";
export { SmtpError, SmtpTransportError };

interface SmtpResponse {
  code: number;
  text: string;
}
interface Connection {
  write: (line: string) => Promise<void>;
  read: () => Promise<SmtpResponse>;
  quit: () => Promise<void>;
}

async function openConnection(host: string, port: number): Promise<Connection> {
  const useDirectTls = port === 465;
  let socket = connect(
    { hostname: host, port },
    { secureTransport: useDirectTls ? "on" : "starttls", allowHalfOpen: false },
  );
  let writer = socket.writable.getWriter();
  let reader = socket.readable.getReader();
  const read = () => readSmtpResponse(reader);
  const write = (line: string) => writer.write(new TextEncoder().encode(line + "\r\n"));

  try {
    await expect(await read(), 220, "Servern svarade inte med 220 vid anslutning");
    await write("EHLO politikerkontakt.invalid");
    await expect(await read(), 250, "Servern accepterade inte EHLO");

    if (!useDirectTls) {
      await write("STARTTLS");
      await expect(await read(), 220, "STARTTLS nekades av servern");
      writer.releaseLock();
      reader.releaseLock();
      socket = await socket.startTls();
      writer = socket.writable.getWriter();
      reader = socket.readable.getReader();
      await write("EHLO politikerkontakt.invalid");
      await expect(await read(), 250, "Servern accepterade inte EHLO efter STARTTLS");
    }

    const quit = async () => {
      try {
        await write("QUIT");
      } catch {}
      try {
        writer.releaseLock();
      } catch {}
      try {
        reader.releaseLock();
      } catch {}
      try {
        await socket.close();
      } catch {}
    };
    return { write, read, quit };
  } catch (error) {
    try {
      writer.releaseLock();
    } catch {}
    try {
      reader.releaseLock();
    } catch {}
    try {
      await socket.close();
    } catch {}
    throw error;
  }
}

async function authenticate(conn: Connection, config: SmtpConfig): Promise<void> {
  await conn.write("AUTH LOGIN");
  await expect(await conn.read(), 334, "Servern accepterade inte AUTH LOGIN");
  await conn.write(utf8ToBase64(config.user));
  await expect(await conn.read(), 334, "Användarnamn accepterades inte");
  await conn.write(utf8ToBase64(config.password));
  const authResp = await conn.read();
  if (authResp.code !== 235)
    throw new SmtpError(`Inloggning misslyckades (${authResp.code}): ${authResp.text}`);
}

export interface MailAttachment {
  filename: string;
  contentType: string;
  bytes: ArrayBuffer;
}

export async function sendSmtpMail(
  config: SmtpConfig,
  opts: { to: string; subject?: string; html: string; attachments?: MailAttachment[] },
): Promise<void> {
  // Envelope-adresserna interpoleras i SMTP-kommandon. Validera dem före
  // anslutning så CR/LF och andra ogiltiga tecken aldrig kan nå protokollet.
  const from = validateMailboxAddress(config.fromAddress, "avsändaradress");
  const to = validateMailboxAddress(opts.to, "mottagaradress");
  const conn = await openConnection(config.host, config.port);
  try {
    await authenticate(conn, config);
    await conn.write(`MAIL FROM:<${from}>`);
    await expect(await conn.read(), 250, "MAIL FROM nekades");
    await conn.write(`RCPT TO:<${to}>`);
    const rcptResp = await conn.read();
    if (rcptResp.code !== 250 && rcptResp.code !== 251) {
      throw new SmtpError(`RCPT TO nekades (${rcptResp.code}): ${rcptResp.text}`);
    }
    await conn.write("DATA");
    await expect(await conn.read(), 354, "Servern accepterade inte DATA");
    const message = buildMimeMessage(from, to, opts.subject, opts.html, opts.attachments ?? []);
    const stuffed = message.replace(/\r?\n\./g, "\r\n..");
    // Härifrån kan servern ha tagit emot brevet även om svaret uteblir.
    let reply: SmtpResponse;
    try {
      await conn.write(`${stuffed}\r\n.`);
      reply = await conn.read();
    } catch {
      throw new UncertainDeliveryError();
    }
    await expect(reply, 250, "Mejlet accepterades inte av servern");
  } finally {
    await conn.quit();
  }
}

// base64 keeps non-ASCII text and very long lines safe through strict mail servers.
const htmlHeaders = ["Content-Type: text/html; charset=UTF-8", "Content-Transfer-Encoding: base64"];
const htmlBody = (html: string): string => wrapBase64(utf8ToBase64(html));

function buildMimeMessage(
  from: string,
  to: string,
  subject: string | undefined,
  html: string,
  attachments: MailAttachment[],
): string {
  const baseHeaders = [
    `From: ${from}`,
    `To: ${to}`,
    subject ? `Subject: ${encodeHeaderValue(subject)}` : null,
    "MIME-Version: 1.0",
  ].filter((line): line is string => line !== null);

  if (attachments.length === 0)
    return [...baseHeaders, ...htmlHeaders, "", htmlBody(html)].join("\r\n");

  const boundary = `----quill-${crypto.randomUUID()}`;
  const parts = [
    [...htmlHeaders, "", htmlBody(html)].join("\r\n"),
    ...attachments.map((attachment) => {
      const filename = sanitizeAttachmentFilename(attachment.filename);
      const contentType = validateContentType(attachment.contentType);
      return [
        `Content-Type: ${contentType}; name="${filename}"`,
        `Content-Disposition: attachment; filename="${filename}"`,
        "Content-Transfer-Encoding: base64",
        "",
        wrapBase64(bytesToBase64(attachment.bytes)),
      ].join("\r\n");
    }),
  ];
  const body = parts.map((part) => `--${boundary}\r\n${part}`).join("\r\n") + `\r\n--${boundary}--`;
  return [...baseHeaders, `Content-Type: multipart/mixed; boundary="${boundary}"`, "", body].join(
    "\r\n",
  );
}

// AUTH LOGIN credentials are sent as UTF-8 (btoa alone throws above Latin-1 and sends Latin-1 bytes).
export function utf8ToBase64(text: string): string {
  return bytesToBase64(new TextEncoder().encode(text));
}
function bytesToBase64(bytes: ArrayBuffer | Uint8Array): string {
  let binary = "";
  for (const byte of bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))
    binary += String.fromCharCode(byte);
  return btoa(binary);
}
function wrapBase64(base64: string): string {
  const lines: string[] = [];
  for (let i = 0; i < base64.length; i += 76) lines.push(base64.slice(i, i + 76));
  return lines.join("\r\n");
}

export async function testSmtpAuth(config: SmtpConfig): Promise<void> {
  validateMailboxAddress(config.fromAddress, "avsändaradress");
  const conn = await openConnection(config.host, config.port);
  try {
    await authenticate(conn, config);
  } finally {
    await conn.quit();
  }
}

async function readSmtpResponse(
  reader: ReadableStreamDefaultReader<Uint8Array>,
): Promise<SmtpResponse> {
  let buffer = "";
  const lines: string[] = [];
  let responseCode: number | null = null;
  let totalBytes = 0;
  const deadline = Date.now() + 15_000;
  const decoder = new TextDecoder();

  while (true) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) throw new SmtpTransportError("SMTP-servern svarade inte i tid");
    const chunk = await new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new SmtpTransportError("SMTP-servern svarade inte i tid")), remainingMs);
      reader.read().then(
        (result) => {
          clearTimeout(timer);
          resolve(result);
        },
        (error) => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
    if (chunk.done) throw new SmtpTransportError("Anslutningen stängdes oväntat");
    totalBytes += chunk.value.byteLength;
    buffer += decoder.decode(chunk.value, { stream: true });
    if (buffer.length > 65_536 || totalBytes > 65_536) throw new SmtpError("SMTP-serverns svar är för stort");

    let lineEnd = buffer.indexOf("\r\n");
    while (lineEnd !== -1) {
      const line = buffer.slice(0, lineEnd);
      buffer = buffer.slice(lineEnd + 2);
      if (!line) throw new SmtpError("SMTP-servern skickade en ogiltig svarrad");
      const match = line.match(/^(\d{3})([ -])/);
      if (!match) throw new SmtpError("SMTP-servern skickade ett ogiltigt svar");
      const code = Number(match[1]);
      if (responseCode === null) responseCode = code;
      else if (responseCode !== code)
        throw new SmtpError("SMTP-servern ändrade svarskod mitt i ett flerradssvar");
      lines.push(line);
      if (match[2] === " ") return { code, text: lines.join("\n") };
      lineEnd = buffer.indexOf("\r\n");
    }
  }
}

async function expect(
  resp: SmtpResponse,
  expectedCode: number,
  errorMessage: string,
): Promise<void> {
  if (resp.code !== expectedCode)
    throw new SmtpError(`${errorMessage} (fick ${resp.code}: ${resp.text})`);
}

export function encodeHeaderValue(value: string): string {
  if (/^[\x20-\x7e]*$/.test(value)) return value;
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `=?UTF-8?B?${btoa(binary)}?=`;
}
