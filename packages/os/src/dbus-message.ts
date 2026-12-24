export type DbusMessage = {
  type: number; // 1 method call, 2 method return, 3 error, 4 signal
  flags: number;
  serial: number;
  path?: string;
  interface?: string;
  member?: string;
  errorName?: string;
  replySerial?: number;
  destination?: string;
  sender?: string;
  signature?: string;
  body: unknown[];
};

export type Variant = { signature: string; value: unknown };

export class DbusError extends Error {
  override name = "DbusError";
  // Set if the stream can skip the bad message. The header, if it decoded.
  size?: number;
  headerSize?: number;
  header?: DbusMessage;
}

// Header field code is the index plus 1.
const FIELDS = [
  ["path", "o"],
  ["interface", "s"],
  ["member", "s"],
  ["errorName", "s"],
  ["replySerial", "u"],
  ["destination", "s"],
  ["sender", "s"],
  ["signature", "g"],
] as const;

// Far below the specification's 128 MiB: a byte array decodes to one element per
// byte, and the tray only receives small messages.
const MAX_MESSAGE = 2 ** 20;
// The specification's limit for all containers.
const MAX_DEPTH = 64;
// Nested structs make about 8 arrays per byte, so the size limit is not enough.
const MAX_CONTAINERS = 2 ** 16;

// Byte order, type, flags, version, body length, serial, header fields.
const HEADER = ["y", "y", "y", "y", "u", "u", "a(yv)"];

const alignment = (type: string) =>
  "ygv".includes(type) ? 1 : "({".includes(type) ? 8 : 4;

// Returns the index after the complete type that starts at `start`.
function typeEnd(signature: string, start: number): number {
  const code = signature[start];
  if (code === "a") return typeEnd(signature, start + 1);
  if (code === "(" || code === "{") {
    const close = code === "(" ? ")" : "}";
    let end = start + 1;
    while (signature[end] !== close) end = typeEnd(signature, end);
    if (end === start + 1) {
      throw new DbusError(`empty struct in signature "${signature}"`);
    }
    return end + 1;
  }
  if (code && "ybiusogv".includes(code)) return start + 1;
  throw new DbusError(`unknown type code in signature "${signature}"`);
}

function split(signature: string): string[] {
  const types: string[] = [];
  for (let start = 0, end = 0; start < signature.length; start = end) {
    end = typeEnd(signature, start);
    types.push(signature.slice(start, end));
  }
  return types;
}

function pad(out: number[], size: number): void {
  while (out.length % size) out.push(0);
}

function writeAll(out: number[], types: string[], values: unknown[]): void {
  if (types.length !== values.length) {
    throw new DbusError(
      `expected ${types.length} values, got ${values.length}`,
    );
  }
  for (const [i, type] of types.entries()) write(out, type, values[i]);
}

function write(out: number[], type: string, value: unknown): void {
  const code = type.charAt(0);
  pad(out, alignment(code));
  const put = (bytes: Iterable<number>) => {
    for (const byte of bytes) out.push(byte);
  };
  const uint32 = (n: number) => {
    const bytes = Buffer.alloc(4);
    bytes.writeUInt32LE(n);
    put(bytes);
  };
  if (code === "y") out.push(value as number);
  else if (code === "b") uint32(value ? 1 : 0);
  else if (code === "i") {
    const bytes = Buffer.alloc(4);
    bytes.writeInt32LE(value as number);
    put(bytes);
  } else if (code === "u") uint32(value as number);
  else if (code === "s" || code === "o" || code === "g") {
    const text = Buffer.from(value as string);
    if (code === "g") out.push(text.length);
    else uint32(text.length);
    put(text);
    out.push(0);
  } else if (code === "v") {
    const { signature, value: inner } = value as Variant;
    write(out, "g", signature);
    writeAll(out, split(signature), [inner]);
  } else if (code === "a") {
    const at = out.length;
    uint32(0);
    const element = type.slice(1);
    pad(out, alignment(element.charAt(0)));
    const start = out.length;
    for (const item of value as Iterable<unknown>) write(out, element, item);
    const length = Buffer.alloc(4);
    length.writeUInt32LE(out.length - start);
    for (const [i, byte] of length.entries()) out[at + i] = byte;
  } else writeAll(out, split(type.slice(1, -1)), value as unknown[]);
}

type Reader = {
  bytes: Buffer;
  at: number;
  little: boolean;
  depth: number;
  containers: number;
};

// Moves past `size` bytes and returns where they start.
function take(reader: Reader, size: number): number {
  const start = reader.at;
  reader.at += size;
  if (reader.at > reader.bytes.length) {
    throw new DbusError("value runs past the message");
  }
  return start;
}

function skipPad(reader: Reader, size: number): void {
  take(reader, (size - (reader.at % size)) % size);
}

function readAll(reader: Reader, types: string[]): unknown[] {
  return types.map((type) => read(reader, type));
}

