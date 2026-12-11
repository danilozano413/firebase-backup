# firebase-project-backup

Back up a whole Firebase project — Authentication users and Cloud Firestore — into a dated folder, optionally upload it to Cloud Storage, and restore it later. Use it from the command line or as a library.

It is a thin orchestrator over [firebase-auth-export](https://github.com/danilozano413/firebase-auth-export), [firebase-auth-import](https://github.com/danilozano413/firebase-auth-import), [firebase-firestore-export](https://github.com/danilozano413/firebase-firestore-export) and [firebase-firestore-import](https://github.com/danilozano413/firebase-firestore-import).

## Install

Requires Node.js 22.23+ and `firebase-admin` 12+ (peer dependency).

```bash
npm install firebase-project-backup firebase-admin
```

> The package is published as `firebase-project-backup`: the `firebase-backup` name on the npm registry belongs to an unrelated package. Until the first release is on npm, install it with `npm install github:danilozano413/firebase-project-backup firebase-admin`.

## CLI

```bash
# backups/my-project-20240517-093005Z/{auth.json,firestore.json,manifest.json}
npx firebase-project-backup backup --project my-project --keep 7 --bucket my-project-backups

npx firebase-project-backup list

npx firebase-project-backup restore backups/my-project-20240517-093005Z --project my-project
```

```
Usage: firebase-project-backup <command> [options]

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

backup options:
  -k, --keep <n>             Keep only the newest <n> local backups of the project
  -b, --bucket <name>        Also upload the backup to this Cloud Storage bucket
      --bucket-prefix <dir>  Folder inside the bucket (default: "backups")
      --no-passwords         Do not store password hashes and salts

restore options:
      --merge                Merge Firestore documents instead of overwriting them
      --hash-config <file>   Password hash parameters of the source project (keeps user passwords)
      --dry-run              Validate the backup and count without writing
```

## Library

```ts
import { backupFirebase, listBackups, restoreFirebase } from 'firebase-project-backup';

const backup = await backupFirebase({ projectId: 'my-project', keep: 7, bucket: 'my-project-backups' });
console.log(backup.folder, backup.manifest, backup.uploaded, backup.removed);

const [latest] = await listBackups('backups', 'my-project');
const restored = await restoreFirebase(latest, { projectId: 'my-project', only: ['firestore'], merge: true });
```

### Scheduled backups from Cloud Functions

```ts
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { getApp } from 'firebase-admin/app';
import { backupFirebase } from 'firebase-project-backup';

export const nightlyBackup = onSchedule('every day 03:00', async () => {
    await backupFirebase({ app: getApp(), dir: '/tmp/backups', bucket: 'my-project-backups' });
});
```

## Backup layout

```
backups/
└── my-project-20240517-093005Z/
    ├── auth.json        # firebase-auth-export format
    ├── firestore.json   # firebase-firestore-export format
    └── manifest.json    # written last: a folder without it is an incomplete backup
```

```json
{
    "format": "firebase-backup",
    "version": 1,
    "projectId": "my-project",
    "createdAt": "2024-05-17T09:30:05.000Z",
    "services": {
        "auth": { "file": "auth.json", "users": 12, "passwords": true },
        "firestore": {
            "file": "firestore.json",
            "documents": 340,
            "databaseId": "(default)",
            "collections": ["settings", "users"]
        }
    }
}
```

## Notes

- Restoring overwrites users and documents that exist in the backup and never deletes anything that is not in it.
- To keep user passwords on restore pass `--hash-config`; see [firebase-auth-import](https://github.com/danilozano413/firebase-auth-import#importing-passwords).
- `--keep` only prunes local folders. Use a [lifecycle rule](https://cloud.google.com/storage/docs/lifecycle) for the bucket.
- Cloud Storage files, Realtime Database, Remote Config and security rules are not backed up.
- Backups contain personal data and password hashes: keep them out of version control and restrict access to the bucket.

## Related packages

These packages are designed to work together:

| Package                                                                                 | What it does                                                                       |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| [firebase-auth-export](https://github.com/danilozano413/firebase-auth-export)           | Export Authentication users to JSON                                                |
| [firebase-auth-import](https://github.com/danilozano413/firebase-auth-import)           | Import that JSON back into Authentication (uses `firebase-auth-export`)            |
| [firebase-auth-backup](https://github.com/danilozano413/firebase-auth-backup)           | Timestamped Authentication backups with retention and restore (uses the two above) |
| [firebase-firestore-export](https://github.com/danilozano413/firebase-firestore-export) | Export Cloud Firestore to type-preserving JSON                                     |
| [firebase-firestore-import](https://github.com/danilozano413/firebase-firestore-import) | Import that JSON back into Cloud Firestore (uses `firebase-firestore-export`)      |
| [firebase-project-backup](https://github.com/danilozano413/firebase-project-backup)     | Full project backup and restore (uses the export and import packages)              |

## Authentication

All the tools use [firebase-admin](https://firebase.google.com/docs/admin/setup). Credentials are resolved in this order:

1. `--credentials <service-account.json>` (or the `credentials` option).
2. [Application Default Credentials](https://cloud.google.com/docs/authentication/application-default-credentials): `GOOGLE_APPLICATION_CREDENTIALS`, `gcloud auth application-default login`, or the runtime service account on Google Cloud.

When the emulator variables (`FIRESTORE_EMULATOR_HOST`, `FIREBASE_AUTH_EMULATOR_HOST`, `FIREBASE_STORAGE_EMULATOR_HOST`) are set, the tools talk to the [Firebase Emulator Suite](https://firebase.google.com/docs/emulator-suite) and need no credentials, only `--project`.

## Development

```bash
npm install
npm test              # unit tests
npm run test:emulator # integration tests against the Firebase emulators (needs Java)
```

## License

[Apache-2.0](LICENSE)
