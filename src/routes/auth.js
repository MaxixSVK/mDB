const fs = require('fs');
const path = require('path');
const router = require('express').Router();
const bcrypt = require('bcrypt');
const UAParser = require('ua-parser-js');
require('dotenv').config({ quiet: true });

const logger = require('../utils/logger');
const { setSessionCookie } = require('../utils/sessionCookie');
const { createRateLimiter } = require('../middleware/rateLimiter');

const authRateLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 20,
    message: 'Too many authentication attempts, please try again later'
});

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function getSaltRounds() {
    const parsed = parseInt(process.env.SALT_ROUNDS, 10);
    return Number.isInteger(parsed) && parsed >= 4 && parsed <= 15 ? parsed : 10;
}

module.exports = function (pool) {
    const config = require('../../config.json');

    const sendEmail = require('../utils/sendEmail');
    const newAccountLog = require('../utils/accountLogs');
    const createSessionToken = require('../utils/createSessionToken');

    router.post('/register', authRateLimiter, async (req, res, next) => {
        let conn;
        let inTransaction = false;
        try {
            const { username, email, password, forcebetaregistration } = req.body;

            // Temporarily disable registration
            if (!process.env.FORCE_REGISTRATION || forcebetaregistration !== process.env.FORCE_REGISTRATION) {
                return res.error(403, 'Registration is disabled');
            }

            if (typeof username !== 'string' || !username.trim() ||
                typeof email !== 'string' || !email.trim() ||
                typeof password !== 'string' || !password) {
                return res.error(400, 'Username, email, and password are required');
            }

            const cleanUsername = username.trim();
            const cleanEmail = email.trim();
            if (cleanUsername.length > 50) {
                return res.error(400, 'Username must be at most 50 characters');
            }
            if (cleanEmail.length > 100 || !EMAIL_REGEX.test(cleanEmail)) {
                return res.error(400, 'Please provide a valid email address');
            }
            if (password.length > 128) {
                return res.error(400, 'Password must be at most 128 characters');
            }

            const passwordHash = await bcrypt.hash(password, getSaltRounds());
            const userAgent = req.headers['user-agent'] || '';
            const ipAddress = req.ip || req.socket.remoteAddress || '';

            conn = await pool.getConnection();
            await conn.beginTransaction();
            inTransaction = true;

            const [existingUsername] = await conn.query(
                'SELECT id FROM users WHERE username = ?',
                [cleanUsername]
            );

            if (existingUsername) {
                await conn.rollback();
                inTransaction = false;
                return res.error(409, 'Username is already associated with another account');
            }

            const [existingEmail] = await conn.query(
                'SELECT id FROM users WHERE email = ?',
                [cleanEmail]
            );

            if (existingEmail) {
                await conn.rollback();
                inTransaction = false;
                return res.error(409, 'Email is already associated with another account');
            }

            const result = await conn.query(
                'INSERT INTO users (username, email, password_hash) VALUES (?, ?, ?)',
                [cleanUsername, cleanEmail, passwordHash]
            );

            const userId = Number(result.insertId);
            const sessionToken = await createSessionToken(userId, userAgent, ipAddress, pool, conn);

            await conn.commit();
            inTransaction = false;

            setSessionCookie(res, sessionToken);
            res.success({ sessionToken }, 'Registration successful');

            if (config.api.email.enabled) {
                (async () => {
                    const emailSubject = `Welcome to mDB, ${username}!`;
                    const year = new Date().getFullYear();

                    const textTemplate = await fs.promises.readFile(path.join(__dirname, '../emailTemplates/registration.txt'), 'utf8');
                    const emailText = textTemplate
                        .replace('{{username}}', username)
                        .replace('{{year}}', year)
                        .replace('{{webUrl}}', 'https://' + process.env.WEB_HOST);

                    const htmlTemplate = await fs.promises.readFile(path.join(__dirname, '../emailTemplates/registration.html'), 'utf8');
                    const emailHtml = htmlTemplate
                        .replace('{{username}}', username)
                        .replace('{{year}}', year)
                        .replace('{{webUrl}}', 'https://' + process.env.WEB_HOST);

                    await sendEmail(email, emailSubject, emailText, emailHtml);
                })().catch(emailErr => logger.error(`Failed to send registration email: ${emailErr}`));
            }
        } catch (err) {
            if (conn && inTransaction) await conn.rollback();
            next(err);
        } finally {
            if (conn) conn.release();
        }
    });

    router.post('/login', authRateLimiter, async (req, res, next) => {
        let conn;
        try {
            const { account, password } = req.body;
            if (typeof account !== 'string' || !account || typeof password !== 'string' || !password) {
                return res.error(400, 'Account and password are required');
            }

            const userAgent = req.headers['user-agent'] || '';
            const ipAddress = req.ip || req.socket.remoteAddress || '';

            conn = await pool.getConnection();
            const [user] = await conn.query(
                'SELECT id, username, email, password_hash FROM users WHERE username = ? OR email = ?',
                [account, account]
            );

            if (!user) {
                return res.error(401, 'Invalid username or password');
            }

            const validPassword = await bcrypt.compare(password, user.password_hash);
            if (!validPassword) {
                newAccountLog(user.id, 'login', false, ipAddress, userAgent, pool, conn)
                    .catch(logErr => logger.error(`Failed to log failed login: ${logErr}`));
                return res.error(401, 'Invalid username or password');
            }

            const sessionToken = await createSessionToken(user.id, userAgent, ipAddress, pool, conn);
            setSessionCookie(res, sessionToken);
            res.success({ sessionToken }, 'Login successful');

            newAccountLog(user.id, 'login', true, ipAddress, userAgent, pool)
                .catch(logErr => logger.error(`Failed to log successful login: ${logErr}`));

            if (config.api.email.enabled) {
                (async () => {
                    const emailSubject = 'New Login to mDB';
                    const year = new Date().getFullYear();
                    const loginTime = new Date().toISOString().replace('T', ' ').replace('Z', '') + ' UTC';

                    const parser = new UAParser(userAgent);
                    const deviceInfo = `${parser.getBrowser().name} on ${parser.getOS().name}`;

                    const textTemplate = await fs.promises.readFile(path.join(__dirname, '../emailTemplates/login.txt'), 'utf8');
                    const emailText = textTemplate
                        .replace('{{username}}', user.username)
                        .replace('{{ipAddress}}', ipAddress)
                        .replace('{{userAgent}}', deviceInfo)
                        .replace('{{loginTime}}', loginTime)
                        .replace('{{year}}', year)
                        .replace('{{webUrl}}', 'https://' + process.env.WEB_HOST);

                    const htmlTemplate = await fs.promises.readFile(path.join(__dirname, '../emailTemplates/login.html'), 'utf8');
                    const emailHtml = htmlTemplate
                        .replace('{{username}}', user.username)
                        .replace('{{ipAddress}}', ipAddress)
                        .replace('{{userAgent}}', deviceInfo)
                        .replace('{{loginTime}}', loginTime)
                        .replace('{{year}}', year)
                        .replace('{{webUrl}}', 'https://' + process.env.WEB_HOST);

                    await sendEmail(user.email, emailSubject, emailText, emailHtml);
                })().catch(emailErr => logger.error(`Failed to send login email: ${emailErr}`));
            }
        } catch (err) {
            next(err);
        } finally {
            if (conn) conn.release();
        }
    });

    return router;
};