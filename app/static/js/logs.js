/*
 * Server Logs page (/logs).
 *
 * Reads the token-protected /api/logs endpoint, polls with a sequence
 * cursor, and renders records exclusively with textContent so log messages,
 * gateway names or tracebacks cannot inject HTML into the page.
 *
 * Logs are kept in memory per worker process since startup; the page shows
 * the latest window and reports when the server buffer resets or drops old
 * entries. The token is stored in sessionStorage, or localStorage only
 * when "Remember my token on this device" is checked.
 */
(function () {
    'use strict';

    const PROXY_BASE = typeof window._BASE === 'string' ? window._BASE : '';
    const STORAGE_SUFFIX = PROXY_BASE ? `:${PROXY_BASE}` : '';
    const TOKEN_KEY = `pw_logs_token${STORAGE_SUFFIX}`;
    const LOGOUT_KEY = `pw_logs_logout${STORAGE_SUFFIX}`;
    const POLL_MS = 2000;
    const RETRY_MS = 3000;
    const INITIAL_LIMIT = 1000;
    const POLL_LIMIT = 1000;
    const MAX_ENTRIES = 1000;
    const REQUEST_TIMEOUT_MS = 15000;
    const LEVEL_RANK = {
        DEBUG: 10,
        INFO: 20,
        WARNING: 30,
        ERROR: 40,
        CRITICAL: 50,
    };

    const $ = id => document.getElementById(id);

    const state = {
        token: '',
        entries: [],
        since: null,
        pid: null,
        processId: null,
        paused: false,
        follow: true,
        loading: false,
        connecting: false,
        viewActive: false,
        pollTimer: null,
        visibleCount: 0,
        filterLevel: '',
        query: '',
        searchTerms: [],
        serverBuffered: 0,
        bufferSize: 0,
        notice: '',
    };

    // ---------------------------------------------------------------- storage
    function readStoredToken() {
        try {
            return sessionStorage.getItem(TOKEN_KEY) || localStorage.getItem(TOKEN_KEY) || '';
        } catch (e) {
            return '';
        }
    }

    function isRemembered() {
        try {
            return !!localStorage.getItem(TOKEN_KEY);
        } catch (e) {
            return false;
        }
    }

    function storeToken(token, remember) {
        try {
            if (remember) {
                localStorage.setItem(TOKEN_KEY, token);
                sessionStorage.removeItem(TOKEN_KEY);
            } else {
                sessionStorage.setItem(TOKEN_KEY, token);
                localStorage.removeItem(TOKEN_KEY);
            }
            return;
        } catch (e) { /* fall back to sessionStorage below */ }
        try {
            sessionStorage.setItem(TOKEN_KEY, token);
        } catch (e) { /* private mode / storage unavailable */ }
        if (!remember) {
            try {
                localStorage.removeItem(TOKEN_KEY);
            } catch (e) { /* ignore */ }
        }
    }

    function clearStoredToken() {
        try {
            sessionStorage.removeItem(TOKEN_KEY);
        } catch (e) { /* ignore */ }
        try {
            localStorage.removeItem(TOKEN_KEY);
        } catch (e) { /* ignore */ }
        const remember = $('logs-remember');
        if (remember) remember.checked = false;
    }

    // ---------------------------------------------------------------- API
    async function requestLogs(token, since, limit, processId) {
        // Prepend the configured proxy base explicitly: the injected shared
        // fetch wrapper only checks whether the URL starts with the base, so
        // bases like "/api" or "/ap" would otherwise treat "/api/logs" as
        // already prefixed.
        let url = `${PROXY_BASE}/api/logs?limit=${limit}`;
        if (since !== null && since !== undefined) url += `&since=${since}`;
        if (processId) url += `&process_id=${encodeURIComponent(processId)}`;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
        try {
            let resp;
            try {
                resp = await fetch(url, {
                    headers: {
                        'Accept': 'application/json',
                        'X-PW-Admin-Token': token,
                    },
                    cache: 'no-store',
                    signal: controller.signal,
                });
            } catch (e) {
                throw new Error(
                    controller.signal.aborted ? 'server timeout' : 'server unreachable'
                );
            }
            if (resp.status === 401) return { unauthorized: true };
            if (!resp.ok) {
                let detail = '';
                try {
                    const error = await resp.json();
                    if (error && error.detail) detail = String(error.detail);
                } catch (e) { /* ignore */ }
                throw new Error(detail || `HTTP ${resp.status}`);
            }
            try {
                return await resp.json();
            } catch (e) {
                throw new Error(
                    controller.signal.aborted ? 'server timeout' : 'server unreachable'
                );
            }
        } finally {
            clearTimeout(timer);
        }
    }

    // ---------------------------------------------------------------- helpers
    function pad(value, width) {
        return String(value).padStart(width || 2, '0');
    }

    function formatTime(iso) {
        const d = new Date(iso);
        if (Number.isNaN(d.getTime())) return String(iso || '');
        const now = new Date();
        const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
        if (d.getFullYear() === now.getFullYear()
            && d.getMonth() === now.getMonth()
            && d.getDate() === now.getDate()) {
            return time;
        }
        // Keep the date and time on separate wrapped lines in the narrow
        // Time column instead of overflowing into the Level column.
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}\n${time}`;
    }

    function levelRank(level) {
        return LEVEL_RANK[String(level || '').toUpperCase()] || 0;
    }

    function parseSearchTerms(query) {
        const terms = [];
        const matcher = /"([^"]*)"|'([^']*)'|(\S+)/g;
        let match;
        while ((match = matcher.exec(query)) !== null) {
            const term = (match[1] || match[2] || match[3] || '').trim();
            if (term) terms.push(term);
        }
        return terms;
    }

    function entryMatches(entry) {
        if (state.filterLevel && levelRank(entry.level) < levelRank(state.filterLevel)) {
            return false;
        }
        if (!state.searchTerms.length) return true;
        const haystack = `${entry.level || ''} ${entry.logger || ''} ${entry.message || ''} ${entry.exc || ''}`.toLowerCase();
        return state.searchTerms.every(term => haystack.includes(term));
    }

    function setConnection(kind, text) {
        const pill = $('logs-connection');
        if (pill.dataset.state !== kind) pill.dataset.state = kind;
        if (pill.textContent !== text) pill.textContent = text;
    }

    function setError(message) {
        const box = $('logs-error');
        if (message) {
            if (box.textContent !== message) box.textContent = message;
            if (box.hidden) box.hidden = false;
        } else {
            if (box.textContent) box.textContent = '';
            if (!box.hidden) box.hidden = true;
        }
    }

    function setMeta() {
        const meta = $('logs-meta');
        const parts = [
            { text: `Worker PID ${state.pid === null ? '—' : state.pid}` },
            { text: `${state.visibleCount} shown of ${state.entries.length} loaded` },
            { text: `Server buffer ${state.serverBuffered}/${state.bufferSize || '—'}` },
        ];
        if (state.notice) parts.push({ text: state.notice, cls: 'meta-warning' });
        const signature = parts
            .map(part => `${part.cls || ''}:${part.text}`)
            .join('|');
        if (meta.dataset.signature === signature) return;
        meta.dataset.signature = signature;
        meta.textContent = '';
        parts.forEach(part => {
            const span = document.createElement('span');
            if (part.cls) span.className = part.cls;
            span.textContent = part.text;
            meta.appendChild(span);
        });
    }

    function scrollToBottom() {
        const list = $('logs-list');
        list.scrollTop = list.scrollHeight;
    }

    function makeRow(entry) {
        const row = document.createElement('tr');
        row.className = `log-row level-${String(entry.level || '').toLowerCase()}`;
        row.dataset.seq = String(entry.seq);

        const time = document.createElement('td');
        time.className = 'log-time';
        time.textContent = formatTime(entry.time);
        time.title = entry.time || '';

        const level = document.createElement('td');
        level.className = 'log-level';
        level.textContent = entry.level || '';

        const logger = document.createElement('td');
        logger.className = 'log-logger';
        logger.textContent = entry.logger || '';
        logger.title = entry.logger || '';

        const message = document.createElement('td');
        message.className = 'log-message';
        message.textContent = entry.message || '';
        if (entry.exc) {
            const exc = document.createElement('pre');
            exc.className = 'log-exc';
            exc.textContent = entry.exc;
            message.appendChild(exc);
        }

        row.append(time, level, logger, message);
        return row;
    }

    function emptyMessage() {
        if (!state.entries.length) return 'No log entries yet.';
        return 'No log entries match the current filter.';
    }

    // ---------------------------------------------------------------- rendering
    function renderAll() {
        const rows = $('logs-rows');
        rows.textContent = '';
        const fragment = document.createDocumentFragment();
        let visible = 0;
        state.entries.forEach(entry => {
            if (!entryMatches(entry)) return;
            fragment.appendChild(makeRow(entry));
            visible += 1;
        });
        if (!visible) {
            const emptyRow = document.createElement('tr');
            emptyRow.className = 'logs-empty-row';
            emptyRow.id = 'logs-empty';
            const cell = document.createElement('td');
            cell.colSpan = 4;
            cell.textContent = emptyMessage();
            emptyRow.appendChild(cell);
            fragment.appendChild(emptyRow);
        }
        rows.appendChild(fragment);
        state.visibleCount = visible;
        setMeta();
        if (state.follow && visible) scrollToBottom();
    }

    function appendEntries(entries) {
        const rows = $('logs-rows');
        const empty = $('logs-empty');
        const fragment = document.createDocumentFragment();
        let added = 0;
        entries.forEach(entry => {
            if (!entryMatches(entry)) return;
            fragment.appendChild(makeRow(entry));
            added += 1;
        });
        if (!added) {
            if (empty) {
                const cell = empty.querySelector('td');
                if (cell) cell.textContent = emptyMessage();
            }
            setMeta();
            return;
        }
        if (empty) empty.remove();
        rows.appendChild(fragment);
        state.visibleCount += added;
        setMeta();
        if (state.follow) scrollToBottom();
    }

    function removeRowsBySeq(entries) {
        if (!entries.length) return;
        const rows = $('logs-rows');
        const seqs = new Set(entries.map(entry => String(entry.seq)));
        for (const row of Array.from(rows.children)) {
            const seq = row.dataset && row.dataset.seq;
            if (seq && seqs.has(seq)) {
                row.remove();
                if (state.visibleCount > 0) state.visibleCount -= 1;
            }
        }
    }

    function ingest(data) {
        const changedProcess = state.processId !== null
            && data.process_id !== state.processId;
        const replace = state.since === null || data.reset || changedProcess;
        state.processId = data.process_id;
        state.pid = data.pid;
        state.serverBuffered = data.buffered || 0;
        state.bufferSize = data.buffer_size || 0;

        if (data.dropped && data.dropped > 0) {
            const noun = data.dropped === 1 ? 'entry was' : 'entries were';
            state.notice = `${data.dropped} older log ${noun} dropped from the buffer.`;
        } else if (changedProcess) {
            state.notice = 'Server process changed; this view now follows the current process.';
        } else if (data.reset && state.since !== null) {
            state.notice = 'Log buffer reset; this view was refreshed.';
        } else {
            state.notice = '';
        }

        if (replace) {
            state.entries = (data.entries || []).slice(-MAX_ENTRIES);
            state.since = data.next_seq;
            renderAll();
            return;
        }

        const incoming = data.entries || [];
        const lastSeq = state.entries.length
            ? state.entries[state.entries.length - 1].seq
            : 0;
        const fresh = incoming.filter(entry => entry.seq > lastSeq);
        if (fresh.length) {
            state.entries.push(...fresh);
        }
        state.since = data.next_seq;
        const overflow = state.entries.length - MAX_ENTRIES;
        if (overflow > 0) {
            const evicted = state.entries.splice(0, overflow);
            removeRowsBySeq(evicted);
        }
        if (fresh.length) {
            appendEntries(fresh);
        } else {
            setMeta();
        }
        if (state.visibleCount === 0 && !$('logs-empty')) {
            renderAll();
        }
    }

    // ---------------------------------------------------------------- polling
    function clearPollTimer() {
        if (state.pollTimer !== null) {
            clearTimeout(state.pollTimer);
            state.pollTimer = null;
        }
    }

    function schedulePoll(delay) {
        clearPollTimer();
        if (!state.token || state.paused || document.hidden || !state.viewActive) return;
        state.pollTimer = setTimeout(poll, delay === undefined ? POLL_MS : delay);
    }

    async function poll() {
        state.pollTimer = null;
        if (!state.token || state.paused || document.hidden || !state.viewActive) return;
        if (state.loading) {
            schedulePoll(POLL_MS);
            return;
        }
        const tokenAtStart = state.token;
        state.loading = true;
        try {
            const data = await requestLogs(
                tokenAtStart, state.since, POLL_LIMIT, state.processId
            );
            if (!state.token || state.token !== tokenAtStart || !state.viewActive) return;
            // Paused while the request was in flight: ignore the batch and
            // leave the cursor untouched so Resume retrieves it.
            if (state.paused) return;
            if (data.unauthorized) {
                lock('Your logs token was rejected (the server may have restarted). Enter the current logs token.');
                return;
            }
            let latest = data;
            const processChanged = state.processId !== null
                && data.process_id !== state.processId;
            // The API resets on a process_id mismatch. Keep a client fallback
            // for older responses: a new process starts at sequence 1, so if
            // the old cursor still fits, reload the full snapshot.
            if (processChanged && state.since !== null && !data.reset) {
                latest = await requestLogs(tokenAtStart, null, INITIAL_LIMIT, null);
                if (!state.token || state.token !== tokenAtStart || !state.viewActive) return;
                if (state.paused) return;
                if (latest.unauthorized) {
                    lock('Your logs token was rejected (the server may have restarted). Enter the current logs token.');
                    return;
                }
            }
            ingest(latest);
            if (state.paused) {
                setConnection('paused', 'Paused');
                return;
            }
            setError('');
            setConnection('ok', 'Live');
            schedulePoll(POLL_MS);
        } catch (err) {
            if (!state.token || state.token !== tokenAtStart || !state.viewActive) return;
            setError(`Connection problem: ${err.message}. Retrying…`);
            if (state.paused) {
                setConnection('paused', 'Paused');
                return;
            }
            setConnection('error', 'Disconnected');
            schedulePoll(RETRY_MS);
        } finally {
            state.loading = false;
        }
    }

    // ---------------------------------------------------------------- view / auth
    function setTokenVisibility(visible) {
        const input = $('logs-token');
        input.type = visible ? 'text' : 'password';
        const toggle = $('logs-token-toggle');
        const label = visible ? 'Hide token' : 'Show token';
        toggle.title = label;
        toggle.setAttribute('aria-label', label);
        const eyeOpen = toggle.querySelector('.eye-open');
        const eyeClosed = toggle.querySelector('.eye-closed');
        if (visible) {
            eyeOpen.setAttribute('hidden', '');
            eyeClosed.removeAttribute('hidden');
        } else {
            eyeOpen.removeAttribute('hidden');
            eyeClosed.setAttribute('hidden', '');
        }
    }

    function showGateError(message) {
        const box = $('logs-gate-error');
        if (message) {
            box.textContent = message;
            box.hidden = false;
        } else {
            box.textContent = '';
            box.hidden = true;
        }
    }

    function logout() {
        // A localStorage write emits a storage event in the other tabs even
        // when this tab keeps its token only in sessionStorage.
        try {
            localStorage.setItem(
                LOGOUT_KEY,
                `${Date.now()}:${Math.random().toString(36).slice(2)}`
            );
        } catch (e) { /* storage unavailable */ }
        lock('');
    }

    function lock(message) {
        clearPollTimer();
        state.token = '';
        state.viewActive = false;
        state.pid = null;
        state.processId = null;
        state.paused = false;
        state.follow = true;
        state.entries = [];
        state.since = null;
        state.notice = '';
        state.visibleCount = 0;
        clearStoredToken();
        $('logs-view').hidden = true;
        $('logs-gate').hidden = false;
        $('logs-rows').textContent = '';
        $('logs-list').scrollTop = 0;
        $('logs-follow').checked = true;
        $('logs-pause').textContent = 'Pause';
        $('logs-pause').setAttribute('aria-pressed', 'false');
        setError('');
        setConnection('connecting', 'Connecting…');
        showGateError(message || '');
        $('logs-token').value = '';
        setTokenVisibility(false);
        $('logs-token').focus();
    }

    function setPaused(paused) {
        state.paused = paused;
        const button = $('logs-pause');
        button.textContent = paused ? 'Resume' : 'Pause';
        button.setAttribute('aria-pressed', String(paused));
        if (paused) {
            clearPollTimer();
            setConnection('paused', 'Paused');
        } else {
            setConnection('connecting', 'Connecting…');
            schedulePoll(0);
        }
    }

    async function connectWithToken(token, remember, fromStored) {
        showGateError('');
        if (state.connecting) return false;
        state.connecting = true;
        let data;
        try {
            data = await requestLogs(token, null, INITIAL_LIMIT, null);
        } catch (err) {
            showGateError(`Could not reach the server: ${err.message}.`);
            return false;
        } finally {
            state.connecting = false;
        }
        if (fromStored) {
            const storedNow = readStoredToken();
            if (storedNow !== token) {
                if (!storedNow) clearStoredToken();
                return false;
            }
        }
        if (data.unauthorized) {
            if (fromStored) {
                clearStoredToken();
                showGateError('Stored logs token was rejected (the server may have restarted). Enter the current logs token.');
            } else {
                showGateError('Invalid logs token. Use PW_CONTROL_SECRET, or the Logs page access token from the startup log.');
            }
            $('logs-token').focus();
            return false;
        }

        state.token = token;
        state.since = null;
        state.pid = null;
        state.processId = null;
        state.entries = [];
        state.visibleCount = 0;
        state.notice = '';
        state.viewActive = true;
        state.paused = false;
        state.follow = $('logs-follow').checked;
        storeToken(token, remember);
        $('logs-token').value = '';
        setTokenVisibility(false);
        $('logs-gate').hidden = true;
        $('logs-view').hidden = false;
        $('logs-pause').textContent = 'Pause';
        $('logs-pause').setAttribute('aria-pressed', 'false');
        setError('');
        ingest(data);
        setConnection('ok', 'Live');
        schedulePoll(POLL_MS);
        return true;
    }

    // ---------------------------------------------------------------- init
    function init() {
        const tokenInput = $('logs-token');
        $('logs-token-toggle').addEventListener('click', () => {
            setTokenVisibility(tokenInput.type === 'password');
            tokenInput.focus();
        });
        const infoButton = $('logs-token-info');
        const infoDialog = $('logs-token-info-dialog');
        if (typeof infoDialog.showModal === 'function') {
            infoButton.addEventListener('click', () => {
                if (!infoDialog.open) infoDialog.showModal();
            });
            $('logs-token-info-ok').addEventListener('click', () => infoDialog.close());
            infoDialog.addEventListener('click', event => {
                if (event.target === infoDialog) infoDialog.close();
            });
        } else {
            infoButton.addEventListener('click', () => {
                const body = infoDialog.querySelector('.confirm-dialog-body');
                window.alert(`Control or logs token\n\n${body ? body.textContent : ''}`);
            });
        }

        const form = $('logs-token-form');
        form.addEventListener('submit', async event => {
            event.preventDefault();
            const input = $('logs-token');
            const button = form.querySelector('button[type="submit"]');
            if (button.disabled) return;
            const token = input.value.trim();
            const remember = $('logs-remember').checked;
            if (!token) {
                showGateError('Enter the logs token.');
                input.focus();
                return;
            }
            button.disabled = true;
            const original = button.textContent;
            button.textContent = 'Connecting…';
            try {
                await connectWithToken(token, remember, false);
            } finally {
                button.disabled = false;
                button.textContent = original;
            }
        });

        $('logs-pause').addEventListener('click', () => setPaused(!state.paused));
        $('logs-lock').addEventListener('click', logout);
        $('logs-clear').addEventListener('click', () => {
            state.entries = [];
            state.visibleCount = 0;
            renderAll();
        });
        $('logs-follow').addEventListener('change', event => {
            state.follow = event.target.checked;
            if (state.follow) scrollToBottom();
        });

        const level = $('logs-level');
        level.addEventListener('change', () => {
            state.filterLevel = level.value;
            renderAll();
        });

        const search = $('logs-search');
        let searchTimer = null;
        search.addEventListener('input', () => {
            clearTimeout(searchTimer);
            searchTimer = setTimeout(() => {
                const query = search.value.trim().toLowerCase();
                if (query === state.query) return;
                state.query = query;
                state.searchTerms = parseSearchTerms(query);
                renderAll();
            }, 120);
        });

        const list = $('logs-list');
        list.addEventListener('scroll', () => {
            if (!state.follow) return;
            const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 24;
            if (!atBottom) {
                state.follow = false;
                $('logs-follow').checked = false;
            }
        });

        document.addEventListener('visibilitychange', () => {
            if (document.hidden) {
                clearPollTimer();
            } else if (state.token && state.viewActive && !state.paused) {
                schedulePoll(0);
            }
        });

        // Another tab logged out. The dedicated marker covers the default
        // sessionStorage token too (storage events for sessionStorage do not
        // reach other tabs). Keep the remembered-token removal event as well.
        window.addEventListener('storage', event => {
            if (!event) return;
            if (event.key === LOGOUT_KEY) {
                if (state.token) lock('');
                else clearStoredToken();
                return;
            }
            if (event.key === TOKEN_KEY && event.newValue === null && state.token) {
                lock('');
            }
        });

        const stored = readStoredToken();
        const remembered = isRemembered();
        $('logs-remember').checked = remembered;
        if (stored) {
            setConnection('connecting', 'Connecting…');
            connectWithToken(stored, remembered, true);
        }
    }

    // The script is deferred, so the DOM is parsed before it runs.
    init();
})();
