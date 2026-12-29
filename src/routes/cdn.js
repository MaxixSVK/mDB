const fs = require('fs');
const path = require('path');
const router = require('express').Router();
const sanitize = require('sanitize-filename');
const sharp = require('sharp');
const { createRateLimiter } = require('../middleware/rateLimiter');

const uploadRateLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 30,
    message: 'Too many uploads, please try again later'
});

async function safeUnlink(filePath) {
    if (!filePath) return;
    try {
        await fs.promises.unlink(filePath);
    } catch (err) {
        if (err.code !== 'ENOENT') throw err;
    }
}

function handleSingleUpload(uploadMiddleware) {
    return (req, res, next) => {
        uploadMiddleware.single('image')(req, res, (err) => {
            if (err) {
                if (err.code === 'LIMIT_FILE_SIZE') {
                    return res.error(400, 'Image exceeds maximum size of 10 MB');
                }
                if (err.status === 400) {
                    return res.error(400, err.message);
                }
                return next(err);
            }
            next();
        });
    };
}

module.exports = function (pool) {
    const requireAuth = require('../middleware/checkToken')(pool, 'auth');
    const viewAuth = require('../middleware/checkToken')(pool, 'viewOnly');

    const newlibraryLog = require('../utils/libraryLogs');
    const {
        createLibraryStorage,
        createPfpStorage,
        createUploadMiddleware
    } = require('../utils/cdnStorage');
    const uploadLibraryImage = createUploadMiddleware(createLibraryStorage());
    const uploadUserPFP = createUploadMiddleware(createPfpStorage());

    router.get('/library/:filename', viewAuth, async (req, res, next) => {
        let conn;
        try {
            const filename = sanitize(req.params.filename);
            const dir = path.resolve(__dirname, '../../cdn/library');
            const normalizedPath = path.resolve(dir, filename);
            const quality = req.query.q;

            if (!filename || !normalizedPath.startsWith(dir + path.sep) || !fs.existsSync(normalizedPath)) {
                return res.empty();
            }

            // Always allow the default fallback image
            if (filename === '404.avif') {
                res.setHeader('Cache-Control', 'public, max-age=3600');
                return res.sendImage(normalizedPath, quality);
            }

            const match = filename.match(/^(s|b)-(\d+)\.png$/);
            if (!match) {
                return res.empty();
            }

            const [, prefix, idStr] = match;
            const table = prefix === 's' ? 'series' : 'books';
            const idCol = prefix === 's' ? 'series_id' : 'book_id';

            conn = await pool.getConnection();
            const [owner] = await conn.query(
                `SELECT u.id AS user_id, u.public
                 FROM ${conn.escapeId(table)} t
                 JOIN users u ON u.id = t.user_id
                 WHERE t.${conn.escapeId(idCol)} = ?`,
                [Number(idStr)]
            );

            if (!owner) {
                return res.empty();
            }

            if (!owner.public && Number(req.userId) !== Number(owner.user_id)) {
                return res.restricted();
            }

            res.setHeader('Cache-Control', owner.public ? 'public, max-age=3600' : 'private, max-age=300');
            res.sendImage(normalizedPath, quality);
        } catch (err) {
            next(err);
        } finally {
            if (conn) conn.release();
        }
    });

    router.post('/library/upload', uploadRateLimiter, requireAuth, handleSingleUpload(uploadLibraryImage), async (req, res, next) => {
        const oldPath = req.file?.path;
        let conn;
        try {
            if (!req.file) {
                return res.error(400, 'Image file is required');
            }

            const { type, id } = req.body;
            if (type !== 'series' && type !== 'book') {
                return res.error(400, 'Invalid type');
            }

            const numericId = Number(id);
            if (!Number.isInteger(numericId) || numericId <= 0) {
                return res.error(400, 'Invalid id');
            }

            conn = await pool.getConnection();

            const parentTable = type === 'series' ? 'series' : 'books';
            const parentKey = type === 'series' ? 'series_id' : 'book_id';

            const parentDataQuery = `SELECT ${conn.escapeId(parentKey)} FROM ${conn.escapeId(parentTable)} WHERE ${conn.escapeId(parentKey)} = ? AND user_id = ?`;
            const [parentData] = await conn.query(parentDataQuery, [numericId, req.userId]);
            if (!parentData) {
                return res.error(400, `Cannot find ${parentTable} with id ${numericId} for user ${req.userId}`);
            }

            const newFileName = type === 'series' ? `s-${numericId}.png` : `b-${numericId}.png`;
            const newPath = path.join(path.dirname(oldPath), newFileName);

            try {
                await sharp(oldPath).png().toFile(newPath);
            } catch {
                return res.error(400, 'Invalid or corrupted image file');
            }

            await conn.query(
                `UPDATE ${conn.escapeId(parentTable)} SET img = ? WHERE ${conn.escapeId(parentKey)} = ? AND user_id = ?`,
                [true, numericId, req.userId]
            );

            await newlibraryLog(req.userId, 'new', 'images', numericId, null, { file: newFileName }, pool, conn);
            res.success({ file: newFileName }, 'File uploaded.');
        } catch (err) {
            next(err);
        } finally {
            if (conn) conn.release();
            await safeUnlink(oldPath).catch(() => {});
        }
    });

    router.get('/users/pfp/:filename', viewAuth, async (req, res, next) => {
        let conn;
        try {
            const filename = sanitize(req.params.filename);
            const dir = path.resolve(__dirname, '../../cdn/users/pfp');
            const normalizedPath = path.resolve(dir, filename);
            const quality = req.query.q;

            if (!filename || !normalizedPath.startsWith(dir + path.sep) || !fs.existsSync(normalizedPath)) {
                return res.empty();
            }

            const match = filename.match(/^u-(\d+)\.png$/);
            if (!match) {
                return res.empty();
            }

            const ownerId = Number(match[1]);
            conn = await pool.getConnection();
            const [owner] = await conn.query(
                'SELECT id, public FROM users WHERE id = ?',
                [ownerId]
            );

            if (!owner) {
                return res.empty();
            }

            if (!owner.public && Number(req.userId) !== Number(owner.id)) {
                return res.restricted();
            }

            res.setHeader('Cache-Control', owner.public ? 'public, max-age=3600' : 'private, max-age=300');
            res.sendImage(normalizedPath, quality);
        } catch (err) {
            next(err);
        } finally {
            if (conn) conn.release();
        }
    });

    router.post('/users/pfp/upload', uploadRateLimiter, requireAuth, handleSingleUpload(uploadUserPFP), async (req, res, next) => {
        const oldPath = req.file?.path;
        let conn;
        try {
            if (!req.file) {
                return res.error(400, 'Image file is required');
            }

            const newFileName = `u-${req.userId}.png`;
            const newPath = path.join(path.dirname(oldPath), newFileName);

            try {
                await sharp(oldPath).png().toFile(newPath);
            } catch {
                return res.error(400, 'Invalid or corrupted image file');
            }

            conn = await pool.getConnection();
            await conn.query(
                'UPDATE users SET pfp = ? WHERE id = ?',
                [true, req.userId]
            );

            res.success({ file: newFileName }, 'File uploaded.');
        } catch (err) {
            next(err);
        } finally {
            if (conn) conn.release();
            await safeUnlink(oldPath).catch(() => {});
        }
    });

    return router;
};