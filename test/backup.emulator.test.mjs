import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { promisify } from 'node:util';
import { getAuth } from 'firebase-admin/auth';
import { Timestamp } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { resolveApp, resolveFirestore } from 'firebase-firestore-export';
import { backupFirebase, listBackups, restoreFirebase } from '../dist/index.js';

const run = promisify(execFile);
const projectId = 'demo-test';
const app = resolveApp({ projectId });
const auth = getAuth(app);
const firestore = resolveFirestore({ app });
const wipe = async () => {
    await auth.deleteUsers((await auth.listUsers()).users.map((user) => user.uid));
    for (const collection of await firestore.listCollections()) {
        await firestore.recursiveDelete(collection);
    }
};
let dir;

before(async () => {
    for (const variable of [
        'FIREBASE_AUTH_EMULATOR_HOST',
        'FIRESTORE_EMULATOR_HOST',
        'FIREBASE_STORAGE_EMULATOR_HOST'
    ]) {
        assert.ok(process.env[variable], 'run with "npm run test:emulator"');
    }
    dir = await mkdtemp(join(tmpdir(), 'firebase-backup-'));
    await wipe();
    await auth.createUser({ uid: 'ana', email: 'ana@example.com', password: 'secret1', displayName: 'Ana' });
    await firestore.doc('users/ana').set({ name: 'Ana', since: new Timestamp(100, 0) });
    await firestore.doc('users/ana/orders/o1').set({ total: 10 });
    await firestore.doc('settings/app').set({ theme: 'dark' });
});

after(() => firestore.terminate());

test('backup writes auth, firestore and manifest, and uploads them to the bucket', async () => {
    const result = await backupFirebase({
        app,
        dir,
        bucket: 'demo-test.appspot.com',
        date: new Date('2024-01-01T00:00:00Z')
    });
    assert.equal(result.folder, join(dir, 'demo-test-20240101-000000Z'));
    assert.deepEqual((await readdir(result.folder)).sort(), ['auth.json', 'firestore.json', 'manifest.json']);
    assert.equal(result.manifest.services.auth.users, 1);
    assert.equal(result.manifest.services.firestore.documents, 3);
    assert.deepEqual(result.manifest.services.firestore.collections.sort(), ['settings', 'users']);

    assert.deepEqual(result.uploaded, [
        'gs://demo-test.appspot.com/backups/demo-test-20240101-000000Z/auth.json',
        'gs://demo-test.appspot.com/backups/demo-test-20240101-000000Z/firestore.json',
        'gs://demo-test.appspot.com/backups/demo-test-20240101-000000Z/manifest.json'
    ]);
    const [remote] = await getStorage(app)
        .bucket('demo-test.appspot.com')
        .file('backups/demo-test-20240101-000000Z/manifest.json')
        .download();
    assert.deepEqual(JSON.parse(remote.toString()), result.manifest);
});

test('only and keep options', async () => {
    const second = await backupFirebase({
        app,
        dir,
        only: ['firestore'],
        collections: ['settings'],
        date: new Date('2024-01-02T00:00:00Z')
    });
    assert.deepEqual((await readdir(second.folder)).sort(), ['firestore.json', 'manifest.json']);
    assert.equal(second.manifest.services.auth, undefined);
    assert.equal(second.manifest.services.firestore.documents, 1);

    const third = await backupFirebase({ app, dir, keep: 2, date: new Date('2024-01-03T00:00:00Z') });
    assert.deepEqual(third.removed, [join(dir, 'demo-test-20240101-000000Z')]);
    assert.deepEqual(await listBackups(dir, projectId), [third.folder, second.folder]);
});

test('restore brings back a wiped project', async () => {
    const [latest] = await listBackups(dir, projectId);
    await wipe();

    const dry = await restoreFirebase(latest, { app, dryRun: true });
    assert.equal(dry.firestore.documents, 3);
    assert.equal((await firestore.listCollections()).length, 0);

    const result = await restoreFirebase(latest, { app });
    assert.deepEqual(result.auth, { users: 1, imported: 1, withoutPassword: 1, errors: [] });
    assert.deepEqual(result.firestore, { documents: 3, errors: [] });
    assert.equal((await auth.getUser('ana')).email, 'ana@example.com');
    assert.ok((await firestore.doc('users/ana').get()).data().since.isEqual(new Timestamp(100, 0)));
    assert.equal((await firestore.doc('users/ana/orders/o1').get()).data().total, 10);
});

test('cli backup, list and restore', async () => {
    const cli = (...args) => run(process.execPath, ['dist/cli.js', ...args, '-p', projectId, '-d', dir]);
    const { stderr } = await cli('backup', '--only', 'firestore');
    const folder = stderr.match(/Backup written to (.+)/)[1];
    assert.equal(JSON.parse(await readFile(join(folder, 'manifest.json'), 'utf8')).services.firestore.documents, 3);
    assert.ok((await cli('list')).stdout.includes(folder));
    await firestore.doc('settings/app').delete();
    assert.match((await cli('restore', folder)).stderr, /firestore: restored 3 documents/);
    assert.equal((await firestore.doc('settings/app').get()).exists, true);
});
