import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

// Agents read AGENTS.md on every task and open one small file under agent-docs for the rest.
// These checks keep that cheap. Every link resolves, every file says what it covers in its
// first lines, and no file grows past the size an agent can read in one go.

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const docsDir = join(root, 'agent-docs');
const ROOT_LIMIT = 20000;
const DOC_LIMIT = 28000;
const INDEX_FILES = ['examples.md', 'inspect.md', 'live-signals.md', 'reactive.md', 'recipes.md'];

function markdownFiles(dir) {
  const files = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      files.push(...markdownFiles(path));
    } else if (name.endsWith('.md')) {
      files.push(path);
    }
  }
  return files.sort();
}

function slug(text) {
  return text.trim().toLowerCase().replace(/[^\p{L}\p{N}_\- ]/gu, '').replace(/ /g, '-');
}

function anchorsOf(path) {
  const anchors = new Set();
  const seen = new Map();
  let fence = false;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (line.startsWith('```')) {
      fence = !fence;
    }
    const match = !fence && line.match(/^#{1,6} (.*)/);
    if (match) {
      const anchor = slug(match[1]);
      const count = seen.get(anchor) ?? 0;
      seen.set(anchor, count + 1);
      anchors.add(count === 0 ? anchor : `${anchor}-${count}`);
    }
  }
  return anchors;
}

const docs = markdownFiles(docsDir);
const allFiles = [join(root, 'AGENTS.md'), ...docs];

test('agent docs. every relative link and anchor resolves', () => {
  const broken = [];
  for (const file of allFiles) {
    const text = readFileSync(file, 'utf8').replace(/```[\s\S]*?```/g, '');
    for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^[a-z]+:/.test(target)) {
        continue;
      }
      const [filePart, anchor] = target.split('#');
      const destination = filePart ? resolve(dirname(file), filePart) : file;
      if (!existsSync(destination)) {
        broken.push(`${relative(root, file)} -> ${target} (missing file)`);
      } else if (anchor && !anchorsOf(destination).has(anchor)) {
        broken.push(`${relative(root, file)} -> ${target} (missing section)`);
      }
    }
  }
  assert.deepEqual(broken, []);
});

test('agent docs. every file opens with a line saying what it covers', () => {
  const missing = [];
  for (const file of docs) {
    const lines = readFileSync(file, 'utf8').split('\n');
    const name = relative(docsDir, file);
    const expected = INDEX_FILES.includes(name) ? '> Index for' : '> Use this file';
    if (!lines[0].startsWith('# ') || !lines[2].startsWith(expected)) {
      missing.push(name);
    }
  }
  assert.deepEqual(missing, []);
});

test('agent docs. files stay small enough to read in one go', () => {
  const tooBig = [];
  for (const file of allFiles) {
    const limit = file.endsWith('AGENTS.md') && dirname(file) === root ? ROOT_LIMIT : DOC_LIMIT;
    const size = statSync(file).size;
    if (size > limit) {
      tooBig.push(`${relative(root, file)} is ${size} bytes, over ${limit}`);
    }
  }
  assert.deepEqual(tooBig, []);
});

test('agent docs. every file is reachable from AGENTS.md', () => {
  const reached = new Set();
  const queue = [join(root, 'AGENTS.md')];
  while (queue.length) {
    const file = queue.pop();
    if (reached.has(file)) {
      continue;
    }
    reached.add(file);
    for (const [, target] of readFileSync(file, 'utf8').matchAll(/\]\(([^)#\s]+\.md)(?:#[^)]*)?\)/g)) {
      if (!/^[a-z]+:/.test(target)) {
        queue.push(resolve(dirname(file), target));
      }
    }
  }
  assert.deepEqual(docs.filter(file => !reached.has(file)).map(file => relative(root, file)), []);
});
