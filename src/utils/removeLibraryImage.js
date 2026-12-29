const fs = require('fs');
const path = require('path');

async function removeLibraryImage(userId, type, id, pool, existingConn = null) {
    const newlibraryLog = require('../utils/libraryLogs');

    const filename = type === 'series' ? `s-${id}.png` : `b-${id}.png`;
    const filePath = path.join(__dirname, '../../cdn/library', filename);

    try {
        await fs.promises.unlink(filePath);
    } catch (err) {
        if (err.code !== 'ENOENT') throw err;
    }

    await newlibraryLog(userId, 'delete', 'images', id, { file: filename }, null, pool, existingConn);
}

module.exports = removeLibraryImage;