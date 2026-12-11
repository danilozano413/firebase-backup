#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { type Service, backupFirebase, listBackups, parseServices } from './backup.js';
import { restoreFirebase } from './restore.js';

const HELP = `Usage: firebase-project-backup <command> [options]

Commands:
  backup                     Back up Authentication users and Firestore to <dir>/<project>-<timestamp>/
  restore <folder>           Restore a backup folder into the project
  list                       List the backups in <dir>, newest first

Common options:
  -p, --project <id>         Firebase project id (default: from credentials/environment)
  -c, --credentials <file>   Service account JSON (default: Application Default Credentials)
  -d, --dir <dir>            Backups directory (default: "backups")
      --only <list>          Comma separated services: auth, firestore (default: all)
      --database <id>        Firestore database id (default: "(default)")
      --collections <list>   Comma separated Firestore collection paths (default: all)
  -v, --version              Print the version
  -h, --help                 Print this help

backup options:
  -k, --keep <n>             Keep only the newest <n> local backups of the project
  -b, --bucket <name>        Also upload the backup to this Cloud Storage bucket
      --bucket-prefix <dir>  Folder inside the bucket (default: "backups")
      --no-passwords         Do not store password hashes and salts

restore options:
      --merge                Merge Firestore documents instead of overwriting them
      --hash-config <file>   Password hash parameters of the source project (keeps user passwords)
      --dry-run              Validate the backup and count without writing
`;

const list = (value?: string): string[] | undefined =>
    value
        ?.split(',')
        .map((item) => item.trim())
        .filter(Boolean);

async function main(): Promise<void> {
    const { values, positionals } = parseArgs({
        allowPositionals: true,
        options: {
            project: { type: 'string', short: 'p' },
            credentials: { type: 'string', short: 'c' },
            dir: { type: 'string', short: 'd' },
            only: { type: 'string' },
            database: { type: 'string' },
            collections: { type: 'string' },
            keep: { type: 'string', short: 'k' },
            bucket: { type: 'string', short: 'b' },
            'bucket-prefix': { type: 'string' },
            'no-passwords': { type: 'boolean' },
            merge: { type: 'boolean' },
            'hash-config': { type: 'string' },
            'dry-run': { type: 'boolean' },
            version: { type: 'boolean', short: 'v' },
            help: { type: 'boolean', short: 'h' }
        }
    });
    const [command, ...args] = positionals;

    if (values.help || (!command && !values.version)) {
        process.stdout.write(HELP);
        return;
    }
    if (values.version) {
        const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
        process.stdout.write(`${pkg.version}\n`);
        return;
    }

    const only: Service[] | undefined = values.only ? parseServices(list(values.only)) : undefined;
    const common = {
        projectId: values.project,
        credentials: values.credentials,
        only,
        databaseId: values.database,
        collections: list(values.collections)
    };

    switch (command) {
        case 'backup': {
            const result = await backupFirebase({
                ...common,
                dir: values.dir,
                keep: values.keep === undefined ? undefined : Number(values.keep),
                bucket: values.bucket,
                bucketPrefix: values['bucket-prefix'],
                passwords: !values['no-passwords']
            });
            const { auth, firestore } = result.manifest.services;
            process.stderr.write(`Backup written to ${result.folder}\n`);
            if (auth) {
                process.stderr.write(`  auth: ${auth.users} users\n`);
            }
            if (firestore) {
                process.stderr.write(`  firestore: ${firestore.documents} documents\n`);
            }
            for (const url of result.uploaded) {
                process.stderr.write(`Uploaded ${url}\n`);
            }
            for (const removed of result.removed) {
                process.stderr.write(`Removed old backup ${removed}\n`);
            }
            return;
        }
        case 'restore': {
            if (args.length !== 1) {
                throw new Error('restore expects exactly one backup folder');
            }
            const result = await restoreFirebase(args[0], {
                ...common,
                merge: values.merge,
                hashFile: values['hash-config'],
                dryRun: values['dry-run']
            });
            const verb = values['dry-run'] ? 'would restore' : 'restored';
            if (result.auth) {
                process.stderr.write(`auth: ${verb} ${result.auth.imported} of ${result.auth.users} users\n`);
                if (result.auth.withoutPassword) {
                    process.stderr.write(
                        `  ${result.auth.withoutPassword} users have no password (they must reset it); pass --hash-config to keep passwords\n`
                    );
                }
                for (const error of result.auth.errors) {
                    process.stderr.write(`  failed user ${error.uid}: ${error.message}\n`);
                }
            }
            if (result.firestore) {
                process.stderr.write(`firestore: ${verb} ${result.firestore.documents} documents\n`);
                for (const error of result.firestore.errors) {
                    process.stderr.write(`  failed document ${error.path}: ${error.message}\n`);
                }
            }
            if (result.auth?.errors.length || result.firestore?.errors.length) {
                process.exitCode = 1;
            }
            return;
        }
        case 'list':
            for (const folder of await listBackups(values.dir, values.project)) {
                process.stdout.write(`${folder}\n`);
            }
            return;
        default:
            throw new Error(`unknown command "${command}" (see --help)`);
    }
}

main().catch((error: unknown) => {
    process.stderr.write(`firebase-project-backup: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
});
