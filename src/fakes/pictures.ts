import { createServer } from 'node:http';
import { crc32, deflateSync } from 'node:zlib';

export interface PictureServer {
  /** Such as `http://127.0.0.1:49152`. */
  address: string;
  port: number;
  stop(): Promise<void>;
}

type Color = readonly [red: number, green: number, blue: number];

const pictures: Record<string, () => Buffer> = {
  '/banner.png': () => png(600, 160, [46, 94, 78], [232, 186, 92]),
  '/poster.png': () => png(240, 320, [178, 74, 52], [240, 222, 196]),
  '/cards.png': () => png(240, 320, [58, 78, 128], [214, 224, 240]),
};

/** The web server that one of the demo's messages has its pictures on. */
export async function startPictureFake(port = 0): Promise<PictureServer> {
  const server = createServer(({ url = '' }, response) => {
    const make = pictures[url];
    response.writeHead(make ? 200 : 404, make ? { 'content-type': 'image/png' } : {});
    response.end(make?.());
  });
  const host = '127.0.0.1';
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const open = server.address();
  const openPort = typeof open === 'object' && open ? open.port : port;
  return {
    address: `http://${host}:${openPort}`,
    port: openPort,
    stop: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

/** One color with a round spot of another in the middle. */
export function png(width: number, height: number, color: Color, spot: Color = color): Buffer {
  const radius = Math.min(width, height) / 3;
  const rows = Array.from({ length: height }, (_, y) => {
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x += 1) {
      const isSpot = Math.hypot(x - width / 2, y - height / 2) < radius;
      row.set(isSpot ? spot : color, 1 + x * 3);
    }
    return row;
  });
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  // Eight bits for each of the three colors.
  head.set([8, 2], 8);
  return Buffer.concat([
    Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'),
    part('IHDR', head),
    part('IDAT', deflateSync(Buffer.concat(rows))),
    part('IEND', Buffer.alloc(0)),
  ]);
}

function part(name: string, content: Buffer): Buffer {
  const named = Buffer.concat([Buffer.from(name, 'latin1'), content]);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(content.length);
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE(crc32(named));
  return Buffer.concat([size, named, sum]);
}
