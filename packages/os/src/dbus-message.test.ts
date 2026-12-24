import { describe, expect, it } from "vitest";
import {
  DbusError,
  type DbusMessage,
  decodeMessage,
  encodeMessage,
} from "./dbus-message.js";

const hex = (text: string) => Buffer.from(text.replace(/\s/g, ""), "hex");

// Written by hand from the D-Bus specification, "Message Protocol".
const HELLO: DbusMessage = {
  type: 1,
  flags: 0,
  serial: 1,
  path: "/org/freedesktop/DBus",
  member: "Hello",
  body: [],
};
const HELLO_BYTES = hex(`
  6c 01 00 01  00000000  01000000  2e000000
  01 01 6f 00  15000000  2f6f72672f667265656465736b746f702f44427573 00  0000
  03 01 73 00  05000000  48656c6c6f 00  0000
`);

// Reply with signature "ya(y)": an empty array still pads to the element alignment.
const REPLY: DbusMessage = {
  type: 2,
  flags: 1,
  serial: 2,
  replySerial: 1,
  signature: "ya(y)",
  body: [7, []],
};
const REPLY_BYTES = hex(`
  6c 02 01 01  08000000  02000000  13000000
  05 01 75 00  01000000
  08 01 67 00  05 796128 7929 00  0000000000
  07 000000  00000000
`);

const roundTrip = (message: DbusMessage) => {
  const bytes = encodeMessage(message);
  expect(decodeMessage(bytes)).toEqual({ message, size: bytes.length });
};

describe("decodeMessage", () => {
  it("returns a method call, return, error and signal unchanged", () => {
    roundTrip({
      type: 1,
      flags: 0,
      serial: 3,
      path: "/StatusNotifierItem",
      interface: "org.freedesktop.DBus.Properties",
      member: "Get",
      destination: "org.example",
      sender: ":1.42",
      signature: "ss",
      body: ["org.kde.StatusNotifierItem", "Tïtle"],
    });
    roundTrip({
      type: 2,
      flags: 1,
      serial: 4,
      replySerial: 3,
      signature: "v",
      body: [{ signature: "o", value: "/Menu" }],
    });
    roundTrip({
      type: 3,
      flags: 1,
      serial: 5,
      errorName: "org.freedesktop.DBus.Error.UnknownMethod",
      replySerial: 3,
      signature: "s",
      body: ["no such method"],
    });
    roundTrip({
      type: 4,
      flags: 0,
      serial: 6,
      path: "/StatusNotifierItem",
      interface: "org.kde.StatusNotifierItem",
      member: "NewIcon",
      body: [],
    });
  });
});

describe("types", () => {
  const signal = (signature: string, body: unknown[]): DbusMessage => ({
    type: 4,
    flags: 0,
    serial: 1,
    signature,
    body,
  });

  it("keeps every type, also nested and in empty arrays", () => {
    roundTrip(
      signal("ybiusog", [255, true, -2, 4294967295, "", "/a", "a{sv}"]),
    );
    // The dbusmenu layout and the tray icon pixmap.
    roundTrip(
      signal("u(ia{sv}av)a(iiay)", [
        1,
        [
          0,
          [["enabled", { signature: "b", value: false }]],
          [{ signature: "(ia{sv}av)", value: [1, [], []] }],
        ],
        [[1, 1, [255, 0, 0, 0]]],
      ]),
    );
    roundTrip(signal("aaiasa(yv)a{sv}y", [[[], [-1]], [], [], [], 9]));
  });

  it("aligns booleans, integers and dict entries as the specification says", () => {
    const bytes = encodeMessage(
      signal("ybia{yb}", [1, true, -2, [[5, false]]]),
    );
    expect(bytes.subarray(-24)).toEqual(
      hex("01 000000  01000000  feffffff  08000000  05 000000  00000000"),
    );
  });
});

describe("a stream of bytes", () => {
  it("asks for more on a partial message, at every length", () => {
    for (let length = 0; length < REPLY_BYTES.length; length++) {
      expect(decodeMessage(REPLY_BYTES.subarray(0, length))).toBe("need more");
    }
  });

  it("decodes two messages in one buffer as two", () => {
    const both = Buffer.concat([HELLO_BYTES, REPLY_BYTES]);
    expect(decodeMessage(both)).toEqual({
      message: HELLO,
      size: HELLO_BYTES.length,
    });
    expect(decodeMessage(both.subarray(HELLO_BYTES.length))).toEqual({
      message: REPLY,
      size: REPLY_BYTES.length,
    });
  });

  // The bus forwards a message in the byte order of its sender.
  it("reads a big-endian message", () => {
    const bytes = hex(`
      42 02 01 01  00000004  00000002  0000000f
      05 01 75 00  00000001
      08 01 67 00  01 75 00  00
      00000102
    `);
    expect(decodeMessage(bytes)).toEqual({
      message: {
        type: 2,
        flags: 1,
        serial: 2,
        replySerial: 1,
        signature: "u",
        body: [258],
      },
      size: bytes.length,
    });
  });
});

