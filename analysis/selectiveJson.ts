import fs from "node:fs";

export class SelectiveJsonError extends Error {}

const BYTE = {
  bracketClose: 0x5d,
  bracketOpen: 0x5b,
  braceClose: 0x7d,
  braceOpen: 0x7b,
  colon: 0x3a,
  comma: 0x2c,
  quote: 0x22,
  reverseSolidus: 0x5c,
} as const;

class ByteStream {
  private readonly buffer = Buffer.allocUnsafe(64 * 1024);
  private bufferedByte: number | null | undefined;
  private length = 0;
  private offset = 0;

  constructor(private readonly descriptor: number) {}

  peek(): number | null {
    if (this.bufferedByte === undefined) {
      this.bufferedByte = this.read();
    }
    return this.bufferedByte;
  }

  take(): number | null {
    const value = this.peek();
    this.bufferedByte = undefined;
    return value;
  }

  skipWhitespace(): void {
    while (this.peek() !== null && isWhitespace(this.peek()!)) {
      this.take();
    }
  }

  expect(expected: number): void {
    this.skipWhitespace();
    const actual = this.take();
    if (actual !== expected) {
      throw new SelectiveJsonError(
        `Expected ${displayByte(expected)}, found ${displayByte(actual)}`,
      );
    }
  }

  consumeUtf8Bom(): void {
    if (this.peek() !== 0xef) return;
    this.take();
    if (this.take() !== 0xbb || this.take() !== 0xbf) {
      throw new SelectiveJsonError("Input begins with an invalid UTF-8 BOM");
    }
  }

  private read(): number | null {
    if (this.offset === this.length) {
      this.length = fs.readSync(
        this.descriptor,
        this.buffer,
        0,
        this.buffer.length,
        null,
      );
      this.offset = 0;
      if (this.length === 0) return null;
    }
    return this.buffer[this.offset++];
  }
}

function isWhitespace(byte: number): boolean {
  return byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d;
}

function displayByte(byte: number | null): string {
  return byte === null
    ? "end of file"
    : JSON.stringify(String.fromCharCode(byte));
}

function consumeString(stream: ByteStream, capture: boolean): Buffer | null {
  if (stream.take() !== BYTE.quote) {
    throw new SelectiveJsonError("Expected a JSON string");
  }
  const bytes: number[] | null = capture ? [BYTE.quote] : null;
  let escaped = false;
  while (true) {
    const byte = stream.take();
    if (byte === null) {
      throw new SelectiveJsonError("Unterminated JSON string");
    }
    bytes?.push(byte);
    if (escaped) {
      if (byte === 0x75) {
        for (let index = 0; index < 4; index += 1) {
          const hex = stream.take();
          if (
            hex === null ||
            !(
              (hex >= 0x30 && hex <= 0x39) ||
              (hex >= 0x41 && hex <= 0x46) ||
              (hex >= 0x61 && hex <= 0x66)
            )
          ) {
            throw new SelectiveJsonError(
              "Invalid Unicode escape in JSON string",
            );
          }
          bytes?.push(hex);
        }
      } else if (
        ![0x22, 0x5c, 0x2f, 0x62, 0x66, 0x6e, 0x72, 0x74].includes(byte)
      ) {
        throw new SelectiveJsonError("Invalid escape in JSON string");
      }
      escaped = false;
    } else if (byte === BYTE.reverseSolidus) {
      escaped = true;
    } else if (byte === BYTE.quote) {
      return bytes === null ? null : Buffer.from(bytes);
    } else if (byte < 0x20) {
      throw new SelectiveJsonError(
        "Unescaped control character in JSON string",
      );
    }
  }
}

function consumeCompound(stream: ByteStream, capture: boolean): Buffer | null {
  const opening = stream.take();
  if (opening !== BYTE.bracketOpen && opening !== BYTE.braceOpen) {
    throw new SelectiveJsonError("Expected a JSON array or object");
  }
  const bytes: number[] | null = capture ? [opening] : null;
  const stack: number[] = [opening];
  let inString = false;
  let escaped = false;

  while (stack.length > 0) {
    const byte = stream.take();
    if (byte === null) {
      throw new SelectiveJsonError("Unterminated compound JSON value");
    }
    bytes?.push(byte);

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (byte === BYTE.reverseSolidus) {
        escaped = true;
      } else if (byte === BYTE.quote) {
        inString = false;
      }
      continue;
    }

    if (byte === BYTE.quote) {
      inString = true;
    } else if (byte === BYTE.bracketOpen || byte === BYTE.braceOpen) {
      stack.push(byte);
    } else if (byte === BYTE.bracketClose || byte === BYTE.braceClose) {
      const expected =
        byte === BYTE.bracketClose ? BYTE.bracketOpen : BYTE.braceOpen;
      if (stack.at(-1) !== expected) {
        throw new SelectiveJsonError("Mismatched JSON delimiter");
      }
      stack.pop();
    }
  }
  return bytes === null ? null : Buffer.from(bytes);
}

