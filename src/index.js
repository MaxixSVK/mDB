const express = require('express');
const cors = require('cors');
const mariadb = require('mariadb');
require('dotenv').config({ quiet: true });

const { automaticBackup } = require('./backup/automaticBackup');
const config = require('../config.json');
const package = require('../package.json');
const responseFormatter = require('./middleware/responseFormatter');
const securityHeaders = require('./middleware/securityHeaders');
const logger = require('./utils/logger');
const routes = require('./routes.json');

const app = express();
app.disable('x-powered-by');

if (process.env.TRUST_PROXY) {
    const raw = process.env.TRUST_PROXY.trim().toLowerCase();
    if (raw === 'true') {
        app.set('trust proxy', 1);
    } else if (/^\d+$/.test(raw)) {
        app.set('trust proxy', Number(raw));
    }
}

function getAllowedOrigins() {
    const origins = new Set();
    const isDev = process.env.ENV === 'dev';
    if (process.env.WEB_HOST) {
        const host = process.env.WEB_HOST.replace(/^https?:\/\//, '');
        origins.add(`https://${host}`);
        if (isDev) {
            origins.add(`http://${host}`);
        }
    }
    if (isDev && config.web?.port) {
        origins.add(`http://localhost:${config.web.port}`);
        origins.add(`http://127.0.0.1:${config.web.port}`);
    }
    if (process.env.ALLOWED_ORIGINS) {
        for (const origin of process.env.ALLOWED_ORIGINS.split(',')) {
            const trimmed = origin.trim();
            if (trimmed) origins.add(trimmed);
        }
    }
    return origins;
}

const allowedOrigins = getAllowedOrigins();

const pool = mariadb.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASS,
    database: process.env.DB_NAME,
    connectionLimit: 5
});

app.use(securityHeaders);
app.use(cors({
    origin(origin, callback) {
        if (!origin || allowedOrigins.has(origin)) {
            return callback(null, true);
        }
        return callback(null, false);
    },
    credentials: true
}));
app.use(express.json());
app.use(responseFormatter);

let endpoints = [];

routes.forEach(({ path, route }) => {
    const router = require(route)(pool);
    app.use(path, router);

    router.stack.forEach(middleware => {
        if (middleware.route) {
            const methods = Object.keys(middleware.route.methods).join(', ').toUpperCase();

            endpoints.push({
                method: methods,
                router: path,
                path: `${path}${middleware.route.path}`
            });
        }
    });
});

app.get('/', (req, res) => {
    res.success({ name: package.name, version: package.version }, 'API is running');
});

app.get('/docs', (req, res) => {
    res.success(endpoints);
});

app.use((req, res, next) => {
    res.empty();
});

app.use((err, req, res, next) => {
    logger.error(`500 Internal Server Error - ${err}`);
    res.error(500, 'Internal Server Error');
});

const startServer = async () => {
    let conn;
    try {
        conn = await pool.getConnection();
        logger.info('Database connection established');
        const server = app.listen(config.api.port, () => {
            logger.info(`API started on port ${config.api.port}`);
            logger.info(`Server version ${package.version}`);
            automaticBackup();
        });

        const shutdown = async (signal) => {
            logger.info(`Received ${signal}, shutting down gracefully...`);
            server.close(async () => {
                try {
                    await pool.end();
                    logger.info('Database pool closed');
                    process.exit(0);
                } catch (err) {
                    logger.error(`Error closing database pool: ${err}`);
                    process.exit(1);
                }
            });
        };

        process.on('SIGINT', () => shutdown('SIGINT'));
        process.on('SIGTERM', () => shutdown('SIGTERM'));
    } catch (err) {
        logger.error(`Error starting server: ${err}`);
        process.exit(1);
    } finally {
        if (conn) conn.release();
    }
};

startServer();