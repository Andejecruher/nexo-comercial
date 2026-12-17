#!/usr/bin/env node
/**
 * Local mail outbox reader (MAIL_PROVIDER=fake).
 *
 * Reads the private JSON messages written by FakeEmailProvider when
 * MAIL_FAKE_OUTBOX_DIR is configured. It never talks to a network service and
 * never prints anything but the requested message fields.
 *
 * Usage:
 *   node backend/scripts/local/mailbox.mjs list
 *   node backend/scripts/local/mailbox.mjs read [index|file]
 *   node backend/scripts/local/mailbox.mjs url [index|file]
 *   node backend/scripts/local/mailbox.mjs latest
 */
import { readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const directory = resolve(process.env.MAIL_FAKE_OUTBOX_DIR ?? 'backend/.tmp/saas-local/mail');
const command = process.argv[2] ?? 'list';
const selector = process.argv[3];

function fail(message) {
  console.error(`mailbox: ${message}`);
  process.exit(1);
}

async function messages() {
  if (!existsSync(directory)) return [];
  const files = (await readdir(directory)).filter((name) => name.endsWith('.json')).sort();
  return Promise.all(
    files.map(async (file) => {
      const path = join(directory, file);
      const payload = JSON.parse(await readFile(path, 'utf8'));
      return { file, path, ...payload };
    }),
  );
}

function pick(all) {
  if (!selector) return all[all.length - 1];
  if (/^\d+$/.test(selector)) return all[Number(selector) - 1];
  return all.find((entry) => entry.file === basename(selector));
}

function extractUrl(entry) {
  const source = `${entry.text ?? ''}\n${entry.html ?? ''}`;
  const urls = source.match(/https?:\/\/[^\s"'<>\\)]+/g) ?? [];
  const activation = urls.filter((url) => /activ|invit|token=/.test(url));
  return (activation.length > 0 ? activation : urls).at(-1);
}

async function main() {
  const all = await messages();

  if (command === 'list') {
    if (all.length === 0) {
      console.log(`mailbox: empty (${directory})`);
      return;
    }
    all.forEach((entry, index) => {
      console.log(
        `${index + 1}\t${entry.sentAt}\t${entry.to?.email ?? '?'}\t${entry.category ?? '-'}\t${entry.subject}`,
      );
    });
    return;
  }

  if (command === 'clear') fail('clear is intentionally unsupported; remove files manually');

  const entry = command === 'latest' ? all[all.length - 1] : pick(all);
  if (!entry) fail(`no message matches ${selector ?? command}`);
  if (command === 'list') return;

  if (command === 'read' || command === 'latest') {
    console.log(`From:    ${entry.to?.email ?? '?'}`);
    console.log(`Subject: ${entry.subject}`);
    console.log(`Date:    ${entry.sentAt}`);
    console.log('');
    console.log(entry.text ?? '');
    return;
  }

  if (command === 'url') {
    const url = extractUrl(entry);
    if (!url) fail('message has no URL');
    console.log(url);
    return;
  }

  fail(`unknown command ${command}`);
}

main().catch((error) => fail(error instanceof Error ? error.message : String(error)));