function consumePrimitive(stream: ByteStream, capture: boolean): Buffer | null {
  if (!capture) {
    skipPrimitive(stream);
    return null;
  }
  const bytes: number[] | null = capture ? [] : null;
  while (true) {
    const byte = stream.peek();
    if (
      byte === null ||
      byte === BYTE.comma ||
      byte === BYTE.bracketClose ||
      byte === BYTE.braceClose
    ) {
      break;
    }
    const consumed = stream.take()!;
    bytes?.push(consumed);
  }
  if (bytes === null) return null;
  const value = Buffer.from(bytes).toString("utf8").trim();
  if (value.length === 0) throw new SelectiveJsonError("Empty JSON value");
  return Buffer.from(value, "utf8");
}

function takeExpected(stream: ByteStream, expected: string): void {
  for (const character of expected) {
    if (stream.take() !== character.charCodeAt(0)) {
      throw new SelectiveJsonError("Invalid skipped JSON literal");
    }
  }
}

function takeDigits(stream: ByteStream, required: boolean): void {
  let count = 0;
  while (
    stream.peek() !== null &&
    stream.peek()! >= 0x30 &&
    stream.peek()! <= 0x39
  ) {
    stream.take();
    count += 1;
  }
  if (required && count === 0) {
    throw new SelectiveJsonError("Invalid skipped JSON number");
  }
}

function skipPrimitive(stream: ByteStream): void {
  const first = stream.peek();
  if (first === 0x74) {
    takeExpected(stream, "true");
  } else if (first === 0x66) {
    takeExpected(stream, "false");
  } else if (first === 0x6e) {
    takeExpected(stream, "null");
  } else {
    if (stream.peek() === 0x2d) stream.take();
    if (stream.peek() === 0x30) {
      stream.take();
      if (
        stream.peek() !== null &&
        stream.peek()! >= 0x30 &&
        stream.peek()! <= 0x39
      ) {
        throw new SelectiveJsonError("Skipped JSON number has a leading zero");
      }
    } else {
      const digit = stream.peek();
      if (digit === null || digit < 0x31 || digit > 0x39) {
        throw new SelectiveJsonError("Invalid skipped JSON primitive");
      }
      takeDigits(stream, true);
    }
    if (stream.peek() === 0x2e) {
      stream.take();
      takeDigits(stream, true);
    }
    if (stream.peek() === 0x65 || stream.peek() === 0x45) {
      stream.take();
      if (stream.peek() === 0x2b || stream.peek() === 0x2d) stream.take();
      takeDigits(stream, true);
    }
  }
  stream.skipWhitespace();
  const delimiter = stream.peek();
  if (
    delimiter !== null &&
    delimiter !== BYTE.comma &&
    delimiter !== BYTE.bracketClose &&
    delimiter !== BYTE.braceClose
  ) {
    throw new SelectiveJsonError(
      "Invalid content after skipped JSON primitive",
    );
  }
}

function consumeValue(stream: ByteStream, capture: boolean): Buffer | null {
  stream.skipWhitespace();
  const first = stream.peek();
  if (first === null) {
    throw new SelectiveJsonError("Unexpected end of file in JSON value");
  }
  if (first === BYTE.quote) return consumeString(stream, capture);
  if (first === BYTE.bracketOpen || first === BYTE.braceOpen) {
    return consumeCompound(stream, capture);
  }
  return consumePrimitive(stream, capture);
}

function skipJsonObject(
  stream: ByteStream,
  encounteredKeys?: Set<string>,
): void {
  stream.expect(BYTE.braceOpen);
  stream.skipWhitespace();
  if (stream.peek() === BYTE.braceClose) {
    stream.take();
    return;
  }
  while (true) {
    stream.skipWhitespace();
    const key = parseCaptured(consumeString(stream, true)!, "JSON object key");
    if (typeof key !== "string") {
      throw new SelectiveJsonError("JSON object key is not text");
    }
    encounteredKeys?.add(key);
    stream.expect(BYTE.colon);
    skipJsonValue(stream, encounteredKeys);
    stream.skipWhitespace();
    const delimiter = stream.take();
    if (delimiter === BYTE.braceClose) return;
    if (delimiter !== BYTE.comma) {
      throw new SelectiveJsonError(
        `Expected ',' or '}' in object, found ${displayByte(delimiter)}`,
      );
    }
  }
}

