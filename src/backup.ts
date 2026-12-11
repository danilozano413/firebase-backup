import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getStorage } from 'firebase-admin/storage';
import { exportAuthToFile } from 'firebase-auth-export';
import { type AppOptions, exportFirestoreToFile, resolveApp } from 'firebase-firestore-export';

export const BACKUP_FORMAT = 'firebase-backup';
export const BACKUP_VERSION = 1;
export const SERVICES = ['auth', 'firestore'] as const;
export type Service = (typeof SERVICES)[number];

/** `2024-05-17T09:30:05.123Z` -> `20240517-093005Z`. Sortable and safe in file names. */
export function backupTimestamp(date = new Date()): string {
    return date
        .toISOString()
        .replace(/[-:]/g, '')
        .replace('T', '-')
        .replace(/\.\d+Z$/, 'Z');
}

export const MANIFEST_FILE = 'manifest.json';
export const AUTH_FILE = 'auth.json';
export const FIRESTORE_FILE = 'firestore.json';

export interface BackupManifest {
    format: typeof BACKUP_FORMAT;
    version: number;
    projectId: string;
    createdAt: string;
    /** What the backup contains, with the file of each service. */
    services: {
        auth?: { file: string; users: number; passwords: boolean };
        firestore?: { file: string; documents: number; databaseId: string; collections: string[] };
    };
}

export interface BackupOptions extends AppOptions {
    /** Directory where backups are stored. Defaults to `backups`. */
    dir?: string;
    /** Services to back up. Defaults to all (`auth` and `firestore`). */
    only?: Service[];
    /** Keep only the newest N backups of the project and delete the rest (local only). */
    keep?: number;
    /** Also upload the backup to this Cloud Storage bucket. */
    bucket?: string;
    /** Folder inside the bucket. Defaults to `backups`. */
    bucketPrefix?: string;
    /** Firestore database id. Defaults to `(default)`. */
    databaseId?: string;
    /** Firestore collection paths to back up. Defaults to every root collection. */
    collections?: string[];
    /** Store password hashes and salts. Defaults to `true`. */
    passwords?: boolean;
    /** Date used for the folder name. Defaults to now. */
    date?: Date;
}

export interface BackupResult {
    /** Local folder with the backup. */
    folder: string;
    manifest: BackupManifest;
    /** `gs://` URLs of the uploaded files, when a bucket was given. */
    uploaded: string[];
    /** Old backups deleted by the retention policy. */
    removed: string[];
}

const DEFAULT_DIR = 'backups';
const FOLDER_PATTERN = /^(.+)-\d{8}-\d{6}Z$/;

/** Validates a list of service names. */
export function parseServices(only?: readonly string[]): Service[] {
    if (!only?.length) {
        return [...SERVICES];
    }
    const unknown = only.filter((service) => !(SERVICES as readonly string[]).includes(service));
    if (unknown.length) {
        throw new Error(`Unknown services: ${unknown.join(', ')} (valid: ${SERVICES.join(', ')})`);
    }
    return [...new Set(only)] as Service[];
}

/** Backup folders in `dir`, newest first, optionally only those of one project. */
export async function listBackups(dir = DEFAULT_DIR, projectId?: string): Promise<string[]> {
    const entries = await readdir(dir).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') {
            return [] as string[];
        }
        throw error;
    });
    const folders: string[] = [];
    for (const entry of entries) {
        const match = FOLDER_PATTERN.exec(entry);
        if (!match || (projectId && match[1] !== projectId)) {
            continue;
        }
        const manifest = await stat(join(dir, entry, MANIFEST_FILE)).catch(() => undefined);
        if (manifest?.isFile()) {
            folders.push(entry);
        }
    }
    return folders.sort((a, b) => b.slice(-16).localeCompare(a.slice(-16))).map((folder) => join(dir, folder));
}

/** Backs up the selected services into `<dir>/<project>-<timestamp>/`. */
export async function backupFirebase(options: BackupOptions = {}): Promise<BackupResult> {
    if (options.keep !== undefined && (!Number.isInteger(options.keep) || options.keep < 1)) {
        throw new Error('keep must be a positive integer');
    }
    const services = parseServices(options.only);
    const app = resolveApp(options);
    const projectId = app.options.projectId ?? process.env.GCLOUD_PROJECT ?? 'project';
    const dir = options.dir ?? DEFAULT_DIR;
    const date = options.date ?? new Date();
    const name = `${projectId}-${backupTimestamp(date)}`;
    const folder = join(dir, name);
    await mkdir(folder, { recursive: true });

    const manifest: BackupManifest = {
        format: BACKUP_FORMAT,
        version: BACKUP_VERSION,
        projectId,
        createdAt: date.toISOString(),
        services: {}
    };

    if (services.includes('auth')) {
        const data = await exportAuthToFile(join(folder, AUTH_FILE), { app, passwords: options.passwords });
        manifest.services.auth = { file: AUTH_FILE, users: data.meta.users, passwords: data.meta.passwords };
    }
    if (services.includes('firestore')) {
        const data = await exportFirestoreToFile(join(folder, FIRESTORE_FILE), {
            app,
            databaseId: options.databaseId,
            collections: options.collections
        });
        manifest.services.firestore = {
            file: FIRESTORE_FILE,
            documents: data.meta.documents,
            databaseId: data.meta.databaseId,
            collections: Object.keys(data.collections)
        };
    }
    // the manifest is written last: a folder without it is an incomplete backup
    await writeFile(join(folder, MANIFEST_FILE), JSON.stringify(manifest, null, 2) + '\n');

    const uploaded: string[] = [];
    if (options.bucket) {
        const bucket = getStorage(app).bucket(options.bucket);
        const prefix = (options.bucketPrefix ?? DEFAULT_DIR).replace(/^\/+|\/+$/g, '');
        const files = [...Object.values(manifest.services).map((service) => service.file), MANIFEST_FILE];
        for (const file of files) {
            const destination = [prefix, name, file].filter(Boolean).join('/');
            await bucket.upload(join(folder, file), { destination, contentType: 'application/json' });
            uploaded.push(`gs://${options.bucket}/${destination}`);
        }
    }

    const removed: string[] = [];
    if (options.keep !== undefined) {
        for (const old of (await listBackups(dir, projectId)).slice(options.keep)) {
            await rm(old, { recursive: true });
            removed.push(old);
        }
    }
    return { folder, manifest, uploaded, removed };
}
