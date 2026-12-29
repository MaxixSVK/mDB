const fs = require('fs');
const path = require('path');
const router = require('express').Router();
const bcrypt = require('bcrypt');
const { ZipArchive } = require('archiver');
const logger = require('../utils/logger');
const { clearSessionCookie } = require('../utils/sessionCookie');
const { createRateLimiter } = require('../middleware/rateLimiter');

const exportRateLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 5,
    message: 'Too many export requests, please try again later'
});

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function getSaltRounds() {
    const parsed = parseInt(process.env.SALT_ROUNDS, 10);
    return Number.isInteger(parsed) && parsed >= 4 && parsed <= 15 ? parsed : 10;
}

function parseIdList(value) {
    if (Array.isArray(value)) return value;
    if (typeof value === 'string') {
        try {
            const parsed = JSON.parse(value);
            return Array.isArray(parsed) ? parsed : [];
        } catch {
            return [];
        }
    }
    return [];
}

async function safeUnlink(filePath) {
    try {
        await fs.promises.unlink(filePath);
    } catch (err) {
        if (err.code !== 'ENOENT') throw err;
    }
}

module.exports = function (pool) {
    const validateToken = require('../middleware/checkToken')(pool, 'auth');
    const requireAdditionalSecurity = require('../middleware/requireAdditionalSecurity')(pool);
    router.use(validateToken);

    const config = require('../../config.json');

    const sendEmail = require('../utils/sendEmail');
    const newAccountLog = require('../utils/accountLogs');
    const getUserFiles = require('../utils/getUserFiles');

    router.get('/', async (req, res, next) => {
        let conn;
        try {
            conn = await pool.getConnection();
            const [user] = await conn.query(
                'SELECT id, username, email, public, pfp FROM users WHERE id = ?',
                [req.userId]
            );

            res.success(user);
        } catch (err) {
            next(err);
        } finally {
            if (conn) conn.release();
        }
    });

    router.get('/session', async (req, res, next) => {
        let session = {
            id: req.sessionId,
            userAgent: req.userAgent,
            ipAddress: req.ipAddress
        }

        res.success(session);
    });

    router.get('/sessions', async (req, res, next) => {
        let conn;
        try {
            conn = await pool.getConnection();
            const data = await conn.query(
                'SELECT id, created_at, user_agent, ip_address FROM sessions WHERE user_id = ? AND expires_at > NOW()',
                [req.userId]
            );

            res.success(data);
        } catch (err) {
            next(err);
        } finally {
            if (conn) conn.release();
        }
    });

    router.post('/logout', async (req, res, next) => {
        let conn;
        try {
            conn = await pool.getConnection();
            const sessionToDestroy = req.body.sessionId || req.sessionId;
            const result = await conn.query(
                'DELETE FROM sessions WHERE user_id = ? AND id = ?',
                [req.userId, sessionToDestroy]
            );

            if (result.affectedRows === 0) {
                return res.empty();
            }

            if (Number(sessionToDestroy) === Number(req.sessionId)) {
                clearSessionCookie(res);
            }
            await newAccountLog(req.userId, 'logout', true, req.ipAddress, req.userAgent, pool, conn);
            res.success(null, 'Session destroyed successfully');
        } catch (err) {
            next(err);
        } finally {
            if (conn) conn.release();
        }
    });

    router.put('/change-password', requireAdditionalSecurity, async (req, res, next) => {
        let conn;
        try {
            if (typeof req.body.newPassword !== 'string' || !req.body.newPassword || req.body.newPassword.length > 128) {
                return res.error(400, 'New password must be between 1 and 128 characters');
            }

            conn = await pool.getConnection();
            const hashedPassword = await bcrypt.hash(req.body.newPassword, getSaltRounds());
            await conn.query(
                'UPDATE users SET password_hash = ? WHERE id = ?',
                [hashedPassword, req.userId]
            );
            await conn.query(
                'DELETE FROM sessions WHERE user_id = ? AND id != ?',
                [req.userId, req.sessionId]
            );

            await newAccountLog(req.userId, 'change_password', true, req.ipAddress, req.userAgent, pool, conn);
            res.success(null, 'Password changed successfully');
        } catch (err) {
            next(err);
        } finally {
            if (conn) conn.release();
        }
    });

    router.put('/change-username', requireAdditionalSecurity, async (req, res, next) => {
        let conn;
        try {
            const newUsername = typeof req.body.newUsername === 'string' ? req.body.newUsername.trim() : '';
            if (!newUsername || newUsername.length > 50) {
                return res.error(400, 'Username must be between 1 and 50 characters');
            }

            conn = await pool.getConnection();
            const [usernameInUse] = await conn.query(
                'SELECT id FROM users WHERE username = ?',
                [newUsername]
            );

            if (usernameInUse) {
                return res.error(409, 'Username is already associated with another account');
            }

            await conn.query(
                'UPDATE users SET username = ? WHERE id = ?',
                [newUsername, req.userId]
            );

            await newAccountLog(req.userId, 'change_username', true, req.ipAddress, req.userAgent, pool, conn);
            res.success(null, 'Username changed successfully');
        } catch (err) {
            next(err);
        } finally {
            if (conn) conn.release();
        }
    });

    router.put('/change-email', requireAdditionalSecurity, async (req, res, next) => {
        let conn;
        try {
            const newEmail = typeof req.body.newEmail === 'string' ? req.body.newEmail.trim() : '';
            if (!newEmail || newEmail.length > 100 || !EMAIL_REGEX.test(newEmail)) {
                return res.error(400, 'Please provide a valid email address');
            }

            conn = await pool.getConnection();
            const [emailInUse] = await conn.query(
                'SELECT id FROM users WHERE email = ?',
                [newEmail]
            );

            if (emailInUse) {
                return res.error(409, 'Email is already associated with another account');
            }

            await conn.query(
                'UPDATE users SET email = ? WHERE id = ?',
                [newEmail, req.userId]
            );

            await newAccountLog(req.userId, 'change_email', true, req.ipAddress, req.userAgent, pool, conn);
            res.success(null, 'Email changed successfully');
        } catch (err) {
            next(err);
        } finally {
            if (conn) conn.release();
        }
    });

    router.put('/pfp/reset', async (req, res, next) => {
        let conn;
        try {
            conn = await pool.getConnection();
            await conn.query(
                'UPDATE users SET pfp = FALSE WHERE id = ?',
                [req.userId]
            );

            const fileName = `u-${req.userId}.png`;
            const filePath = path.join(__dirname, '../../cdn/users/pfp', fileName);

            await safeUnlink(filePath);

            res.success(null, 'Profile picture reset successfully');
        } catch (err) {
            next(err);
        } finally {
            if (conn) conn.release();
        }
    });

    router.put('/public-status', async (req, res, next) => {
        let conn;
        try {
            const public = req.body.public ? 1 : 0;
            conn = await pool.getConnection();
            await conn.query(
                'UPDATE users SET public = ? WHERE id = ?',
                [public, req.userId]
            );
            res.success({ public }, 'Profile public status updated');
        } catch (err) {
            next(err);
        } finally {
            if (conn) conn.release();
        }
    });

    router.get('/logs/auth', async (req, res, next) => {
        let conn;
        try {
            conn = await pool.getConnection();
            const logs = await conn.query(
                'SELECT type, success, ip_address, user_agent, created_at FROM account_logs WHERE user_id = ? ORDER BY created_at DESC',
                [req.userId]
            );

            res.success(logs);
        } catch (err) {
            next(err);
        } finally {
            if (conn) conn.release();
        }
    });

    router.get('/logs/changes', async (req, res, next) => {
        let conn;
        try {
            conn = await pool.getConnection();
            const logs = await conn.query(
                "SELECT type, success, ip_address, user_agent, created_at FROM account_logs WHERE user_id = ? AND type IN ('change_password', 'change_email', 'change_username') ORDER BY created_at DESC",
                [req.userId]
            );

            res.success(logs);
        } catch (err) {
            next(err);
        } finally {
            if (conn) conn.release();
        }
    });

    router.get('/export', exportRateLimiter, async (req, res, next) => {
        let conn;
        try {
            conn = await pool.getConnection();

            const [user] = await conn.query(
                'SELECT username, email, public, pfp, created_at FROM users WHERE id = ?',
                [req.userId]
            );

            const sessions = await conn.query(
                'SELECT created_at, expires_at, user_agent, ip_address FROM sessions WHERE user_id = ?',
                [req.userId]
            );

            const accountLogs = await conn.query(
                'SELECT type, success, ip_address, user_agent, created_at FROM account_logs WHERE user_id = ? ORDER BY created_at DESC',
                [req.userId]
            );

            const libraryLogs = await conn.query(
                'SELECT change_type, resource_type, resource_id, old_data, new_data, created_at FROM library_logs WHERE user_id = ? ORDER BY created_at DESC',
                [req.userId]
            );

            const authors = await conn.query(
                'SELECT author_id, name, bio FROM authors WHERE user_id = ?',
                [req.userId]
            );

            const series = await conn.query(
                'SELECT series_id, author_id, name, img, format, status FROM series WHERE user_id = ?',
                [req.userId]
            );

            const books = await conn.query(
                'SELECT book_id, series_id, name, isbn, started_reading, ended_reading, img, current_page, total_pages FROM books WHERE user_id = ?',
                [req.userId]
            );

            const chapters = await conn.query(
                'SELECT chapter_id, book_id, name, date FROM chapters WHERE user_id = ?',
                [req.userId]
            );

            const files = await getUserFiles(req.userId, pool, conn);

            const exportData = {
                exportDate: new Date().toISOString(),
                exportVersion: '1.0',
                user: user,
                sessions: sessions,
                accountLogs: accountLogs,
                libraryLogs: libraryLogs,
                library: {
                    authors: authors,
                    series: series,
                    books: books,
                    chapters: chapters
                },
            };

            const zipFileName = `mdb-export-user-${req.userId}-${Date.now()}.zip`;
            res.setHeader('Content-Type', 'application/zip');
            res.setHeader('Content-Disposition', `attachment; filename="${zipFileName}"`);

            const archive = new ZipArchive({
                zlib: { level: 9 }
            });

            const archivePromise = new Promise((resolve, reject) => {
                archive.on('error', reject);
                res.on('close', resolve);
                res.on('error', reject);
                res.on('finish', resolve);
            });

            archive.pipe(res);
            archive.append(JSON.stringify(exportData, null, 2), { name: 'data.json' });

            if (user?.pfp) {
                const pfpPath = path.join(__dirname, '../../cdn/users/pfp', `u-${req.userId}.png`);
                if (fs.existsSync(pfpPath)) {
                    archive.file(pfpPath, { name: 'files/profile-picture.png' });
                }
            }

            for (const seriesId of parseIdList(files?.series)) {
                const seriesImgPath = path.join(__dirname, '../../cdn/library', `s-${seriesId}.png`);
                if (fs.existsSync(seriesImgPath)) {
                    archive.file(seriesImgPath, { name: `files/series/s-${seriesId}.png` });
                }
            }

            for (const bookId of parseIdList(files?.books)) {
                const bookImgPath = path.join(__dirname, '../../cdn/library', `b-${bookId}.png`);
                if (fs.existsSync(bookImgPath)) {
                    archive.file(bookImgPath, { name: `files/books/b-${bookId}.png` });
                }
            }

            await archive.finalize();
            await archivePromise;
        } catch (err) {
            if (!res.headersSent) {
                next(err);
            } else {
                logger.error(`Error streaming account export: ${err}`);
                res.end();
            }
        } finally {
            if (conn) conn.release();
        }
    });

    router.delete('/delete', requireAdditionalSecurity, async (req, res, next) => {
        let conn;
        try {
            conn = await pool.getConnection();

            const [user] = await conn.query(
                'SELECT username, email FROM users WHERE id = ?',
                [req.userId]
            );

            const userFiles = await getUserFiles(req.userId, pool, conn);

            const deleteUserQuery = 'DELETE FROM users WHERE id = ?';
            await conn.query(deleteUserQuery, [req.userId]);

            for (const seriesId of parseIdList(userFiles?.series)) {
                await safeUnlink(path.join(__dirname, '../../cdn/library', `s-${seriesId}.png`));
            }

            for (const bookId of parseIdList(userFiles?.books)) {
                await safeUnlink(path.join(__dirname, '../../cdn/library', `b-${bookId}.png`));
            }

            await safeUnlink(path.join(__dirname, '../../cdn/users/pfp', `u-${req.userId}.png`));

            clearSessionCookie(res);
            res.success(null, 'Account deleted successfully');

            if (config.api.email.enabled && user) {
                (async () => {
                    const email = user.email;
                    const emailSubject = 'Your mDB Account Has Been Deleted';
                    const year = new Date().getFullYear();

                    const textTemplate = await fs.promises.readFile(path.join(__dirname, '../emailTemplates/delete.txt'), 'utf8');
                    const emailText = textTemplate
                        .replace('{{username}}', user.username)
                        .replace('{{year}}', year);

                    const htmlTemplate = await fs.promises.readFile(path.join(__dirname, '../emailTemplates/delete.html'), 'utf8');
                    const emailHtml = htmlTemplate
                        .replace('{{username}}', user.username)
                        .replace('{{year}}', year);

                    await sendEmail(email, emailSubject, emailText, emailHtml);
                })().catch(emailErr => logger.error(`Failed to send deletion email: ${emailErr}`));
            }
        } catch (err) {
            next(err);
        } finally {
            if (conn) conn.release();
        }
    });

    return router;
};