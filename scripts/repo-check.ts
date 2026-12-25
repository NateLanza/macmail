/**
 * This repository is public, and anything pushed to it must be treated as seen for good. This
 * check fails when a file holds something that looks private: an email address outside the
 * reserved example domains, a path in someone's home folder, or an id or link from the private
 * project where the work is planned. It describes the shape of private data and holds none.
 *
 *   node scripts/repo-check.ts                 every tracked file
 *   node scripts/repo-check.ts <base>..<head>  also those commits: every file version they added,
 *                                              their messages, and their authors' addresses. When
 *                                              <head> is a tag, its message and tagger too
 *   node scripts/repo-check.ts <range> <name>  also the name that a branch or tag is pushed under
 */
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export interface Problem {
  where: string;
  what: string;
}

const maxBytes = 512 * 1024;
/** Written by npm. Its size is not a reason to refuse it. */
const sizeExempt = new Set(['package-lock.json']);

const exampleDomain = /(^|\.)(example\.(com|net|org)|example|test|invalid|localhost)$/i;

const shapes: { what: string; pattern: RegExp; allowed?: (match: RegExpMatchArray) => boolean }[] =
  [
    {
      what: 'an email address outside the example domains',
      // One character before the @ is enough. Matching the whole name takes minutes on a long line.
      // Letters are those of any alphabet, and \p{M} is an accent stored apart from its letter.
      pattern:
        /[\p{L}\p{M}\p{N}_+-]@([\p{L}\p{M}\p{N}-]+(?:\.[\p{L}\p{M}\p{N}-]+)*\.[\p{L}\p{M}]{2,})(?!\w)/giu,
      allowed: (match) => exampleDomain.test(match[1] ?? ''),
    },
    {
      what: "a path in someone's home folder",
      pattern: /(?:\/Users|\/home|[A-Z]:\\+Users)[/\\]+([^\s/\\<>(){}[\]|$*"'`]+)/gi,
      // The name may be followed by the punctuation of the sentence it stands in.
      allowed: (match) => /^(?:example|Shared|runner)[.,;:!?]*$/.test(match[1] ?? ''),
    },
    {
      what: 'an id from the private project',
      pattern: /\b(?:cmsg|chan|session|user)_01[A-Za-z\d]{8,}/g,
    },
    { what: 'a link into the private project', pattern: /\bclaude\.ai\/[\w#-]+/gi },
  ];

/** Finds private-looking text in a file's name and content. */
export function findPrivate(path: string, content: Buffer): string[] {
  // Binary formats store text as single bytes or as UTF-16, in either byte order and alignment.
  const readings = [path, content.toString('utf8')];
  if (content.includes(0)) {
    readings.push(content.toString('utf16le'), content.subarray(1).toString('utf16le'));
  }
  const found = new Set<string>();
  for (const { what, pattern, allowed } of shapes) {
    for (const reading of readings) {
      for (const match of reading.matchAll(pattern)) {
        if (!allowed?.(match)) found.add(what);
      }
    }
  }
  return [...found];
}

export function checkFile(path: string, content: Buffer): string[] {
  const problems = findPrivate(path, content).map((what) => `holds ${what}`);
  if (content.length > maxBytes && !sizeExempt.has(path)) {
    problems.push(`is larger than ${maxBytes / 1024} KiB`);
  }
  return problems;
}

function git(...args: string[]): Buffer {
  return execFileSync('git', args, { maxBuffer: 1024 * 1024 * 1024 });
}

function checkTrackedFiles(): Problem[] {
  const paths = git('ls-files', '-z').toString('utf8').split('\0').filter(Boolean);
  return paths.flatMap((path) => {
    const stats = lstatSync(path, { throwIfNoEntry: false });
    if (!stats) return [];
    if (!stats.isFile()) return [{ where: path, what: 'is a link; keep plain files only' }];
    return checkFile(path, readFileSync(path)).map((what) => ({ where: path, what }));
  });
}

/** Lines that the tools used here add to each commit message. Only the owner can open the link. */
const attribution =
  /^(Co-Authored-By: Claude [\w. ]+ <noreply@anthropic\.com>|Claude-Session: https:\/\/claude\.ai\/code\/session_\w+)$/gm;
/** Addresses that GitHub and the tools give out in place of a person's own. */
const standInAddress = /^(noreply@(anthropic|github)\.com|[^@\s]+@users\.noreply\.github\.com)$/;

function checkText(where: string, text: string): Problem[] {
  const own = text.replace(attribution, '');
  return findPrivate('', Buffer.from(own)).map((what) => ({ where, what: `holds ${what}` }));
}

/** Any address counts as a person's own, unless it is known not to be. */
function checkSigner(where: string, address: string): Problem[] {
  const domain = /^[^@]*@([^@]+)$/.exec(address)?.[1] ?? '';
  if (standInAddress.test(address) || exampleDomain.test(domain)) return [];
  return [{ where, what: "is signed with a person's own email address" }];
}

function checkMessage(commit: string): Problem[] {
  const [author = '', committer = '', ...message] = git(
    'show',
    '--no-patch',
    '--format=%ae%n%ce%n%B',
    commit,
  )
    .toString('utf8')
    .split('\n');
  const where = `The message of commit ${commit.slice(0, 10)}`;
  return [
    ...checkText(where, message.join('\n')),
    ...[...new Set([author, committer])].flatMap((address) => checkSigner(where, address)),
  ];
}

/** Checks a tag's name, message and tagger. A tag can point to another tag. */
function checkTag(name: string): Problem[] {
  if (git('cat-file', '-t', name).toString('utf8').trim() !== 'tag') return [];
  const tag = git('cat-file', 'tag', name).toString('utf8');
  const id = git('rev-parse', name).toString('utf8').trim();
  const target = /^object (\w+)$/m.exec(tag)?.[1];
  const signer = /^tagger [^<>\n]*<([^<>\n]*)>/m.exec(tag);
  const where = `The tag ${id.slice(0, 10)}`;
  // The tagger's address has its own rule, which lets the stand-ins through.
  const text = signer ? tag.replace(`<${signer[1]}>`, '') : tag;
  return [
    ...checkText(where, text),
    ...(signer ? checkSigner(where, signer[1] ?? '') : []),
    ...(target ? checkTag(target) : []),
  ];
}

/** Checks everything the commits added, so that a later fix cannot hide it. */
function checkCommits(range: string): Problem[] {
  const commits = git('rev-list', range).toString('utf8').split('\n').filter(Boolean);
  const seen = new Set<string>();
  return commits.flatMap((commit) => {
    const fields = git('diff-tree', '-r', '-m', '--root', '--no-commit-id', '-z', commit)
      .toString('utf8')
      .split('\0');
    const problems = checkMessage(commit);
    // Pairs of ":<old mode> <new mode> <old blob> <new blob> <status>" and a path.
    for (let i = 0; i + 1 < fields.length; i += 2) {
      const blob = fields[i]?.split(' ')[3];
      const path = fields[i + 1];
      if (!blob || !path || /^0+$/.test(blob) || seen.has(`${blob} ${path}`)) continue;
      seen.add(`${blob} ${path}`);
      const where = `${path} (commit ${commit.slice(0, 10)})`;
      for (const what of checkFile(path, git('cat-file', 'blob', blob))) {
        problems.push({ where, what });
      }
    }
    return problems;
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const range = process.argv[2];
  if (range?.startsWith('-')) throw new Error('Give a commit range such as main..HEAD');
  const name = process.argv[3];
  const problems = [
    ...checkTrackedFiles(),
    ...(range
      ? [...checkTag(range.split(/\.{2,3}/).at(-1) || 'HEAD'), ...checkCommits(range)]
      : []),
    ...(name ? checkText(`The name ${name}`, name) : []),
  ];
  for (const { where, what } of problems) console.error(`${where} ${what}`);
  if (problems.length > 0) process.exit(1);
  console.log(`No private-looking text found${range ? `, commits ${range} included` : ''}.`);
}
