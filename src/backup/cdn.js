const fs = require('fs');
const path = require('path');
const { ZipArchive } = require('archiver');

async function backupCDN(backupDir = path.join(__dirname, '../../backups')) {
    await fs.promises.mkdir(backupDir, { recursive: true });

    const date = new Date().toISOString().replace(/[:.]/g, '-');
    const outputFile = path.join(backupDir, `mdb-cdn-backup-${date}.zip`);

    return new Promise((resolve, reject) => {
        const output = fs.createWriteStream(outputFile, { mode: 0o600 });
        const archive = new ZipArchive({
            zlib: { level: 9 }
        });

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

        output.on('close', () => {
            if (settled) return;
            settled = true;
            resolve(outputFile);
        });
        output.on('error', fail);
        archive.on('error', fail);

        archive.pipe(output);
        archive.directory(path.join(__dirname, '../../cdn'), false);
        archive.finalize();
    });
}

module.exports = { backupCDN };