'use strict';

// V2/V3 HTTP surface for the isolated stream, long-poll, keyframe and batch
// routes. The adapter only forwards to the service; it owns no permission rule
// and is not mounted anywhere by default. Tokens travel only in memory for the
// lifetime of a session and are never written to a response or log.

const { SNAPSHOT_FRESH_MS } = require('./frame-watchdog');

const MAX_BODY = 64 * 1024;

function sendJson(res, status, body, headers = {}) {
    const payload = JSON.stringify(body);
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(payload),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        ...headers,
    });
    res.end(payload);
}

function sendError(res, status, code, message = code, headers = {}) {
    sendJson(res, status, { ok: false, code, message }, headers);
}

function bearer(req) {
    const header = req.headers && req.headers.authorization;
    if (typeof header !== 'string') return null;
    const match = /^Bearer ([^\s]{1,512})$/.exec(header);
    return match ? match[1] : null;
}

function readJson(req, limit = MAX_BODY) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        req.on('data', (chunk) => {
            size += chunk.length;
            if (size > limit) {
                reject(Object.assign(new Error('body too large'), { code: 'BODY_TOO_LARGE' }));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => {
            try {
                const text = Buffer.concat(chunks).toString('utf8');
                resolve(text.length === 0 ? {} : JSON.parse(text));
            } catch {
                reject(Object.assign(new Error('invalid json'), { code: 'INVALID_JSON' }));
            }
        });
        req.on('error', reject);
    });
}

function frameHeaders(frame) {
    return {
        'X-Bridge-Frame-Seq': String(frame.frameSeq),
        'X-Bridge-Frame-Complete': 'true',
        'X-Bridge-Frame-Fresh': 'true',
        'X-Bridge-Stale': 'false',
        'X-Bridge-Encoding-Source': frame.encodingSource,
        'X-Bridge-Frame-Codec': frame.codec,
        'X-Bridge-Frame-Captured-At': frame.capturedAt === null ? '' : String(frame.capturedAt),
    };
}

function frameBody(frame) {
    return {
        ok: true,
        frameSeq: frame.frameSeq,
        capturedAt: frame.capturedAt,
        width: frame.width,
        height: frame.height,
        ...(frame.encodedHeight ? {encodedHeight:frame.encodedHeight} : {}),
        codec: frame.codec,
        encodingSource: frame.encodingSource,
        keyframe: frame.keyframe,
        data: frame.data.toString('base64'),
    };
}

function accessError(res, code) {
    const status = code === 'SESSION_NOT_FOUND' ? 404
        : code === 'TOKEN_MISMATCH' || code === 'TOKEN_UNBOUND' ? 401
            : code === 'ENTITLEMENT_EXPIRED' || code === 'ENTITLEMENT_REQUIRED' || code === 'ENTITLEMENT_DOWNGRADED' ? 403
                : 403;
    sendError(res, status, code);
}

