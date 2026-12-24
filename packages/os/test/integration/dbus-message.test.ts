import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  DbusError,
  decodeMessage,
  encodeMessage,
} from "../../src/dbus-message.js";

// GLib is an independent D-Bus implementation. Without arguments the script prints
// GLib's own messages in both byte orders. With hex messages it prints what GLib reads.
const SCRIPT = `
import json, sys, gi
gi.require_version('Gio', '2.0')
from gi.repository import Gio, GLib
M, V, NONE = Gio.DBusMessage, GLib.Variant, Gio.DBusCapabilityFlags.NONE

def describe(m):
    body = m.get_body()
    return repr([m.get_message_type(), m.get_flags(), m.get_serial(), m.get_reply_serial(),
        m.get_path(), m.get_interface(), m.get_member(), m.get_error_name(),
        m.get_destination(), m.get_sender(), m.get_signature(),
        body.print_(True) if body else None])

def samples():
    call = M.new_method_call('org.example', '/StatusNotifierItem', 'org.freedesktop.DBus.Properties', 'Get')
    call.set_serial(7)
    call.set_sender(':1.9')
    call.set_body(V('(ybiusogva(iiay)a{sv}aaiu(ia{sv}av))', (
        255, True, -2, 4294967295, 'T\\u00eftle', '/a', 'a{sv}', V('(sas)', ('x', [])),
        [(1, 1, [255, 0, 0, 0])], {'enabled': V('b', False), 'n': V('av', [])}, [[], [-1]], 1,
        (0, {'label': V('s', 'Quit')}, [V('(ia{sv}av)', (1, {}, []))]))))
    reply = M.new_method_reply(call)
    reply.set_serial(8)
    reply.set_body(V('(a(ya(y))y)', ([], 3)))
    error = M.new_method_error_literal(call, 'org.freedesktop.DBus.Error.UnknownMethod', 'no such')
    error.set_serial(9)
    signal = M.new_signal('/a', 'org.kde.StatusNotifierItem', 'NewIcon')
    signal.set_serial(10)
    return [call, reply, error, signal]

if len(sys.argv) == 1:
    out = []
    for m in samples():
        for order in (Gio.DBusMessageByteOrder.LITTLE_ENDIAN, Gio.DBusMessageByteOrder.BIG_ENDIAN):
            m.set_byte_order(order)
            out.append({'hex': bytes(m.to_blob(NONE)).hex(), 'text': describe(m)})
else:
    out = [describe(M.new_from_blob(bytes.fromhex(h), NONE)) for h in sys.argv[1:]]
print(json.dumps(out))
`;

const python = (args: string[]) =>
  JSON.parse(
    execFileSync("python3", ["-I", "-c", SCRIPT, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }),
  );

let hasGlib = true;
try {
  python([]);
} catch {
  hasGlib = false;
}

describe("dbus message against GLib", () => {
  it.skipIf(!hasGlib)("reads GLib bytes and writes bytes GLib reads", () => {
    const samples: { hex: string; text: string }[] = python([]);
    expect(samples).toHaveLength(8);
    const encoded = samples.map(({ hex }) => {
      const bytes = Buffer.from(hex, "hex");
      for (let length = 0; length < bytes.length; length++) {
        expect(decodeMessage(bytes.subarray(0, length))).toBe("need more");
      }
      const result = decodeMessage(bytes);
      if (result === "need more") throw new Error("complete message");
      expect(result.size).toBe(bytes.length);
      return encodeMessage(result.message).toString("hex");
    });
    expect(python(encoded)).toEqual(samples.map(({ text }) => text));
  });
});

describe("dbus message fuzz", () => {
  it("only returns or throws DbusError on damaged input", () => {
    const base = encodeMessage({
      type: 1,
      flags: 0,
      serial: 1,
      path: "/a",
      member: "M",
      signature: "ya{sv}a(iiay)vasgb",
      body: [
        1,
        [["k", { signature: "as", value: ["x"] }]],
        [[1, 1, [1, 2]]],
        { signature: "(ai)", value: [[1]] },
        ["q"],
        "as",
        true,
      ],
    });
    let seed = 1;
    const random = (n: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    const codes = "a(){}vybgsn";
    const unexpected: string[] = [];
    for (let i = 0; i < 100_000; i++) {
      const bytes = Buffer.from(base);
      for (let k = random(4); k >= 0; k--) {
        bytes[random(bytes.length)] = random(3)
          ? random(256)
          : codes.charCodeAt(random(codes.length));
      }
      try {
        decodeMessage(bytes);
      } catch (error) {
        if (!(error instanceof DbusError)) unexpected.push(String(error));
      }
    }
    expect(unexpected.slice(0, 3)).toEqual([]);
  }, 60_000);

  // Variants bound their own depth, but each may carry a long array signature.
  // Built by hand, so that only the decoder recurses.
  it.each([10, 100, 250])(
    "gives a catchable error or a value for %i arrays per variant",
    (arrays) => {
      const header = encodeMessage({
        type: 4,
        flags: 0,
        serial: 1,
        signature: "v",
        body: [{ signature: "y", value: 0 }],
      }).subarray(0, -4);
      const body: number[] = [];
      const open: { at: number; start: number }[] = [];
      for (let level = 0; level < 60; level++) {
        body.push(arrays + 1, ...Buffer.from(`${"a".repeat(arrays)}v`), 0);
        for (let a = 0; a < arrays; a++) {
          while (body.length % 4) body.push(0);
          const at = body.length;
          body.push(0, 0, 0, 0);
          open.push({ at, start: body.length });
        }
      }
      body.push(1, "y".charCodeAt(0), 0, 7);
      const bytes = Buffer.concat([header, Buffer.from(body)]);
      for (const { at, start } of open) {
        bytes.writeUInt32LE(body.length - start, header.length + at);
      }
      bytes.writeUInt32LE(body.length, 4);
      let outcome = "value";
      try {
        decodeMessage(bytes);
      } catch (error) {
        outcome = (error as Error).name;
      }
      // RangeError is a stack overflow: catchable, but not a DbusError.
      expect(outcome).toBe(arrays < 250 ? "value" : "RangeError");
    },
  );
});
