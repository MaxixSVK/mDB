const SESSION_COOKIE_NAME = 'sessionToken';
const SESSION_COOKIE_MAX_AGE_MS = 365 * 24 * 60 * 60 * 1000;

function getSameSite() {
    const raw = (process.env.COOKIE_SAMESITE || 'lax').trim().toLowerCase();
    if (raw === 'lax' || raw === 'strict' || raw === 'none') {
        return raw;
    }
    return 'lax';
}

function getSessionCookieOptions() {
    const sameSite = getSameSite();
    const isSecure = process.env.COOKIE_SECURE
        ? process.env.COOKIE_SECURE.toLowerCase() === 'true'
        : process.env.ENV !== 'dev';

    const options = {
        httpOnly: true,
        secure: sameSite === 'none' ? true : isSecure,
        sameSite,
        path: '/'
    };

    if (process.env.COOKIE_DOMAIN) {
        options.domain = process.env.COOKIE_DOMAIN;
    }

    return options;
}

function setSessionCookie(res, token) {
    res.cookie(SESSION_COOKIE_NAME, token, {
        ...getSessionCookieOptions(),
        maxAge: SESSION_COOKIE_MAX_AGE_MS
    });
}

function clearSessionCookie(res) {
    res.clearCookie(SESSION_COOKIE_NAME, getSessionCookieOptions());
}

function parseCookieValue(cookieHeader, name) {
    if (typeof cookieHeader !== 'string' || !cookieHeader) return null;

    const pairs = cookieHeader.split(';');
    for (const pair of pairs) {
        const eqIndex = pair.indexOf('=');
        if (eqIndex === -1) continue;
        const key = pair.slice(0, eqIndex).trim();
        if (key !== name) continue;
        const rawValue = pair.slice(eqIndex + 1).trim();
        try {
            return decodeURIComponent(rawValue);
        } catch {
            return rawValue;
        }
    }

    return null;
}

function getSessionTokenFromRequest(req) {
    const authHeader = req.headers['authorization'];
    if (typeof authHeader === 'string' && authHeader.trim() && authHeader.trim() !== 'null' && authHeader.trim() !== 'undefined') {
        return authHeader.trim();
    }

    return parseCookieValue(req.headers.cookie, SESSION_COOKIE_NAME);
}

module.exports = {
    SESSION_COOKIE_NAME,
    getSessionCookieOptions,
    setSessionCookie,
    clearSessionCookie,
    parseCookieValue,
    getSessionTokenFromRequest
};
