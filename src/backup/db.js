const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

async function backupDatabase(includeSensitiveTables, backupDir = path.join(__dirname, '../../backups')) {
    await fs.promises.mkdir(backupDir, { recursive: true });

    const date = new Date().toISOString().replace(/[:.]/g, '-');
    const outputFile = path.join(backupDir, `mdb-db-backup-${date}.sql`);
    const excludedTables = ['users', 'sessions'];

    const args = [];
    if (process.env.DB_HOST) {
        args.push('-h', process.env.DB_HOST);
    }
    args.push('-u', process.env.DB_USER);

    if (!includeSensitiveTables) {
        for (const table of excludedTables) {
            args.push(`--ignore-table=${process.env.DB_NAME}.${table}`);
        }
    }

    args.push(process.env.DB_NAME);

    return new Promise((resolve, reject) => {
        const output = fs.createWriteStream(outputFile, { mode: 0o600 });
        const env = { ...process.env, MYSQL_PWD: process.env.DB_PASS || '' };
        const dump = spawn('mariadb-dump', args, { env, stdio: ['ignore', 'pipe', 'pipe'] });

        let stderr = '';
        let settled = false;

        const fail = (err) => {
            if (settled) return;
            settled = true;
            const cleanup = () => {
                fs.promises.unlink(outputFile)
                    .catch(() => {})
                    .finally(() => reject(err));
            };
            if (output.closed || output.destroyed) {
                cleanup();
            } else {
                output.once('close', cleanup);
                output.destroy();
            }
        };

        dump.stderr.on('data', (chunk) => {
            stderr += chunk.toString();
        });

        dump.on('error', fail);
        output.on('error', fail);
        dump.stdout.pipe(output);

        dump.on('close', (code) => {
            if (code !== 0) {
                return fail(new Error(`mariadb-dump exited with code ${code}: ${stderr.trim()}`));
            }
            output.end(() => {
                if (settled) return;
                settled = true;
                resolve(outputFile);
            });
        });
    });
}

module.exports = { backupDatabase };