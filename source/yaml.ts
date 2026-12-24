/**
 * Keel document parser: strict JSON and a deliberately restricted YAML block subset.
 * No parser tags, anchors, aliases, merge keys, document directives, multiline scalars
 * or implicit YAML-specific type conversions. All parsed values are plain data.
 */
const MAX_BYTES = 1024 * 1024;
const MAX_DEPTH = 32;
const MAX_NODES = 20000;
const MAX_ITEMS = 10000;
const MAX_LINES = 20000;
const MAX_KEY = 256;
const RESERVED = new Set(['__proto__', 'prototype', 'constructor', '<<']);
const NUMBER = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/;

function invalid(reason: string): never {
  // Error messages never include document content.
  throw new Error('Invalid Keel YAML/JSON: ' + reason);
}
class Budget {
  nodes = 0;
  count(depth: number): void {
    if (depth > MAX_DEPTH) invalid('nesting limit exceeded');
    if (++this.nodes > MAX_NODES) invalid('data node limit exceeded');
  }
}
type Obj = Record<string, unknown>;
function keyCheck(key: string): void {
  if (!key || key.length > MAX_KEY || RESERVED.has(key) || /[\x00-\x1f\x7f]/.test(key))
    invalid('invalid or reserved mapping key');
}
function assign(obj: Obj, key: string, value: unknown): void {
  keyCheck(key);
  if (Object.hasOwn(obj, key)) invalid('duplicate mapping key');
  // Bound map property counts without scanning the object each time. The shared
  // node budget also bounds aggregate keys across all maps.
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true });
}
function numberValue(token: string): number {
  const v = Number(token);
  if (!Number.isFinite(v) || Number.isInteger(v) && !Number.isSafeInteger(v))
    invalid('number must be finite and integers must be safe');
  return v;
}

