import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { app, protocol, type Session, session, type WebContents } from 'electron';

export const windowOrigin = 'app://macmail';

const contentTypes: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
};

const contentSecurityPolicy = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

/** Must run before the app is ready. */
export function registerWindowScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'app', privileges: { standard: true, secure: true } },
  ]);
}

/**
 * Makes every connection that Chromium itself would open fail, whichever window or part of
 * Chromium asks for it: each name and each numeric address resolves to nothing. This stops what
 * the request filter below never sees, such as a DNS lookup for a link hint and WebRTC over TCP.
 * It does not touch connections made by Node code. Must run before the app is ready.
 */
export function closeChromiumNetwork(): void {
  app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND');
}

/**
 * Closes the ways a window could reach the network, the disk or the system. The app's own pages
 * come from `app://macmail`, and every other address is refused in the main process, whatever a
 * page asks for.
 */
export function protectWindows(windowFiles: string): void {
  protectSession(session.defaultSession, windowFiles);
  app.on('web-contents-created', (_, contents) => protectContents(contents));
}

function protectSession(target: Session, windowFiles: string): void {
  target.protocol.handle('app', (request) => serve(new URL(request.url), windowFiles));
  target.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !isWindowAddress(details.url) });
  });
  // macOS brings its own spelling checker. Elsewhere Electron downloads a dictionary from a Google
  // server, past the filter above, and MacMail talks to no server its user did not add.
  if (process.platform !== 'darwin') target.setSpellCheckerLanguages([]);
  target.setPermissionRequestHandler((_, __, callback) => callback(false));
  target.setPermissionCheckHandler(() => false);
}

function protectContents(contents: WebContents): void {
  // WebRTC sends UDP packets without resolving an address first, so the network rule above does
  // not stop them. This setting does, in every frame of the page.
  contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  contents.on('will-navigate', (event) => {
    if (!isWindowAddress(event.url)) event.preventDefault();
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
}

export function isWindowAddress(address: string): boolean {
  return address === windowOrigin || address.startsWith(`${windowOrigin}/`);
}

async function serve(url: URL, windowFiles: string): Promise<Response> {
  const name = url.pathname.slice(1);
  const type = contentTypes[extname(name)];
  // One flat folder of files: a name with a separator in it is never one of ours.
  if (url.host !== 'macmail' || !type || !/^[\w-]+(\.[\w-]+)+$/.test(name)) return notFound();
  try {
    return new Response(new Uint8Array(await readFile(join(windowFiles, name))), {
      headers: { 'content-type': type, 'content-security-policy': contentSecurityPolicy },
    });
  } catch {
    return notFound();
  }
}

function notFound(): Response {
  return new Response(null, { status: 404 });
}