function skipJsonArray(
  stream: ByteStream,
  encounteredKeys?: Set<string>,
): void {
  stream.expect(BYTE.bracketOpen);
  stream.skipWhitespace();
  if (stream.peek() === BYTE.bracketClose) {
    stream.take();
    return;
  }
  while (true) {
    skipJsonValue(stream, encounteredKeys);
    stream.skipWhitespace();
    const delimiter = stream.take();
    if (delimiter === BYTE.bracketClose) return;
    if (delimiter !== BYTE.comma) {
      throw new SelectiveJsonError(
        `Expected ',' or ']' in array, found ${displayByte(delimiter)}`,
      );
    }
  }
}

function skipJsonValue(
  stream: ByteStream,
  encounteredKeys?: Set<string>,
): void {
  stream.skipWhitespace();
  const first = stream.peek();
  if (first === BYTE.quote) {
    consumeString(stream, false);
  } else if (first === BYTE.braceOpen) {
    skipJsonObject(stream, encounteredKeys);
  } else if (first === BYTE.bracketOpen) {
    skipJsonArray(stream, encounteredKeys);
  } else {
    skipPrimitive(stream);
  }
}

function parseCaptured(buffer: Buffer, context: string): unknown {
  try {
    return JSON.parse(buffer.toString("utf8"));
  } catch (error) {
    throw new SelectiveJsonError(`${context} contains invalid JSON`, {
      cause: error,
    });
  }
}

function readObject(
  stream: ByteStream,
  selectedFields: ReadonlySet<string>,
  encounteredKeys?: Set<string>,
): Record<string, unknown> {
  stream.expect(BYTE.braceOpen);
  const result: Record<string, unknown> = {};
  stream.skipWhitespace();
  if (stream.peek() === BYTE.braceClose) {
    stream.take();
    return result;
  }

  while (true) {
    stream.skipWhitespace();
    const rawKey = consumeString(stream, true);
    const key = parseCaptured(rawKey!, "JSON object key");
    if (typeof key !== "string") {
      throw new SelectiveJsonError("JSON object key is not text");
    }
    encounteredKeys?.add(key);
    stream.expect(BYTE.colon);
    if (selectedFields.has(key)) {
      if (Object.hasOwn(result, key)) {
        throw new SelectiveJsonError(`Duplicate selected field ${key}`);
      }
      result[key] = parseCaptured(consumeValue(stream, true)!, `Field ${key}`);
    } else {
      // Unselected values are scanned for their boundary, never decoded or retained.
      skipJsonValue(stream, encounteredKeys);
    }

    stream.skipWhitespace();
    const delimiter = stream.take();
    if (delimiter === BYTE.braceClose) return result;
    if (delimiter !== BYTE.comma) {
      throw new SelectiveJsonError(
        `Expected ',' or '}' in object, found ${displayByte(delimiter)}`,
      );
    }
  }
}

export function* readSelectedJsonObjects(
  path: string,
  selectedFields: ReadonlySet<string>,
): Generator<Record<string, unknown>> {
  const descriptor = fs.openSync(path, "r");
  try {
    const stream = new ByteStream(descriptor);
    stream.consumeUtf8Bom();
    stream.expect(BYTE.bracketOpen);
    stream.skipWhitespace();
    if (stream.peek() === BYTE.bracketClose) {
      stream.take();
      stream.skipWhitespace();
      if (stream.take() !== null) {
        throw new SelectiveJsonError(
          "Unexpected content after top-level JSON array",
        );
      }
      return;
    }

    while (true) {
      yield readObject(stream, selectedFields);
      stream.skipWhitespace();
      const delimiter = stream.take();
      if (delimiter === BYTE.bracketClose) break;
      if (delimiter !== BYTE.comma) {
        throw new SelectiveJsonError(
          `Expected ',' or ']' in array, found ${displayByte(delimiter)}`,
        );
      }
    }
    stream.skipWhitespace();
    if (stream.take() !== null) {
      throw new SelectiveJsonError(
        "Unexpected content after top-level JSON array",
      );
    }
  } finally {
    fs.closeSync(descriptor);
  }
}

export function readJsonObjectKeys(path: string): Set<string> {
  const descriptor = fs.openSync(path, "r");
  const keys = new Set<string>();
  try {
    const stream = new ByteStream(descriptor);
    stream.consumeUtf8Bom();
    stream.expect(BYTE.bracketOpen);
    stream.skipWhitespace();
    if (stream.peek() === BYTE.bracketClose) {
      stream.take();
    } else {
      while (true) {
        readObject(stream, new Set(), keys);
        stream.skipWhitespace();
        const delimiter = stream.take();
        if (delimiter === BYTE.bracketClose) break;
        if (delimiter !== BYTE.comma) {
          throw new SelectiveJsonError(
            `Expected ',' or ']' in array, found ${displayByte(delimiter)}`,
          );
        }
      }
    }
    stream.skipWhitespace();
    if (stream.take() !== null) {
      throw new SelectiveJsonError(
        "Unexpected content after top-level JSON array",
      );
    }
    return keys;
  } finally {
    fs.closeSync(descriptor);
  }
}
