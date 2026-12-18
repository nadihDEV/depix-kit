/** Minimal logger interface. Plug pino, console or anything else. */
export interface Logger {
  debug(msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
}

export const noopLogger: Logger = { debug() {}, info() {}, warn() {}, error() {} };

const SECRET_KEYS =
  /^(authorization|cookie|.*token.*|client_secret|clientsecret|secret|password|qrcopypaste)$/i;
const PII_KEYS =
  /^(pixkey|taxnumber|.*taxnumber|euid|payereuid|payername|endUserFullName|receivername|customermessage|name|depositaddress|depixaddress|depixsplitaddress|refundaddress)$/i;

/** Masks a CPF/CNPJ-like value keeping only a few middle digits, like the API does. */
export function maskTaxNumber(value: string): string {
  const d = value.replace(/\D/g, '');
  if (d.length === 11) return `***.${d.slice(3, 6)}.${d.slice(6, 9)}-**`;
  if (d.length === 14) return `**.***.${d.slice(5, 8)}/${d.slice(8, 12)}-**`;
  return '[REDACTED]';
}

function maskValue(key: string, value: unknown): unknown {
  if (typeof value !== 'string') return '[REDACTED]';
  if (/taxnumber/i.test(key)) return maskTaxNumber(value);
  if (/address$/i.test(key))
    return value.length > 12 ? `${value.slice(0, 6)}…${value.slice(-4)}` : '[REDACTED]';
  return '[REDACTED]';
}

/**
 * Deep-copies `value` replacing secrets and personal data. Applied to every
 * log line the SDK emits, so tokens, client secrets, Pix keys, CPF/CNPJ and
 * payer names never reach your logs.
 */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[DEPTH]';
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (SECRET_KEYS.test(k)) out[k] = '[REDACTED]';
      else if (PII_KEYS.test(k)) out[k] = maskValue(k, v);
      else out[k] = redact(v, depth + 1);
    }
    return out;
  }
  return value;
}

/** Wraps a logger so every `fields` object is redacted first. */
export function redactingLogger(inner: Logger): Logger {
  const wrap = (level: keyof Logger) => (msg: string, fields?: Record<string, unknown>) =>
    inner[level](
      msg,
      fields === undefined ? undefined : (redact(fields) as Record<string, unknown>),
    );
  return { debug: wrap('debug'), info: wrap('info'), warn: wrap('warn'), error: wrap('error') };
}