function read(reader: Reader, type: string): unknown {
  const { bytes, little } = reader;
  const code = type.charAt(0);
  skipPad(reader, alignment(code));
  const uint32 = () => {
    const at = take(reader, 4);
    return little ? bytes.readUInt32LE(at) : bytes.readUInt32BE(at);
  };
  if (code === "y") return bytes.readUInt8(take(reader, 1));
  if (code === "u") return uint32();
  if (code === "i") return uint32() | 0;
  if (code === "b") {
    const value = uint32();
    if (value > 1) throw new DbusError(`boolean with value ${value}`);
    return value === 1;
  }
  if (code === "s" || code === "o" || code === "g") {
    const length = code === "g" ? bytes.readUInt8(take(reader, 1)) : uint32();
    const start = take(reader, length + 1);
    if (bytes[start + length] !== 0) throw new DbusError("string without NUL");
    return bytes.toString("utf8", start, start + length);
  }
  // Nesting comes from the sender, so bound the recursion.
  if (++reader.depth > MAX_DEPTH) {
    throw new DbusError("containers nested too deep");
  }
  if (++reader.containers > MAX_CONTAINERS) {
    throw new DbusError("too many containers");
  }
  const value = readContainer(reader, type);
  reader.depth--;
  return value;
}

// A variant, array, struct or dict entry. The caller has aligned the reader.
function readContainer(reader: Reader, type: string): unknown {
  const code = type.charAt(0);
  if (code === "v") {
    const signature = read(reader, "g") as string;
    const types = split(signature);
    if (types.length !== 1) {
      throw new DbusError("variant without exactly one type");
    }
    const [value] = readAll(reader, types);
    return { signature, value };
  }
  if (code === "a") {
    const length = read(reader, "u") as number;
    const element = type.slice(1);
    skipPad(reader, alignment(element.charAt(0)));
    const end = reader.at + length;
    const items: unknown[] = [];
    while (reader.at < end) items.push(read(reader, element));
    if (reader.at !== end) {
      throw new DbusError("array length does not match its items");
    }
    return items;
  }
  return readAll(reader, split(type.slice(1, -1)));
}

export type Decoded = { message: DbusMessage; size: number } | "need more";

export function decodeMessage(buffer: Buffer): Decoded {
  if (buffer.length === 0) return "need more";
  const little = buffer[0] === "l".charCodeAt(0);
  if (!little && buffer[0] !== "B".charCodeAt(0)) {
    throw new DbusError("bad endian byte");
  }
  if (buffer.length < 16) return "need more";
  const uint32 = (at: number) =>
    little ? buffer.readUInt32LE(at) : buffer.readUInt32BE(at);
  const fieldsLength = uint32(12);
  const headerSize = Math.ceil((16 + fieldsLength) / 8) * 8;
  const size = headerSize + uint32(4);
  // The specification's limit. Beyond it the lengths cannot be trusted.
  if (size > 2 ** 27 || headerSize > MAX_MESSAGE) {
    throw new DbusError("bad message length");
  }
  // Checked before "need more", or the caller buffers the whole message.
  const tooLong = size > MAX_MESSAGE;
  if (!tooLong && buffer.length < size) return "need more";
  const bytes = buffer.subarray(0, size);
  const reader = { bytes, at: 0, little, depth: 0, containers: 0 };
  let decodedHeader: DbusMessage | undefined;
  try {
    const header = readAll(reader, HEADER);
    const [, type, flags, version, , serial, fields] = header as [
      number,
      number,
      number,
      number,
      number,
      number,
      [number, Variant][],
    ];
    if (type === 0 || version !== 1) {
      throw new DbusError("bad message type or protocol version");
    }
    skipPad(reader, 8);
    const message: DbusMessage = { type, flags, serial, body: [] };
    for (const [code, { signature, value }] of fields) {
      const field = FIELDS[code - 1];
      if (!field) continue;
      if (signature !== field[1]) {
        throw new DbusError(`header field ${field[0]} has a wrong type`);
      }
      Object.assign(message, { [field[0]]: value });
    }
    decodedHeader = message;
    if (tooLong) throw new DbusError("message too long");
    message.body = readAll(reader, split(message.signature ?? ""));
    if (reader.at !== size) {
      throw new DbusError("body length does not match its signature");
    }
    return { message, size };
  } catch (error) {
    const header = decodedHeader;
    throw Object.assign(error as DbusError, { size, headerSize, header });
  }
}

export function encodeMessage(message: DbusMessage): Buffer {
  const body: number[] = [];
  writeAll(body, split(message.signature ?? ""), message.body);
  const fields = FIELDS.flatMap(([name, signature], i) =>
    message[name] === undefined
      ? []
      : [[i + 1, { signature, value: message[name] }]],
  );
  const header: number[] = [];
  writeAll(header, HEADER, [
    "l".charCodeAt(0),
    message.type,
    message.flags,
    1,
    body.length,
    message.serial,
    fields,
  ]);
  pad(header, 8);
  return Buffer.from(header.concat(body));
}
