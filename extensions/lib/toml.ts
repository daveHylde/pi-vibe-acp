/**
 * Just enough TOML to find and edit tables in a user's config in place.
 *
 * Rewriting the file through a parser would drop comments and need a
 * dependency; matching lines with a regex misreads multi-line strings and
 * arrays. This splits the document into top-level statements and leaves every
 * byte it does not edit alone.
 */
export interface TomlStatement {
  /** Offset just past the statement, including its newline. */
  end: number;
  start: number;
  /** Table header path, for `[a.b]` and `[[a.b]]`. */
  header?: { path: string[]; array: boolean };
  /** Key path and raw value, for `a.b = value`. */
  entry?: { path: string[]; value: string };
}

/** Split a TOML document into its headers and key/value statements. */
export function scanToml(text: string): TomlStatement[] {
  const statements: TomlStatement[] = [];
  let start = 0;
  while (start < text.length) {
    const end = statementEnd(text, start);
    statements.push({ start, end, ...parseStatement(text.slice(start, end)) });
    start = end;
  }
  return statements;
}

/** The end of the statement at `start`: a newline outside strings and brackets. */
function statementEnd(text: string, start: number): number {
  let depth = 0;
  let index = start;
  while (index < text.length) {
    const char = text[index]!;
    if (char === "\n" && depth <= 0) return index + 1;
    if (char === "#") {
      const newline = text.indexOf("\n", index);
      if (newline === -1) return text.length;
      index = newline;
      continue;
    }
    if (char === '"' || char === "'") {
      index = stringEnd(text, index);
      continue;
    }
    if (char === "[" || char === "{") depth += 1;
    if (char === "]" || char === "}") depth -= 1;
    index += 1;
  }
  return text.length;
}

/** The offset just past the string that opens at `start`. */
function stringEnd(text: string, start: number): number {
  const quote = text[start]!;
  const multiline = text.startsWith(quote.repeat(3), start);
  const close = multiline ? quote.repeat(3) : quote;
  let index = start + close.length;
  while (index < text.length) {
    if (quote === '"' && text[index] === "\\") {
      index += 2;
      continue;
    }
    if (!multiline && text[index] === "\n") return index;
    if (text.startsWith(close, index)) {
      index += close.length;
      // A multi-line string may end in up to two quotes of its own.
      while (multiline && text[index] === quote) index += 1;
      return index;
    }
    index += 1;
  }
  return text.length;
}

const KEY_PART = /^\s*(?:"((?:[^"\\\n]|\\.)*)"|'([^'\n]*)'|([A-Za-z0-9_-]+))\s*/;

function parseStatement(raw: string): Pick<TomlStatement, "header" | "entry"> {
  const text = raw.replace(/^\uFEFF/, "").trimStart();
  const open = text.startsWith("[[") ? "[[" : text.startsWith("[") ? "[" : "";
  const key = parseKeyPath(text.slice(open.length));
  if (!key) return {};
  if (open) {
    return key.rest.startsWith("]".repeat(open.length))
      ? { header: { path: key.path, array: open === "[[" } }
      : {};
  }
  return key.rest.startsWith("=") ? { entry: { path: key.path, value: key.rest.slice(1).trim() } } : {};
}

function parseKeyPath(text: string): { path: string[]; rest: string } | undefined {
  const path: string[] = [];
  let rest = text;
  for (;;) {
    const match = KEY_PART.exec(rest);
    if (!match) return undefined;
    path.push(match[1] !== undefined ? unescapeBasic(match[1]) : (match[2] ?? match[3]!));
    rest = rest.slice(match[0].length);
    if (!rest.startsWith(".")) return { path, rest };
    rest = rest.slice(1);
  }
}

/** A single-line TOML string value, or `undefined` for any other value. */
export function tomlString(value: string): string | undefined {
  if (value.startsWith('"""') || value.startsWith("'''")) return undefined;
  const match = /^(?:"((?:[^"\\\n]|\\.)*)"|'([^'\n]*)')/.exec(value);
  if (!match) return undefined;
  return match[1] !== undefined ? unescapeBasic(match[1]) : match[2];
}

function unescapeBasic(body: string): string {
  try {
    return JSON.parse(`"${body}"`) as string;
  } catch {
    // `\UXXXXXXXX` and `\e` are TOML-only; such a name just does not match.
    return body;
  }
}
