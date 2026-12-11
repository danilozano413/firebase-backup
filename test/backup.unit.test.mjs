import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { listBackups, parseServices, readManifest, restoreFirebase } from '../dist/index.js';

test('parseServices validates and deduplicates', () => {
    assert.deepEqual(parseServices(), ['auth', 'firestore']);
    assert.deepEqual(parseServices(['firestore', 'firestore']), ['firestore']);
    assert.throws(() => parseServices(['storage']), /Unknown services: storage/);
});

test('listBackups only returns complete backups, newest first', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'firebase-backup-'));
    for (const [name, complete] of [
        ['a-20240101-000000Z', true],
        ['a-20240301-000000Z', true],
        ['b-20240201-000000Z', true],
        ['a-20240401-000000Z', false],
        ['other', true]
    ]) {
        await mkdir(join(dir, name));
        if (complete) {
            await writeFile(join(dir, name, 'manifest.json'), '{}');
        }
    }
    assert.deepEqual(
        (await listBackups(dir)).map((folder) => basename(folder)),
        ['a-20240301-000000Z', 'b-20240201-000000Z', 'a-20240101-000000Z']
    );
    assert.deepEqual(
        (await listBackups(dir, 'a')).map((folder) => basename(folder)),
        ['a-20240301-000000Z', 'a-20240101-000000Z']
    );
    assert.deepEqual(await listBackups(join(dir, 'missing')), []);
});

test('restore rejects folders that are not backups or lack the requested service', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'firebase-backup-'));
    await writeFile(join(dir, 'manifest.json'), '{"format":"something-else"}');
    await assert.rejects(readManifest(dir), /is not a firebase-backup folder/);

    await writeFile(
        join(dir, 'manifest.json'),
        JSON.stringify({
            format: 'firebase-backup',
            version: 1,
            projectId: 'demo-test',
            services: { firestore: { file: 'firestore.json' } }
        })
    );
    await assert.rejects(restoreFirebase(dir, { projectId: 'demo-test', only: ['auth'] }), /does not contain: auth/);
});
