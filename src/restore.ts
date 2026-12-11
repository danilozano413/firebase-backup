import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type HashConfig, type RestoreResult as AuthRestoreResult, restoreAuthFromFile } from 'firebase-auth-backup';
import { type AppOptions, resolveApp } from 'firebase-firestore-export';
import { type ImportResult as FirestoreRestoreResult, importFirestoreFromFile } from 'firebase-firestore-import';
import {
    BACKUP_FORMAT,
    BACKUP_VERSION,
    type BackupManifest,
    MANIFEST_FILE,
    type Service,
    parseServices
} from './backup.js';

export interface RestoreOptions extends AppOptions {
    /** Services to restore. Defaults to everything the backup contains. */
    only?: Service[];
    /** Firestore database id to restore into. Defaults to the one the backup was taken from. */
    databaseId?: string;
    /** Firestore collection paths of the backup to restore. Defaults to all. */
    collections?: string[];
    /** Merge Firestore documents with the existing ones instead of overwriting them. */
    merge?: boolean;
    /** Password hash parameters of the source project (see firebase-auth-backup). */
    hash?: HashConfig;
    /** Path to a JSON file with the password hash parameters. */
    hashFile?: string;
    /** Validate and count without writing. */
    dryRun?: boolean;
}

export interface RestoreResult {
    manifest: BackupManifest;
    auth?: AuthRestoreResult;
    firestore?: FirestoreRestoreResult;
}

/** Reads and validates the manifest of a backup folder. */
export async function readManifest(folder: string): Promise<BackupManifest> {
    const manifest = JSON.parse(await readFile(join(folder, MANIFEST_FILE), 'utf8')) as Partial<BackupManifest>;
    if (manifest.format !== BACKUP_FORMAT || typeof manifest.services !== 'object') {
        throw new Error(`${folder} is not a ${BACKUP_FORMAT} folder`);
    }
    if ((manifest.version ?? 0) > BACKUP_VERSION) {
        throw new Error(`Unsupported backup version ${manifest.version} (max supported: ${BACKUP_VERSION})`);
    }
    return manifest as BackupManifest;
}

/** Restores a backup folder created by `backupFirebase` into the target project. */
export async function restoreFirebase(folder: string, options: RestoreOptions = {}): Promise<RestoreResult> {
    const manifest = await readManifest(folder);
    const available = Object.keys(manifest.services) as Service[];
    const services = options.only?.length ? parseServices(options.only) : available;
    const missing = services.filter((service) => !available.includes(service));
    if (missing.length) {
        throw new Error(`The backup does not contain: ${missing.join(', ')}`);
    }

    const app = resolveApp(options);
    const result: RestoreResult = { manifest };

    if (services.includes('auth') && manifest.services.auth) {
        result.auth = await restoreAuthFromFile(join(folder, manifest.services.auth.file), {
            app,
            hash: options.hash,
            hashFile: options.hashFile,
            dryRun: options.dryRun
        });
    }
    if (services.includes('firestore') && manifest.services.firestore) {
        const databaseId = options.databaseId ?? manifest.services.firestore.databaseId;
        result.firestore = await importFirestoreFromFile(join(folder, manifest.services.firestore.file), {
            app,
            databaseId: databaseId === '(default)' ? undefined : databaseId,
            collections: options.collections,
            merge: options.merge,
            dryRun: options.dryRun
        });
    }
    return result;
}
