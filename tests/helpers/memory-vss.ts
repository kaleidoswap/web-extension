import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * In-memory stand-in for vss-server, for tests of versioned writes: the
 * get/put calls of its protobuf API, with no authorization. Stored values are
 * the client's ciphertext, returned as received.
 */
type Field = { tag: number; value: bigint | Buffer };
type KeyValue = { key: string; version: bigint; value: Buffer };

function varint(value: bigint): Buffer {
  const bytes: number[] = [];
  let rest = BigInt.asUintN(64, value);
  do {
    const low = Number(rest & 0x7fn);
    rest >>= 7n;
    bytes.push(rest > 0n ? low | 0x80 : low);
  } while (rest > 0n);
  return Buffer.from(bytes);
}

function decode(buffer: Buffer): Field[] {
  let at = 0;
  const number = () => {
    let value = 0n;
    for (let shift = 0n; ; shift += 7n) {
      const byte = buffer[at++];
      value |= BigInt(byte & 0x7f) << shift;
      if (byte < 0x80) return value;
    }
  };
  const fields: Field[] = [];
  while (at < buffer.length) {
    const header = Number(number());
    if ((header & 7) === 0) {
      fields.push({ tag: header >> 3, value: BigInt.asIntN(64, number()) });
    } else {
      const length = Number(number());
      fields.push({ tag: header >> 3, value: buffer.subarray(at, at + length) });
      at += length;
    }
  }
  return fields;
}

const int = (tag: number, value: bigint) =>
  Buffer.concat([varint(BigInt(tag << 3)), varint(value)]);
const bytes = (tag: number, value: Buffer) =>
  Buffer.concat([varint(BigInt((tag << 3) | 2)), varint(BigInt(value.length)), value]);

const text = (fields: Field[], tag: number) =>
  (fields.find((field) => field.tag === tag)?.value ?? "").toString();

function keyValue(field: Field): KeyValue {
  const fields = decode(field.value as Buffer);
  return {
    key: text(fields, 1),
    version: (fields.find((f) => f.tag === 2)?.value as bigint | undefined) ?? 0n,
    value: Buffer.from((fields.find((f) => f.tag === 3)?.value as Buffer | undefined) ?? []),
  };
}

const CONFLICT = 1n;
const NO_SUCH_KEY = 4n;

export async function startMemoryVss() {
  const store = new Map<string, KeyValue>();
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const fail = (status: number, code: bigint, message: string) =>
        res.writeHead(status).end(Buffer.concat([int(1, code), bytes(2, Buffer.from(message))]));
      const fields = decode(Buffer.concat(chunks));
      const id = (key: string) => `${text(fields, 1)}/${key}`;
      if (req.url === "/vss/getObject") {
        const found = store.get(id(text(fields, 2)));
        if (!found) return fail(404, NO_SUCH_KEY, "no such key");
        const { key, version, value } = found;
        const item = Buffer.concat([bytes(1, Buffer.from(key)), int(2, version), bytes(3, value)]);
        return res.writeHead(200).end(bytes(2, item));
      }
      if (req.url === "/vss/putObjects") {
        const items = fields.filter((field) => field.tag === 3).map(keyValue);
        if (items.some((item) => (store.get(id(item.key))?.version ?? 0n) !== item.version)) {
          return fail(409, CONFLICT, "version conflict");
        }
        for (const item of items) store.set(id(item.key), { ...item, version: item.version + 1n });
        return res.writeHead(200).end();
      }
      return res.writeHead(404).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/vss`,
    /** What an upload from another device does to the version this wallet knows. */
    saveFromAnotherDevice() {
      for (const [id, item] of store) store.set(id, { ...item, version: item.version + 1n });
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
