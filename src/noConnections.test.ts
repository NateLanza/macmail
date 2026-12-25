import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

/**
 * MacMail opens connections in three places only: one for reading mail, one for sending it, and one
 * for the pictures of a message, all behind the safety gate. This test reads the text of the
 * sources, because no log shows what Node code connects to. It finds the usual ways of writing it,
 * not every possible one, and it does not look inside packages.
 */
const ways: { way: string; pattern: RegExp }[] = [
  {
    way: 'a Node network module',
    pattern: /['"`](?:node:)?(?:net|tls|https?|http2|dgram|dns|dns\/promises)['"`]/,
  },
  { way: 'a mail connection', pattern: /\bnew ImapFlow\b/ },
  {
    way: 'a connection that sends mail',
    // The parts of the library that only make a message are not in it.
    pattern:
      /\bnew SMTP(?:Connection|Pool|Transport)\b|['"`]nodemailer(?:\/lib\/(?:smtp-\w+|ses-transport|sendmail-transport|mailer|fetch|xoauth2))?['"`]/,
  },
  {
    way: 'fetch',
    // A method of something else that is called fetch does not count.
    pattern:
      /(?<![\w$#.])fetch\s*[(,;)]|\b(?:global|globalThis|window|self|net|\w*[sS]ession)\??\.fetch\b/,
  },
  { way: 'a web socket', pattern: /\b(?:WebSocket|EventSource|XMLHttpRequest)\b/ },
  {
    way: "Electron's net",
    pattern: /\{[^{}]*\bnet\b[^{}]*\}\s*(?:from|=)|\belectron\.net\b/i,
  },
];

/**
 * The exceptions: a file under `src/`, and the ways it may use. Each needs a comment that says
 * what it connects to and why.
 */
const allowed: Record<string, string[]> = {
  // Asks whether a text is an IP address, and connects to nothing.
  'engine/safetyGate.ts': ['a Node network module'],
  // The user's mail server, if the safety gate lets its host through.
  'engine/sync/connection.ts': ['a mail connection'],
  // The same for the server that the user's mail is sent through.
  'engine/sending/smtp.ts': ['a connection that sends mail'],
  // The web servers that hold the pictures of a message, when the user allows it. Each address, also
  // after a redirect, passes the safety gate and leads to no private network.
  'engine/remotePictures.ts': ['a Node network module'],
  // Another mail program in tests, on the fake server.
  'engine/testing.ts': ['a mail connection'],
  // The web server of the demo. It waits for connections and makes none.
  'fakes/pictures.ts': ['a Node network module'],
  // Uses the type of a socket. The fake servers wait for connections and make none.
  'fakes/server.ts': ['a Node network module'],
};

const waysIn = (text: string) =>
  ways.flatMap(({ way, pattern }) => (pattern.test(text) ? [way] : []));

test.each([
  ["import { connect } from 'node:net';", 'a Node network module'],
  ["import tls from 'tls';", 'a Node network module'],
  ["import { request } from 'node:http';", 'a Node network module'],
  ["const https = require('https');", 'a Node network module'],
  ["await import('node:http2')", 'a Node network module'],
  ["process.getBuiltinModule('node:dgram')", 'a Node network module'],
  ["import { lookup } from 'node:dns/promises';", 'a Node network module'],
  ['new ImapFlow(options)', 'a mail connection'],
  ['new SMTPConnection(options)', 'a connection that sends mail'],
  ["import nodemailer from 'nodemailer';", 'a connection that sends mail'],
  ["await import('nodemailer/lib/smtp-transport')", 'a connection that sends mail'],
  ['await fetch(address)', 'fetch'],
  ['const get = fetch;', 'fetch'],
  ['globalThis.fetch(address)', 'fetch'],
  ['session.defaultSession.fetch(address)', 'fetch'],
  ['new WebSocket(address)', 'a web socket'],
  ["import {\n  app,\n  net,\n} from 'electron';", "Electron's net"],
  ["const { net } = require('electron');", "Electron's net"],
  ['electron.net.request(address)', "Electron's net"],
])('sees the connection in: %s', (text, way) => {
  expect(waysIn(text)).toEqual([way]);
});

test('no source file can open a connection, except those listed', () => {
  const files = readdirSync(import.meta.dirname, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.endsWith('.test.ts'))
    .map((entry) => join(entry.parentPath, entry.name));
  expect(files.length).toBeGreaterThan(10);
  const found = Object.fromEntries(
    files.flatMap((file) => {
      const inFile = waysIn(readFileSync(file, 'utf8'));
      return inFile.length > 0 ? [[file.slice(import.meta.dirname.length + 1), inFile]] : [];
    }),
  );
  // An exception that is no longer used fails too, so the list stays true.
  expect(found).toEqual(allowed);
});