/** Strict JSON parser with bounded recursion and duplicate-key checks, including flow JSON. */
class JsonReader {
  i = 0;
  readonly text: string;
  readonly budget: Budget;
  constructor(text: string, budget: Budget) {
    this.text = text;
    this.budget = budget;
  }
  ws(): void { while (this.i < this.text.length && /[ \t\n\r]/.test(this.text[this.i])) this.i++; }
  char(): string { return this.text[this.i] ?? ''; }
  string(): string {
    if (this.char() !== '"') invalid('expected quoted JSON string');
    const start = this.i++;
    while (this.i < this.text.length) {
      const c = this.text[this.i++];
      if (c === '"') {
        try { return JSON.parse(this.text.slice(start, this.i)); }
        catch { invalid('invalid quoted string'); }
      }
      if (c === '\\') {
        if (this.i >= this.text.length) invalid('unterminated quoted string');
        this.i++;
      } else if (c.charCodeAt(0) < 32) invalid('control character in quoted string');
    }
    invalid('unterminated quoted string');
  }
  value(depth: number): unknown {
    this.ws();
    this.budget.count(depth);
    const c = this.char();
    if (c === '"') return this.string();
    if (c === '{') {
      this.i++; this.ws();
      const obj: Obj = {};
      if (this.char() === '}') { this.i++; return obj; }
      let count = 0;
      for (;;) {
        if (++count > MAX_ITEMS) invalid('mapping size limit exceeded');
        this.ws();
        const key = this.string();
        this.ws();
        if (this.char() !== ':') invalid('expected mapping separator');
        this.i++;
        assign(obj, key, this.value(depth + 1));
        this.ws();
        if (this.char() === '}') { this.i++; return obj; }
        if (this.char() !== ',') invalid('expected mapping delimiter');
        this.i++;
      }
    }
    if (c === '[') {
      this.i++; this.ws();
      const result: unknown[] = [];
      if (this.char() === ']') { this.i++; return result; }
      for (;;) {
        if (result.length >= MAX_ITEMS) invalid('sequence size limit exceeded');
        result.push(this.value(depth + 1));
        this.ws();
        if (this.char() === ']') { this.i++; return result; }
        if (this.char() !== ',') invalid('expected sequence delimiter');
        this.i++;
      }
    }
    if (c === '' || !/[tfn0-9-]/.test(c)) invalid('expected JSON value');
    const start = this.i;
    while (this.i < this.text.length && !/[ \t\n\r,}\]]/.test(this.char())) this.i++;
    const token = this.text.slice(start, this.i);
    if (token === 'true') return true;
    if (token === 'false') return false;
    if (token === 'null') return null;
    if (NUMBER.test(token)) return numberValue(token);
    invalid('invalid JSON literal');
  }
  parse(depth = 0): unknown {
    const v = this.value(depth);
    this.ws();
    if (this.i !== this.text.length) invalid('trailing content');
    return v;
  }
}
type Line = { indent: number; text: string };
function startsQuoted(text: string, i: number): boolean {
  // Quotes can open at the start of a plain token or after a flow delimiter.
  // Ordinary apostrophes inside plain tokens are data, not quote introducers.
  if (i === 0) return true;
  let j = i - 1;
  while (j >= 0 && text[j] === ' ') j--;
  return j < 0 || /[:\-[{,]/.test(text[j]);
}
function stripComment(text: string): string {
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote === '"') {
      if (c === '\\') i++;
      else if (c === '"') quote = '';
      continue;
    }
    if (quote === "'") {
      if (c === "'" && text[i + 1] === "'") i++;
      else if (c === "'") quote = '';
      continue;
    }
    if ((c === '"' || c === "'") && startsQuoted(text, i)) quote = c;
    else if (c === '#' && (i === 0 || text[i - 1] === ' ')) return text.slice(0, i).trimEnd();
  }
  if (quote) invalid('unterminated quoted string');
  return text.trimEnd();
}
function separator(text: string): number {
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote === '"') {
      if (c === '\\') i++;
      else if (c === '"') quote = '';
    } else if (quote === "'") {
      if (c === "'" && text[i + 1] === "'") i++;
      else if (c === "'") quote = '';
    } else if ((c === '"' || c === "'") && startsQuoted(text, i)) quote = c;
    else if (c === ':' && (i === text.length - 1 || text[i + 1] === ' ')) return i;
  }
  return -1;
}
function quoteString(token: string): string {
  if (token.startsWith('"')) {
    const parser = new JsonReader(token, new Budget());
    const result = parser.parse();
    if (typeof result !== 'string') invalid('expected quoted string');
    return result;
  }
  if (token.startsWith("'")) {
    if (!/^'(?:[^']|'')*'$/.test(token)) invalid('invalid single-quoted string');
    return token.slice(1, -1).replace(/''/g, "'");
  }
  invalid('expected quoted string');
}
function mapKey(token: string): string {
  const key = token[0] === '"' || token[0] === "'" ? quoteString(token) :
    /^[A-Za-z_][A-Za-z0-9_.-]*$/.test(token) ? token : invalid('mapping key must be an identifier or quoted string');
  keyCheck(key);
  return key;
}
function plainValue(token: string): unknown {
  if (!token) invalid('empty value; use explicit null');
  // Reserved YAML syntax is rejected rather than interpreted.
  if ("!&*%@`|>[]{},".includes(token[0]) || /^\?($| )|^-(?:$| )/.test(token) ||
      token === '---' || token === '...' || /(?:^| )[!&*][A-Za-z0-9_-]/.test(token) ||
      separator(token) >= 0) invalid('unsupported YAML syntax');
  if (token === 'true') return true;
  if (token === 'false') return false;
  if (token === 'null') return null;
  if (NUMBER.test(token)) return numberValue(token);
  return token; // Dates, yes/no, on/off, octal and other YAML-specific forms stay strings.
}
function flowSequence(token: string, depth: number, budget: Budget): unknown[] {
  const prior = budget.nodes;
  try { return new JsonReader(token, budget).parse(depth) as unknown[]; }
  catch {
    budget.nodes = prior;
    // Useful common flat YAML lists, e.g. [web, api]. A failed strict JSON
    // array cannot become a nested YAML structure or malformed object.
    if (!token.startsWith('[') || !token.endsWith(']') || /[\x00-\x1f\x7f]/.test(token))
      invalid('flow sequences must be strict JSON or flat YAML scalars');
    const body = token.slice(1, -1);
    const list: unknown[] = [];
    budget.count(depth);
    if (!body.trim()) return list;
    let start = 0;
    let quote = '';
    for (let i = 0; i <= body.length; i++) {
      const ch = body[i];
      if (i === body.length) {
        if (quote) invalid('unterminated quoted string');
      } else if (quote === '"') {
        if (ch === '\\') { if (i + 1 >= body.length) invalid('unterminated quoted string'); i++; }
        else if (ch === '"') quote = '';
        continue;
      } else if (quote === "'") {
        if (ch === "'" && body[i + 1] === "'") i++;
        else if (ch === "'") quote = '';
        continue;
      } else if ((ch === '"' || ch === "'") && startsQuoted(body, i)) {
        quote = ch;
        continue;
      } else if ('[]{}'.includes(ch)) invalid('nested YAML flow collections must use strict JSON');
      else if (ch === '#' && (i === 0 || body[i - 1] === ' ')) invalid('comments in root flow sequences are unsupported');
      if (i !== body.length && ch !== ',') continue;
      const item = body.slice(start, i).trim();
      if (!item || list.length >= MAX_ITEMS) invalid('empty or excessive flow sequence item');
      list.push(scalar(item, depth + 1, budget));
      start = i + 1;
    }
    return list;
  }
}
function scalar(token: string, depth: number, budget: Budget): unknown {
  if (token[0] === '[') return flowSequence(token, depth, budget);
  if (token[0] === '{' || token[0] === '"')
    return new JsonReader(token, budget).parse(depth);
  budget.count(depth);
  if (token[0] === "'") return quoteString(token);
  return plainValue(token);
}
const isSequence = (text: string) => text === '-' || text.startsWith('- ');
class BlockReader {
  i = 0;
  readonly lines: Line[];
  readonly budget = new Budget();
  constructor(lines: Line[]) { this.lines = lines; }
  next(): Line | undefined { return this.lines[this.i]; }
  block(indent: number, depth: number): unknown {
    if (depth > MAX_DEPTH) invalid('nesting limit exceeded');
    const first = this.next();
    if (!first || first.indent !== indent) invalid('invalid indentation');
    if (isSequence(first.text)) return this.sequence(indent, depth);
    if (separator(first.text) >= 0 && !/^[\[{]/.test(first.text)) return this.mapping(indent, depth);
    this.i++;
    return scalar(first.text, depth, this.budget);
  }
  nested(indent: number, depth: number): unknown {
    const next = this.next();
    if (!next || next.indent <= indent)
      invalid('missing nested value; use explicit null, [] or {}');
    return this.block(next.indent, depth);
  }
  entry(obj: Obj, line: Line, depth: number): void {
    const sep = separator(line.text);
    if (sep <= 0 || isSequence(line.text)) invalid('expected mapping entry');
    const key = mapKey(line.text.slice(0, sep).trimEnd());
    if (Object.hasOwn(obj, key)) invalid('duplicate mapping key');
    const value = line.text.slice(sep + 1).trimStart();
    assign(obj, key, value ? scalar(value, depth + 1, this.budget) : this.nested(line.indent, depth + 1));
  }
  mapping(indent: number, depth: number, first?: Line): Obj {
    this.budget.count(depth);
    const obj: Obj = {};
    let count = 0;
    if (first) { this.entry(obj, first, depth); count++; }
    for (;;) {
      const line = this.next();
      if (!line || line.indent < indent) return obj;
      if (line.indent !== indent || isSequence(line.text)) invalid('unexpected indentation or mixed collection');
      if (++count > MAX_ITEMS) invalid('mapping size limit exceeded');
      this.i++;
      this.entry(obj, line, depth);
    }
  }
  sequence(indent: number, depth: number): unknown[] {
    this.budget.count(depth);
    const list: unknown[] = [];
    for (;;) {
      const line = this.next();
      if (!line || line.indent < indent) return list;
      if (line.indent !== indent || !isSequence(line.text)) invalid('unexpected indentation or mixed collection');
      if (list.length >= MAX_ITEMS) invalid('sequence size limit exceeded');
      this.i++;
      const value = line.text.slice(1).trimStart();
      if (!value) list.push(this.nested(indent, depth + 1));
      else if (separator(value) >= 0 && !/^[\[{]/.test(value)) {
        // Compact mapping syntax: "- id: first", with continuations aligned
        // with the first key (the actual indentation after the sequence dash).
        const keyIndent = indent + line.text.length - value.length;
        list.push(this.mapping(keyIndent, depth + 1, { indent: keyIndent, text: value }));
      } else list.push(scalar(value, depth + 1, this.budget));
    }
  }
  parse(): unknown {
    if (!this.lines.length) invalid('empty document');
    if (this.lines[0].indent !== 0) invalid('root must start at column 1');
    const output = this.block(0, 0);
    if (this.i !== this.lines.length) invalid('trailing content');
    return output;
  }
}

/**
 * Parse plain Keel data. JSON objects/arrays and ordinary indentation-based
 * mappings/sequences are accepted. Flow collections use strict JSON, with an additional flat YAML scalar-list
 * form (e.g. [web, api]); quoted strings support JSON double quotes and YAML single quotes.
 */
export function parseStrictJson(input: string): unknown {
  if (typeof input !== 'string' || Buffer.byteLength(input, 'utf8') > MAX_BYTES)
    invalid('document size limit exceeded');
  return new JsonReader(input, new Budget()).parse();
}
export function parseKeelData(input: string, options: { jsonOnly?: boolean } = {}): unknown {
  if (options.jsonOnly) return parseStrictJson(input);
  if (typeof input !== 'string' || Buffer.byteLength(input, 'utf8') > MAX_BYTES)
    invalid('document size limit exceeded');
  // Strict JSON is handled independently so formatted JSON remains compatible.
  const trimmed = input.trim();
  if (!trimmed) invalid('empty document');
  if (trimmed.startsWith('{')) {
    // Do not retry malformed mappings as YAML.
    return new JsonReader(input, new Budget()).parse();
  }
  if (trimmed.startsWith('[')) return flowSequence(trimmed, 0, new Budget());
  if (/[\x00-\x09\x0b\x0c\x0e-\x1f\x7f]|\r(?!\n)/.test(input))
    invalid('tabs or control characters are not allowed in block YAML');
  const rawLines = input.split(/\r?\n/);
  if (rawLines.length > MAX_LINES) invalid('line count limit exceeded');
  const lines: Line[] = [];
  for (const raw of rawLines) {
    const indent = /^ */.exec(raw)![0].length;
    if (indent > 256) invalid('indentation limit exceeded');
    const text = stripComment(raw.slice(indent));
    if (!text) continue;
    if (/^(?:---|\.\.\.)(?:$| )|^%/.test(text))
      invalid('multiple documents or directives are unsupported');
    lines.push({ indent, text });
  }
  return new BlockReader(lines).parse();
}