function createVideoHttpAdapter(options = {}) {
    const service = options.service;
    const clock = typeof options.clock === 'function' ? options.clock : Date.now;
    const maxBody = Number.isSafeInteger(options.maxBody) ? options.maxBody : MAX_BODY;
    const tickMs = Number.isSafeInteger(options.tickMs) && options.tickMs >= 50 ? options.tickMs : 250;
    const heartbeatMs = Number.isSafeInteger(options.heartbeatMs) && options.heartbeatMs >= 1000 ? options.heartbeatMs : 15000;
    if (!service || typeof service.open !== 'function') throw new TypeError('service required');

    const cleanups = new Set();
    let droppedFrames = 0;
    let ticker = null;
    if (options.ticker !== false) {
        ticker = setInterval(() => { try { service.tick(); } catch { /* tick never breaks the server */ } }, tickMs);
        if (typeof ticker.unref === 'function') ticker.unref();
    }

    function access(sessionId, req) {
        const token = bearer(req);
        if (!token) return { ok: false, code: 'TOKEN_UNBOUND' };
        const result = service.hub.checkAccess(sessionId, token);
        return result;
    }

    async function routeOpen(req, res) {
        if (!bearer(req)) return sendError(res, 401, 'TOKEN_UNBOUND');
        let body;
        try { body = await readJson(req, maxBody); } catch (error) { return sendError(res, 400, error.code || 'INVALID_JSON'); }
        const result = service.open({
            sessionId: body.sessionId,
            deviceId: body.deviceId,
            generation: body.generation,
            token: bearer(req),
            mode: body.mode,
        });
        if (!result.ok) {
            const status = result.code === 'VIDEO_STREAM_DISABLED' ? 409
                : result.code === 'TOKEN_UNBOUND' || result.code === 'AUTH_UNAVAILABLE' ? 401 : 403;
            return sendError(res, status, result.code);
        }
        return sendJson(res, 200, result);
    }

    async function routeFrame(req, res, sessionId, url) {
        const auth = access(sessionId, req);
        if (!auth.ok) return accessError(res, auth.code);
        const afterSeq = Number.parseInt(url.searchParams.get('afterSeq') || '0', 10);
        const waitMs = Number.parseInt(url.searchParams.get('waitMs') || '5000', 10);
        if (auth.mode === 'snapshot') {
            const frame = service.hub.latest(sessionId, 0);
            if (!frame) return sendError(res, 503, 'NO_FRAME');
            const age = frame.capturedAt === null ? null : clock() - frame.capturedAt;
            if (age !== null && (age < 0 || age > SNAPSHOT_FRESH_MS)) {
                return sendError(res, 503, 'FRAME_STALE', 'snapshot frame outside freshness window', { 'X-Bridge-Frame-Seq': String(frame.frameSeq) });
            }
            return sendJson(res, 200, { ...frameBody(frame), snapshot: true, frameAgeMs: age }, frameHeaders(frame));
        }
        // An abandoned long poll must release its waiter before the next frame
        // (or the full timeout), especially during mobile network switches.
        const abort = new AbortController();
        const onClose = () => abort.abort();
        res.once('close', onClose);
        let outcome;
        try {
            outcome = await service.hub.waitFrame(sessionId, afterSeq, waitMs, abort.signal);
        } finally {
            res.removeListener('close', onClose);
        }
        if (abort.signal.aborted || res.writableEnded || res.destroyed) return;
        if (outcome.closed) return sendError(res, 410, outcome.code || 'SESSION_CLOSED');
        if (outcome.timeout) return sendJson(res, 200, { ok: false, timeout: true, code: 'FRAME_WAIT_TIMEOUT', frameSeq: outcome.frameSeq });
        return sendJson(res, 200, frameBody(outcome), frameHeaders(outcome));
    }

    function routeStream(req, res, sessionId, url) {
        const auth = access(sessionId, req);
        if (!auth.ok) return accessError(res, auth.code);
        if (auth.mode !== 'stream') return sendError(res, 409, 'SNAPSHOT_ONLY', 'ordinary/trial sessions use the snapshot route');
        const format = url.searchParams.get('format') || 'ndjson';
        if (!['ndjson', 'mjpeg'].includes(format)) return sendError(res, 400, 'UNSUPPORTED_FORMAT');
        const afterSeq = Number.parseInt(url.searchParams.get('afterSeq') || '0', 10);
        const boundary = `qfr-frame-${sessionId}-${Date.now().toString(16)}`;
        const pendingFrames = [];
        let closed = false;
        let flushing = false;
        let backpressured = false;
        let lastSeq = Number.isSafeInteger(afterSeq) ? afterSeq : 0;
        let heartbeatTimer = null;
        const onDrain = () => {
            backpressured = false;
            flush();
        };

        const onRequestClose = () => { if (!req.complete) cleanup(); };
        const cleanup = () => {
            if (closed) return;
            closed = true;
            pendingFrames.length = 0;
            detachConsumer();
            detachEvents();
            if (heartbeatTimer) clearInterval(heartbeatTimer);
            res.removeListener('drain', onDrain);
            req.removeListener('aborted', cleanup);
            req.removeListener('close', onRequestClose);
            res.removeListener('close', cleanup);
            res.removeListener('error', cleanup);
            cleanups.delete(cleanup);
            if (!res.writableEnded && !res.destroyed) res.end();
        };
        cleanups.add(cleanup);

        // Returns false when the socket buffer is full and the caller must wait
        // for 'drain'. Control events may ignore the result; frame delivery uses
        // it to drop stale frames instead of queueing pixels behind the socket.
        const writeChunk = (chunk) => {
            if (closed || res.writableEnded) return true;
            try {
                return res.write(chunk) !== false;
            } catch {
                cleanup();
                return true;
            }
        };

        const framePart = (frame) => {
            if (format === 'ndjson') return `${JSON.stringify({ event: 'frame', ...frameBody(frame) })}\n`;
            const head = `--${boundary}\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.data.length}\r\nX-Frame-Seq: ${frame.frameSeq}\r\n\r\n`;
            return Buffer.concat([Buffer.from(head), frame.data, Buffer.from('\r\n')]);
        };

        function flush() {
            if (flushing || closed || backpressured) return;
            flushing = true;
            while (pendingFrames.length > 0 && !closed && !backpressured) {
                const frame = pendingFrames.shift();
                lastSeq = frame.frameSeq;
                if (!writeChunk(framePart(frame))) backpressured = true;
            }
            flushing = false;
        }

        res.on('drain', onDrain);

        function push(frame) {
            if (closed || frame.frameSeq <= lastSeq) return;
            if (format === 'mjpeg' && frame.codec !== 'jpeg') {
                cleanup();
                return;
            }
            // Bounded queue: a slow consumer sees the newest frame, never a
            // backlog of stale pixels.
            if (pendingFrames.length > 0) {
                droppedFrames += pendingFrames.length;
                if (typeof service.hub.noteConsumerDrop === 'function') {
                    service.hub.noteConsumerDrop(sessionId, pendingFrames.length);
                }
            }
            pendingFrames.length = 0;
            pendingFrames.push(frame);
            flush();
        }

        const detachConsumer = service.hub.attachConsumer(sessionId, { push });

        // A soft stall already triggered a keyframe request. Keep the socket
        // alive until recovery or the watchdog's hard deadline. Never send a
        // stale pending image on drain, or a JSON part to an MJPEG decoder.
        const onStalled = (event) => {
            if (event.sessionId !== sessionId || closed) return;
            if (pendingFrames.length) {
                droppedFrames += pendingFrames.length;
                service.hub.noteConsumerDrop(sessionId, pendingFrames.length);
                pendingFrames.length = 0;
            }
            if (format === 'ndjson' && !backpressured) {
                backpressured = !writeChunk(`${JSON.stringify({ event: 'stalled', code: 'FRAME_STALE', frameSeq: event.frameSeq, frameAgeMs: event.frameAgeMs })}\n`);
            }
        };
        const onRecovered = (event) => {
            if (event.sessionId !== sessionId || closed || backpressured) return;
            if (format === 'ndjson') backpressured = !writeChunk(`${JSON.stringify({ event: 'recovered', frameSeq: event.frameSeq })}\n`);
        };
        const onClosed = (event) => {
            if (event.sessionId !== sessionId || closed) return;
            if (format === 'ndjson' && !backpressured) writeChunk(`${JSON.stringify({ event: 'closed', code: event.code })}\n`);
            cleanup();
        };
        const detachEvents = () => {
            service.hub.off('stalled', onStalled);
            service.hub.off('recovered', onRecovered);
            service.hub.off('closed', onClosed);
        };
        service.hub.on('stalled', onStalled);
        service.hub.on('recovered', onRecovered);
        service.hub.on('closed', onClosed);

        if (format === 'ndjson') {
            res.writeHead(200, {
                'Content-Type': 'application/x-ndjson; charset=utf-8',
                'Cache-Control': 'no-store',
                'X-Accel-Buffering': 'no',
                'X-Bridge-Frame-Codec': 'jpeg',
                Connection: 'keep-alive',
            });
        } else {
            res.writeHead(200, {
                'Content-Type': `multipart/x-mixed-replace; boundary=${boundary}`,
                'Cache-Control': 'no-store',
                'X-Accel-Buffering': 'no',
                Connection: 'keep-alive',
            });
        }
        // A completed HTTP request body does not mean the response socket
        // disconnected. Install cleanup before the first (fallible) write.
        req.on('aborted', cleanup);
        req.on('close', onRequestClose);
        res.on('close', cleanup);
        res.on('error', cleanup);
        res.flushHeaders?.();
        const current = service.hub.latest(sessionId, lastSeq);
        if (current && !service.hub.get(sessionId)?.stalled) push(current);
        if (closed) return;
        heartbeatTimer = setInterval(() => {
            if (closed || backpressured) return;
            if (format === 'ndjson' && !writeChunk(`${JSON.stringify({ event: 'heartbeat', frameSeq: lastSeq })}\n`)) backpressured = true;
        }, heartbeatMs);
        if (typeof heartbeatTimer.unref === 'function') heartbeatTimer.unref();
    }

    async function routeBatch(req, res, sessionId, url) {
        const auth = access(sessionId, req);
        if (!auth.ok) return accessError(res, auth.code);
        let body;
        try { body = await readJson(req, maxBody); } catch (error) { return sendError(res, 400, error.code || 'INVALID_JSON'); }
        const result = await service.runBatch(sessionId, body);
        if (!result.ok && result.code) {
            const status = result.code === 'INVALID_BATCH' ? 400
                : result.code === 'SESSION_NOT_FOUND' ? 404
                    : result.code === 'ENTITLEMENT_REQUIRED' ? 403
                        : result.code === 'BATCH_ALREADY_ACTIVE' ? 409 : 409;
            return sendJson(res, status, result);
        }
        return sendJson(res, 200, result);
    }

    async function routeBatchCancel(req, res, sessionId, batchId) {
        const auth = access(sessionId, req);
        if (!auth.ok) return accessError(res, auth.code);
        const cancelled = service.cancelBatch(sessionId, batchId, 'api-cancel');
        if (!cancelled) return sendError(res, 404, 'BATCH_NOT_ACTIVE');
        return sendJson(res, 200, { ok: true, batchId, cancelRequested: true, networkAuthority: false });
    }

    async function handle(req, res) {
        try {
            const url = new URL(req.url, 'http://localhost');
            const parts = url.pathname.split('/').filter(Boolean);
            if (req.method === 'POST' && parts.length === 1 && parts[0] === 'session') return await routeOpen(req, res);
            if (parts.length >= 2 && parts[0] === 'session' && parts[1] !== '') {
                const sessionId = decodeURIComponent(parts[1]);
                if (req.method === 'GET' && parts.length === 3 && parts[2] === 'frame') return await routeFrame(req, res, sessionId, url);
                if (req.method === 'GET' && parts.length === 3 && parts[2] === 'stream') return routeStream(req, res, sessionId, url);
                if (req.method === 'GET' && parts.length === 3 && parts[2] === 'health') {
                    const auth = access(sessionId, req);
                    if (!auth.ok) return accessError(res, auth.code);
                    const sample = service.health(sessionId);
                    if (!sample.ok) return sendError(res, 404, sample.code || 'SESSION_NOT_FOUND');
                    return sendJson(res, 200, sample);
                }
                if (req.method === 'POST' && parts.length === 3 && parts[2] === 'keyframe') {
                    const auth = access(sessionId, req);
                    if (!auth.ok) return accessError(res, auth.code);
                    const requested = service.keyframe(sessionId, 'api');
                    return requested ? sendJson(res, 202, { ok: true, requested: true }) : sendError(res, 503, 'KEYFRAME_UNAVAILABLE');
                }
                if (req.method === 'POST' && parts.length === 3 && parts[2] === 'batch') return await routeBatch(req, res, sessionId, url);
                if (req.method === 'POST' && parts.length === 5 && parts[2] === 'batch' && parts[4] === 'cancel') {
                    return await routeBatchCancel(req, res, sessionId, decodeURIComponent(parts[3]));
                }
            }
            return sendError(res, 404, 'NOT_FOUND');
        } catch (error) {
            return sendError(res, error.code === 'BODY_TOO_LARGE' ? 413 : 500, error.code || 'INTERNAL_ERROR');
        }
    }

    function close() {
        for (const cleanup of [...cleanups]) cleanup();
        if (ticker) clearInterval(ticker);
        ticker = null;
    }

    function stats() {
        return { activeStreams: cleanups.size, droppedFrames, ticker: !!ticker };
    }

    return Object.freeze({ handle, close, stats, service });
}

module.exports = { createVideoHttpAdapter };