describe("a broken message", () => {
  const patched = (at: number, ...bytes: number[]) => {
    const copy = Buffer.from(REPLY_BYTES);
    copy.set(bytes, at);
    return copy;
  };

  // A message with signature "v" and the given body bytes.
  const variant = (body: Buffer) => {
    const bytes = encodeMessage({
      ...REPLY,
      signature: "v",
      body: [{ signature: "y", value: 0 }],
    });
    const message = Buffer.concat([bytes.subarray(0, -4), body]);
    message.writeUInt32LE(body.length, 4);
    return message;
  };

  // A variant that holds a variant takes 3 bytes: signature length, "v", NUL.
  const nested = (depth: number) =>
    variant(hex(`${"017600".repeat(depth)} 01 79 00 00`));

  // Byte arrays decode to one element per byte, so the size limit bounds memory.
  it("accepts a message of 1 MiB and throws on a longer one", () => {
    const sized = (length: number) =>
      encodeMessage({
        ...REPLY,
        signature: "ay",
        body: [Buffer.alloc(length)],
      });
    const overhead = sized(0).length;
    expect(decodeMessage(sized(2 ** 20 - overhead))).not.toBe("need more");
    const tooLong = sized(2 ** 20 - overhead + 1);
    expect(() => decodeMessage(tooLong)).toThrow(DbusError);
    // The fixed header is enough: the caller must not buffer the rest.
    expect(() => decodeMessage(tooLong.subarray(0, 16))).toThrow(DbusError);
  });

  // Nested structs make many arrays from few bytes, far below the size limit.
  it("accepts 60 000 containers and throws past 65 536", () => {
    const structs = (count: number) =>
      encodeMessage({
        ...REPLY,
        signature: "a(y)",
        body: [Array.from({ length: count }, () => [1])],
      });
    expect(decodeMessage(structs(60_000))).not.toBe("need more");
    expect(() => decodeMessage(structs(66_000))).toThrow(DbusError);
  });

  // `depth` containers around one byte. The encoder has no depth limit.
  const containers = (depth: number, open: string, close: string) => {
    let value: unknown = 1;
    for (let i = 0; i < depth; i++) value = [value];
    const signature = `${open.repeat(depth)}y${close.repeat(depth)}`;
    return encodeMessage({ ...REPLY, signature, body: [value] });
  };

  it("counts arrays and structs toward the depth of 64", () => {
    for (const [open, close] of [
      ["a", ""],
      ["(", ")"],
    ] as const) {
      expect(decodeMessage(containers(64, open, close))).not.toBe("need more");
      expect(() => decodeMessage(containers(65, open, close))).toThrow(
        DbusError,
      );
    }
  });

  // 64 variants of 127 structs each would overflow the stack without the limit.
  it("throws, not crashes, on structs nested inside nested variants", () => {
    const signature = `${"(".repeat(127)}v${")".repeat(127)}`;
    // Signature length 255, the signature, NUL, then padding to the struct.
    const level = `ff ${Buffer.from(signature).toString("hex")} 00 ${"00".repeat(7)}`;
    const bytes = variant(hex(`${level.repeat(64)} 01 79 00 00`));
    expect(() => decodeMessage(bytes)).toThrow(DbusError);
  });

  // The body starts 4 or 8 bytes before the end.
  const badBody = (
    signature: string,
    value: unknown,
    fromEnd: number,
    byte: number,
  ) => {
    const bytes = encodeMessage({ ...REPLY, signature, body: [value] });
    bytes[bytes.length - fromEnd] = byte;
    return bytes;
  };

  it.each([
    ["a boolean above 1", badBody("b", true, 4, 2)],
    ["array items longer than the array", badBody("au", [1], 8, 2)],
    ["a variant without a type", variant(hex("00 00"))],
    ["a variant with two types", variant(hex("02 7979 00 0000"))],
    ["a bad endian byte", patched(0, 0x78)],
    ["a bad endian byte alone", Buffer.from("x")],
    ["message type 0", patched(1, 0)],
    ["an unknown protocol version", patched(3, 2)],
    ["a body above the maximum", patched(4, 0xff, 0xff, 0xff, 0xff)],
    ["a message above the maximum", patched(4, 0, 0, 0, 8)],
    ["header fields above the maximum", patched(12, 1, 0, 0, 4)],
    ["header fields that end inside a field", patched(12, 0x12)],
    ["a header field of the wrong type", patched(18, "y".charCodeAt(0))],
    ["an unknown type code", patched(29, "n".charCodeAt(0))],
    ["an unbalanced signature", patched(33, "y".charCodeAt(0))],
    ["a string without its NUL", patched(34, 1)],
    ["an array that runs past the message", patched(44, 1)],
    ["an array above the maximum", patched(44, 1, 0, 0, 4)],
    [
      "a body longer than its signature",
      Buffer.concat([patched(4, 9), Buffer.alloc(1)]),
    ],
    ["variants nested too deep", nested(100)],
  ])("throws on %s", (_name, bytes) => {
    expect(() => decodeMessage(bytes)).toThrow(DbusError);
  });
});

describe("encodeMessage", () => {
  it("writes the bytes the specification gives", () => {
    expect(encodeMessage(HELLO)).toEqual(HELLO_BYTES);
    expect(encodeMessage(REPLY)).toEqual(REPLY_BYTES);
  });
});
