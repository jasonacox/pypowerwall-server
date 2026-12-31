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
    const ACTION_STATUS_MS = 5000;
    const MAX_FILTER_TOKENS = 300;
    const MAX_FILTER_DEPTH = 32;
    const MAX_BUILDER_TERMS = 100;
    const MAX_HIGHLIGHT_MARKS = 50;
    const MAX_HIGHLIGHT_ROW_MARKS = MAX_HIGHLIGHT_MARKS * 4;
    const MAX_HIGHLIGHT_MARKS_TOTAL = 2000;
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
        searchAst: null,
        searchTerms: [],
        searchError: '',
        searchTimer: null,
        highlightPattern: null,
        highlightLowerTerms: [],
        highlightBudget: MAX_HIGHLIGHT_MARKS_TOTAL,
        markedRows: [],
        reclaimedRows: [],
        builderAdvancedLocked: false,
        builderStartedAdvanced: false,
        builderLockNote: '',
        lastBuilderKey: '',
        lastBuilderMode: '',
        unseenCount: 0,
        unseenSeqs: new Set(),
        clearEpoch: 0,
        serverBuffered: 0,
        bufferSize: 0,
        notice: '',
        actionStatus: '',
        actionStatusKind: '',
        actionStatusTimer: null,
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

    function filterError(message) {
        const error = new Error(message);
        error.isFilterError = true;
        return error;
    }

    // Stable, context-free case folding for search matching and highlights.
    // String#toLowerCase is context-sensitive for Greek capital sigma
    // ('ΑΣ'.toLowerCase() === 'ας'), which would otherwise make the same
    // character unsearchable when it appears word-finally.

    function foldCase(value) {
        return String(value || '')
            .toLowerCase()
            .replace(/\u03c2/g, '\u03c3');
    }

    function findSingleQuoteBoundary(text, pos) {
        if (pos >= text.length) return true;
        const next = text[pos];
        if (/\s/.test(next) || next === ',' || next === ')' || next === '('
            || next === '"' || next === "'") {
            return true;
        }
        return /^(AND|OR|NOT)(?=$|[\s,()"'])/.test(text.slice(pos));
    }

    function findSingleQuoteCloser(text, start) {
        for (let i = start + 1; i < text.length; i += 1) {
            if (text[i] === '\\') {
                i += 1;
                continue;
            }
            if (text[i] !== "'") continue;
            if (findSingleQuoteBoundary(text, i + 1)) return i;
        }
        return -1;
    }

    function findDoubleQuoteCloser(text, start) {
        for (let i = start + 1; i < text.length; i += 1) {
            if (text[i] === '\\') {
                i += 1;
                continue;
            }
            if (text[i] === '"') return i;
        }
        return -1;
    }

    function findQuoteCloser(text, start, quote) {
        return quote === '"'
            ? findDoubleQuoteCloser(text, start)
            : findSingleQuoteCloser(text, start);
    }

    function unescapeQuoted(value) {
        let out = '';
        for (let i = 0; i < value.length; i += 1) {
            const ch = value[i];
            if (ch === '\\' && i + 1 < value.length
                && (value[i + 1] === '"' || value[i + 1] === "'"
                    || value[i + 1] === '\\')) {
                out += value[i + 1];
                i += 1;
            } else {
                out += ch;
            }
        }
        return out;
    }

    function tokenizeFilter(query) {
        const tokens = [];
        const text = String(query || '');
        let i = 0;
        let groupDepth = 0;
        while (i < text.length) {
            const ch = text[i];
            if (/\s/.test(ch)) {
                i += 1;
            } else if (ch === '(') {
                tokens.push({ type: 'lparen' });
                groupDepth += 1;
                i += 1;
            } else if (ch === ')') {
                tokens.push({ type: 'rparen' });
                if (groupDepth > 0) groupDepth -= 1;
                i += 1;
            } else if (ch === '"'
                || (ch === "'" && findSingleQuoteCloser(text, i) !== -1)) {
                const quote = ch;
                const close = findQuoteCloser(text, i, quote);
                if (close === -1) throw filterError('Unmatched quote.');
                const value = unescapeQuoted(text.slice(i + 1, close)).trim();
                i = close + 1;
                if (value) tokens.push({ type: 'term', value });
                else tokens.push({ type: 'empty' });
            } else {
                const opMatch = /^(AND|OR|NOT)(?=[("'])/.exec(text.slice(i));
                if (opMatch) {
                    const after = i + opMatch[1].length;
                    const next = text[after];
                    if (next !== "'" || findSingleQuoteCloser(text, after) !== -1) {
                        tokens.push({ type: 'op', value: opMatch[1] });
                        i = after;
                        if (tokens.length > MAX_FILTER_TOKENS) {
                            throw filterError('The filter is too complex.');
                        }
                        continue;
                    }
                }
                const start = i;
                let wordParens = 0;
                while (i < text.length) {
                    const c = text[i];
                    if (/\s/.test(c)) break;
                    if (c === '(') {
                        wordParens += 1;
                        i += 1;
                        continue;
                    }
                    if (c === ')') {
                        if (wordParens > 0) {
                            wordParens -= 1;
                            i += 1;
                            continue;
                        }
                        if (groupDepth > 0) break;
                        i += 1;
                        continue;
                    }
                    i += 1;
                }
                const raw = text.slice(start, i);
                if (raw === 'AND' || raw === 'OR' || raw === 'NOT') {
                    tokens.push({ type: 'op', value: raw });
                } else if (raw) {
                    tokens.push({ type: 'term', value: raw });
                }
            }
            if (tokens.length > MAX_FILTER_TOKENS) {
                throw filterError('The filter is too complex.');
            }
        }
        return tokens;
    }

    function parseFilterQuery(query) {
        const tokens = tokenizeFilter(query);
        if (!tokens.length) return null;
        let pos = 0;
        let depth = 0;
        const peek = () => tokens[pos];
        const consume = () => tokens[pos++];

        function parseOr() {
            let node = parseAnd();
            while (peek() && peek().type === 'op' && peek().value === 'OR') {
                consume();
                const right = parseAnd();
                if (node === null) node = right;
                else if (right !== null) node = { type: 'or', left: node, right };
            }
            return node;
        }

        function parseAnd() {
            let node = parseNot();
            while (peek()) {
                const token = peek();
                if ((token.type === 'op' && token.value === 'OR')
                    || token.type === 'rparen') {
                    break;
                }
                if (token.type === 'op' && token.value === 'AND') consume();
                const right = parseNot();
                if (node === null) node = right;
                else if (right !== null) node = { type: 'and', left: node, right };
            }
            return node;
        }

        function parseNot() {
            const token = peek();
            if (token && token.type === 'op' && token.value === 'NOT') {
                consume();
                const inner = parseNot();
                return inner === null ? null : { type: 'not', expr: inner };
            }
            return parsePrimary();
        }

        function parsePrimary() {
            const token = consume();
            if (!token) throw filterError('Missing term.');
            if (token.type === 'empty') return null;
            if (token.type === 'term') {
                return {
                    type: 'term',
                    value: token.value,
                    valueLower: foldCase(token.value),
                };
            }
            if (token.type === 'lparen') {
                depth += 1;
                if (depth > MAX_FILTER_DEPTH) {
                    throw filterError('Too many nested parentheses.');
                }
                const inner = parseOr();
                const close = consume();
                if (!close || close.type !== 'rparen') {
                    throw filterError('Missing closing parenthesis.');
                }
                depth -= 1;
                return inner;
            }
            if (token.type === 'rparen') {
                throw filterError('Unexpected closing parenthesis.');
            }
            throw filterError(`Unexpected ${token.value}.`);
        }

        const root = parseOr();
        if (pos < tokens.length) {
            throw filterError('Unexpected closing parenthesis.');
        }
        return root;
    }

    function formatFilterTerm(value) {
        const text = String(value);
        if (!/["'\\]/.test(text)) return `"${text}"`;
        if (!text.includes('"')) {
            return `"${text.replace(/\\/g, '\\\\')}"`;
        }
        if (!text.includes("'")) {
            return `'${text.replace(/\\/g, '\\\\')}'`;
        }
        return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
    }

    function formatFilterNode(node, parentType) {
        let text;
        if (node.type === 'term') {
            text = formatFilterTerm(node.value);
        } else if (node.type === 'not') {
            text = `NOT ${formatFilterNode(node.expr, 'not')}`;
        } else {
            const op = node.type === 'and' ? 'AND' : 'OR';
            const left = formatFilterNode(node.left, node.type);
            const right = formatFilterNode(node.right, node.type);
            text = `${left} ${op} ${right}`;
        }
        if (parentType && (node.type === 'and' || node.type === 'or')
            && node.type !== parentType) {
            text = `(${text})`;
        }
        return text;
    }

    function filterSemanticKey(node) {
        if (!node) return '';
        if (node.type === 'term') {
            return `T${JSON.stringify(foldCase(node.value))}`;
        }
        if (node.type === 'not') {
            return `N(${filterSemanticKey(node.expr)})`;
        }
        const type = node.type === 'or' ? 'or' : 'and';
        const parts = [];
        const collect = current => {
            if (current.type === type) {
                collect(current.left);
                collect(current.right);
            } else {
                parts.push(filterSemanticKey(current));
            }
        };
        collect(node);
        parts.sort();
        return `${type}${JSON.stringify(parts)}`;
    }

    function parseBuilderTerms(input) {
        const terms = [];
        const text = String(input || '');
        let i = 0;
        while (i < text.length) {
            while (i < text.length && /[\s,]/.test(text[i])) i += 1;
            if (i >= text.length) break;
            const ch = text[i];
            if (ch === '"'
                || (ch === "'" && findSingleQuoteCloser(text, i) !== -1)) {
                const close = findQuoteCloser(text, i, ch);
                if (close === -1) throw filterError('Unmatched quote.');
                const value = unescapeQuoted(text.slice(i + 1, close)).trim();
                i = close + 1;
                if (value) terms.push(value);
            } else {
                const start = i;
                // Match the Filter field: unquoted terms end only at
                // whitespace or commas, so embedded quotes stay literal.
                while (i < text.length && !/[\s,]/.test(text[i])) i += 1;
                terms.push(text.slice(start, i));
            }
            if (terms.length > MAX_BUILDER_TERMS) {
                throw filterError('The filter is too complex.');
            }
        }
        return terms;
    }

    function formatBuilderTerm(term) {
        const value = String(term);
        if (!/[\s,"']/.test(value)) return value;
        if (!value.includes('"')) {
            return `"${value.replace(/\\/g, '\\\\')}"`;
        }
        if (!value.includes("'")) {
            return `'${value.replace(/\\/g, '\\\\')}'`;
        }
        return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
    }

    function buildFilterAstFromBuilder(includeTerms, excludeTerms, mode) {
        const termNode = value => ({
            type: 'term',
            value,
            valueLower: foldCase(value),
        });
        const combine = (nodes, type) => nodes.reduce(
            (left, node) => (left ? { type, left, right: node } : node),
            null
        );
        let node = combine(
            includeTerms.map(termNode),
            mode === 'any' ? 'or' : 'and'
        );
        excludeTerms.forEach(term => {
            const negated = { type: 'not', expr: termNode(term) };
            node = node ? { type: 'and', left: node, right: negated } : negated;
        });
        return node;
    }

    function flattenTermTree(node, type) {
        if (node.type === type) {
            const left = flattenTermTree(node.left, type);
            const right = flattenTermTree(node.right, type);
            if (!left || !right) return null;
            return left.concat(right);
        }
        return node.type === 'term' ? [node.value] : null;
    }

    function flattenAndNode(node) {
        if (node.type === 'and') {
            return flattenAndNode(node.left).concat(flattenAndNode(node.right));
        }
        return [node];
    }

    function filterAstToBuilder(ast) {
        if (!ast) return { include: [], exclude: [], mode: 'all' };
        if (ast.type === 'or') {
            const terms = flattenTermTree(ast, 'or');
            if (terms) return { include: terms, exclude: [], mode: 'any' };
        }
        const includeAll = [];
        const includeAny = [];
        const exclude = [];
        let anyMode = false;
        for (const part of flattenAndNode(ast)) {
            if (part.type === 'term') {
                if (anyMode) return null;
                includeAll.push(part.value);
            } else if (part.type === 'not' && part.expr.type === 'term') {
                exclude.push(part.expr.value);
            } else if (part.type === 'or') {
                const terms = flattenTermTree(part, 'or');
                if (!terms || anyMode || includeAll.length) return null;
                anyMode = true;
                includeAny.push(...terms);
            } else {
                return null;
            }
        }
        return {
            include: anyMode ? includeAny : includeAll,
            exclude,
            mode: anyMode ? 'any' : 'all',
        };
    }

    function readFilterBuilder() {
        const includeInput = $('logs-filter-include');
        const excludeInput = $('logs-filter-exclude');
        let include;
        let exclude;
        try {
            include = parseBuilderTerms(includeInput.value);
        } catch (err) {
            if (err && err.isFilterError) err.field = includeInput;
            throw err;
        }
        try {
            exclude = parseBuilderTerms(excludeInput.value);
        } catch (err) {
            if (err && err.isFilterError) err.field = excludeInput;
            throw err;
        }
        const mode = $('logs-filter-match').value === 'any' ? 'any' : 'all';
        if (include.length + exclude.length > MAX_BUILDER_TERMS) {
            const err = filterError('The filter is too complex.');
            err.fields = [includeInput, excludeInput];
            throw err;
        }
        const ast = buildFilterAstFromBuilder(include, exclude, mode);
        return ast ? formatFilterNode(ast, null) : '';
    }

    function updateFilterBuilderPreview() {
        const includeInput = $('logs-filter-include');
        const excludeInput = $('logs-filter-exclude');
        const preview = $('logs-filter-preview');
        const error = $('logs-filter-error');
        const apply = $('logs-filter-apply');
        includeInput.removeAttribute('aria-invalid');
        excludeInput.removeAttribute('aria-invalid');
        if (state.builderAdvancedLocked) {
            error.textContent = '';
            error.hidden = true;
            preview.textContent = state.searchAst
                ? formatFilterNode(state.searchAst, null)
                : '';
            apply.disabled = true;
            return null;
        }
        try {
            const query = readFilterBuilder();
            error.textContent = '';
            error.hidden = true;
            preview.textContent = query || 'No filter (clears the Filter field)';
            apply.disabled = false;
            return query;
        } catch (err) {
            if (!err || !err.isFilterError) throw err;
            if (err.field) err.field.setAttribute('aria-invalid', 'true');
            if (Array.isArray(err.fields)) {
                err.fields.forEach(field => {
                    field.setAttribute('aria-invalid', 'true');
                });
            }
            error.textContent = err.message;
            error.hidden = false;
            preview.textContent = '—';
            apply.disabled = true;
            return null;
        }
    }

    function builderFieldHasTerms(input) {
        try {
            return parseBuilderTerms(input).length > 0;
        } catch (err) {
            if (err && err.isFilterError) return true;
            throw err;
        }
    }

    function editFilterBuilder() {
        const hasTerms = builderFieldHasTerms($('logs-filter-include').value)
            || builderFieldHasTerms($('logs-filter-exclude').value);
        const note = $('logs-filter-note');
        if (state.builderStartedAdvanced && !hasTerms) {
            state.builderAdvancedLocked = true;
            if (state.builderLockNote) {
                note.hidden = false;
                note.textContent = state.builderLockNote;
            }
            updateFilterBuilderPreview();
            return;
        }
        state.builderAdvancedLocked = false;
        note.hidden = true;
        note.textContent = '';
        updateFilterBuilderPreview();
    }

    function changeFilterBuilderMode() {
        updateFilterBuilderPreview();
    }

    function openFilterBuilder() {
        flushPendingSearch();
        const dialog = $('logs-filter-dialog');
        if (!dialog) return;
        if (typeof dialog.showModal !== 'function') {
            const search = $('logs-search');
            if (search) search.focus();
            return;
        }
        const includeInput = $('logs-filter-include');
        const excludeInput = $('logs-filter-exclude');
        const match = $('logs-filter-match');
        const note = $('logs-filter-note');
        const builder = filterAstToBuilder(state.searchAst);
        const builderTooLarge = Boolean(builder)
            && builder.include.length + builder.exclude.length > MAX_BUILDER_TERMS;
        state.builderAdvancedLocked = !builder || builderTooLarge;
        state.builderStartedAdvanced = state.builderAdvancedLocked;
        state.builderLockNote = '';
        if (builder && !builderTooLarge) {
            includeInput.value = builder.include.map(formatBuilderTerm).join(', ');
            excludeInput.value = builder.exclude.map(formatBuilderTerm).join(', ');
            const currentKey = filterSemanticKey(state.searchAst);
            if (currentKey && currentKey === state.lastBuilderKey
                && builder.include.length <= 1 && state.lastBuilderMode) {
                builder.mode = state.lastBuilderMode;
            }
            match.value = builder.mode;
        } else {
            includeInput.value = '';
            excludeInput.value = '';
            match.value = 'all';
        }
        if (state.searchError) {
            note.hidden = false;
            note.textContent = 'The current filter has an error and is not applied. Build a new filter below or edit the Filter field directly.';
        } else if (!builder) {
            note.hidden = false;
            note.textContent = 'The current filter uses advanced syntax and cannot be edited here. Build a new filter below or edit the Filter field directly.';
        } else if (builderTooLarge) {
            note.hidden = false;
            note.textContent = 'The current filter has too many terms to edit here. Build a new filter below or edit the Filter field directly.';
        } else {
            note.hidden = true;
            note.textContent = '';
        }
        state.builderLockNote = note.textContent;
        updateFilterBuilderPreview();
        if (!dialog.open) dialog.showModal();
        includeInput.focus();
    }

    function closeFilterBuilder() {
        const dialog = $('logs-filter-dialog');
        if (!dialog) return;
        if (typeof dialog.close === 'function' && dialog.open) dialog.close();
    }

    function isPointOutsideDialog(dialog, event) {
        if (!event) return false;
        if (typeof dialog.getBoundingClientRect !== 'function') {
            return event.target === dialog;
        }
        const rect = dialog.getBoundingClientRect();
        if (!rect || (!rect.width && !rect.height)) return event.target === dialog;
        return event.clientX < rect.left || event.clientX > rect.right
            || event.clientY < rect.top || event.clientY > rect.bottom;
    }

    function bindDialogBackdropClose(dialog, onClose) {
        if (!dialog) return;
        let backdropPointerDown = false;
        const remember = event => {
            backdropPointerDown = isPointOutsideDialog(dialog, event);
        };
        dialog.addEventListener('pointerdown', remember);
        dialog.addEventListener('mousedown', remember);
        dialog.addEventListener('click', event => {
            const startedOutside = backdropPointerDown;
            backdropPointerDown = false;
            if (startedOutside && event.target === dialog
                && isPointOutsideDialog(dialog, event)) {
                onClose();
            }
        });
    }

    function clearFilterBuilderFields() {
        state.builderAdvancedLocked = false;
        state.builderStartedAdvanced = false;
        state.builderLockNote = '';
        $('logs-filter-match').value = 'all';
        $('logs-filter-include').value = '';
        $('logs-filter-exclude').value = '';
        const note = $('logs-filter-note');
        note.hidden = true;
        note.textContent = '';
        updateFilterBuilderPreview();
        $('logs-filter-include').focus();
    }

    function applyFilterBuilder(event) {
        if (event && typeof event.preventDefault === 'function') {
            event.preventDefault();
        }
        const query = updateFilterBuilderPreview();
        if (query === null) return;
        const mode = $('logs-filter-match').value === 'any' ? 'any' : 'all';
        const search = $('logs-search');
        search.value = query;
        applySearchQuery(query);
        state.lastBuilderKey = filterSemanticKey(state.searchAst);
        state.lastBuilderMode = state.lastBuilderKey ? mode : '';
        closeFilterBuilder();
        search.focus();
    }

    function collectHighlightTerms(node, negated = false, terms = []) {
        if (!node) return terms;
        if (node.type === 'term') {
            if (!negated) terms.push(node.value);
            return terms;
        }
        if (node.type === 'not') {
            return collectHighlightTerms(node.expr, !negated, terms);
        }
        collectHighlightTerms(node.left, negated, terms);
        return collectHighlightTerms(node.right, negated, terms);
    }

    function searchAstMatches(node, haystack) {
        if (node.type === 'term') {
            return haystack.some(field => field.includes(node.valueLower));
        }
        if (node.type === 'not') return !searchAstMatches(node.expr, haystack);
        if (node.type === 'and') {
            return searchAstMatches(node.left, haystack)
                && searchAstMatches(node.right, haystack);
        }
        if (node.type === 'or') {
            return searchAstMatches(node.left, haystack)
                || searchAstMatches(node.right, haystack);
        }
    }

    function escapeRegExp(value) {
        return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    function rebuildHighlightPattern() {
        if (!state.searchTerms.length) {
            state.highlightPattern = null;
            state.highlightLowerTerms = [];
            return;
        }
        const seen = new Set();
        const terms = [];
        state.searchTerms.forEach(term => {
            const key = foldCase(term);
            if (!key || seen.has(key)) return;
            seen.add(key);
            terms.push(key);
        });
        terms.sort((a, b) => b.length - a.length);
        try {
            state.highlightPattern = new RegExp(
                terms.map(escapeRegExp).join('|'),
                'gi'
            );
            state.highlightLowerTerms = terms;
        } catch (e) {
            state.highlightPattern = null;
            state.highlightLowerTerms = [];
        }
    }

    function textHasHighlightTerm(value) {
        const lower = foldCase(value);
        for (const term of state.highlightLowerTerms) {
            if (lower.includes(term)) return true;
        }
        return false;
    }

    // Collect the ranges for one cell using the same lowercased matching rules
    // as the search filter, including Unicode lowercase expansions.

    function collectHighlightRanges(value, cellLimit) {
        const ranges = [];
        if (!state.highlightPattern || !value || cellLimit <= 0) {
            return ranges;
        }
        if (!textHasHighlightTerm(value)) return ranges;
        if (/[^\x00-\x7F]/.test(value)) {
            const lower = foldCase(value);
            const starts = [];
            const ends = [];
            let offset = 0;
            for (const ch of value) {
                const chunkLength = foldCase(ch).length;
                for (let i = 0; i < chunkLength; i += 1) {
                    starts.push(offset);
                    ends.push(offset + ch.length);
                }
                offset += ch.length;
            }
            while (starts.length < lower.length) {
                starts.push(value.length);
                ends.push(value.length);
            }
            let lowerPos = 0;
            let lastOriginal = 0;
            while (ranges.length < cellLimit && lowerPos < lower.length) {
                let bestIndex = -1;
                let bestTerm = '';
                for (const term of state.highlightLowerTerms) {
                    const matchIndex = lower.indexOf(term, lowerPos);
                    if (matchIndex === -1) continue;
                    if (bestIndex === -1 || matchIndex < bestIndex) {
                        bestIndex = matchIndex;
                        bestTerm = term;
                    }
                }
                if (bestIndex === -1) break;
                const start = starts[Math.min(bestIndex, starts.length - 1)];
                const end = ends[Math.min(
                    bestIndex + bestTerm.length - 1, ends.length - 1
                )];
                if (end <= lastOriginal || start < lastOriginal) {
                    lowerPos = bestIndex + 1;
                    continue;
                }
                lowerPos = bestIndex + bestTerm.length;
                ranges.push({ start, end });
                lastOriginal = end;
            }
            return ranges;
        }
        const pattern = state.highlightPattern;
        pattern.lastIndex = 0;
        let match;
        while (ranges.length < cellLimit
            && (match = pattern.exec(value)) !== null) {
            ranges.push({
                start: match.index,
                end: match.index + match[0].length,
            });
        }
        pattern.lastIndex = 0;
        return ranges;
    }

    function collectEntryHighlightRanges(entry, totalLimit) {
        const limit = totalLimit === undefined
            ? MAX_HIGHLIGHT_ROW_MARKS
            : totalLimit;
        const byField = [[], [], [], []];
        if (!state.highlightPattern || limit <= 0) return byField;
        const fields = [entry.level, entry.logger, entry.message, entry.exc];
        let used = 0;
        for (let i = 0; i < fields.length; i += 1) {
            const remaining = Math.min(MAX_HIGHLIGHT_MARKS, limit - used);
            if (remaining <= 0) break;
            const value = String(fields[i] || '');
            if (!value) continue;
            const ranges = collectHighlightRanges(value, remaining);
            byField[i] = ranges;
            used += ranges.length;
        }
        return byField;
    }

    function countEntryHighlights(byField) {
        let total = 0;
        for (const ranges of byField) total += ranges.length;
        return total;
    }

    function appendHighlightedRanges(parent, text, ranges) {
        const value = String(text || '');
        if (!ranges || !ranges.length || state.highlightBudget <= 0) {
            parent.textContent = value;
            return;
        }
        const limit = Math.min(ranges.length, state.highlightBudget);
        let last = 0;
        for (let i = 0; i < limit; i += 1) {
            const range = ranges[i];
            if (range.start > last) {
                parent.appendChild(
                    document.createTextNode(value.slice(last, range.start))
                );
            }
            const mark = document.createElement('mark');
            mark.className = 'log-match';
            mark.textContent = value.slice(range.start, range.end);
            parent.appendChild(mark);
            state.highlightBudget -= 1;
            last = range.end;
        }
        if (last < value.length) {
            parent.appendChild(document.createTextNode(value.slice(last)));
        }
    }

    function entryMatches(entry) {
        if (state.filterLevel && levelRank(entry.level) < levelRank(state.filterLevel)) {
            return false;
        }
        if (!state.searchAst) return true;
        const fields = [entry.level, entry.logger, entry.message, entry.exc]
            .map(value => foldCase(value));
        return searchAstMatches(state.searchAst, fields);
    }

    function filteredEntries() {
        return state.entries.filter(entryMatches);
    }

    function filterActive() {
        return Boolean(state.filterLevel || state.searchAst || state.searchError);
    }

    function activeFilterSummary() {
        const parts = [];
        if (state.filterLevel) parts.push(`Level ${state.filterLevel}+`);
        if (state.searchAst) {
            parts.push(`Search: ${formatFilterNode(state.searchAst, null)}`);
        }
        return parts.length ? `Filter: ${parts.join(' · ')}` : '';
    }

    function entryToText(entry) {
        const head = `${entry.time || ''} [${entry.level || ''}] ${entry.logger || ''}: ${entry.message || ''}`;
        return entry.exc ? `${head}\n${entry.exc}` : head;
    }

    function exportText(entries) {
        return entries.map(entryToText).join('\n') + (entries.length ? '\n' : '');
    }

    function clearActionStatus() {
        if (state.actionStatusTimer !== null) {
            clearTimeout(state.actionStatusTimer);
            state.actionStatusTimer = null;
        }
        state.actionStatus = '';
        state.actionStatusKind = '';
    }

    function clearViewActionStatus() {
        if (state.actionStatus.startsWith('View cleared locally')) {
            clearActionStatus();
        }
    }

    function setActionStatus(message, kind) {
        clearActionStatus();
        state.actionStatus = message || '';
        state.actionStatusKind = kind || '';
        if (message) {
            state.actionStatusTimer = setTimeout(() => {
                state.actionStatusTimer = null;
                state.actionStatus = '';
                state.actionStatusKind = '';
                setMeta();
            }, ACTION_STATUS_MS);
        }
        setMeta();
    }

    function updateToolbarState() {
        const copy = $('logs-copy');
        const download = $('logs-download');
        const reset = $('logs-reset-filters');
        const empty = state.visibleCount === 0;
        if (copy) copy.disabled = empty;
        if (download) download.disabled = empty;
        if (reset) reset.hidden = !filterActive();
    }

    function updateNewIndicator() {
        const button = $('logs-new');
        if (!button) return;
        const count = state.unseenCount;
        button.hidden = count <= 0;
        button.textContent = count === 1 ? '1 new entry' : `${count} new entries`;
        button.setAttribute(
            'aria-label',
            count === 1
                ? 'Jump to the 1 new log entry and enable autoscroll'
                : `Jump to the ${count} new log entries and enable autoscroll`
        );
    }

    function recountUnseen() {
        if (state.follow) {
            state.unseenCount = 0;
            state.unseenSeqs.clear();
            return;
        }
        let count = 0;
        for (const entry of state.entries) {
            if (state.unseenSeqs.has(String(entry.seq)) && entryMatches(entry)) {
                count += 1;
            }
        }
        state.unseenCount = count;
    }

    function setFollow(follow) {
        state.follow = Boolean(follow);
        const checkbox = $('logs-follow');
        if (checkbox) checkbox.checked = state.follow;
        if (state.follow) {
            state.unseenCount = 0;
            state.unseenSeqs.clear();
            updateNewIndicator();
            scrollToBottom();
        }
    }

    function resetFilterState() {
        clearSearchTimer();
        state.filterLevel = '';
        state.query = '';
        state.searchAst = null;
        state.searchTerms = [];
        state.searchError = '';
        state.builderAdvancedLocked = false;
        state.lastBuilderKey = '';
        state.lastBuilderMode = '';
        const level = $('logs-level');
        if (level) level.value = '';
        const search = $('logs-search');
        if (search) {
            search.value = '';
            search.removeAttribute('aria-invalid');
        }
        rebuildHighlightPattern();
        updateToolbarState();
    }

    function clearSearchTimer() {
        if (state.searchTimer !== null) {
            clearTimeout(state.searchTimer);
            state.searchTimer = null;
        }
    }

    function flushPendingSearch() {
        clearSearchTimer();
        const search = $('logs-search');
        if (!search) return;
        applySearchQuery(search.value);
    }

    function resetFilters() {
        resetFilterState();
        renderAll();
        const search = $('logs-search');
        if (search) search.focus();
    }

    function applySearchQuery(rawQuery) {
        const query = String(rawQuery || '').trim();
        const search = $('logs-search');
        if (query === state.query) return true;
        let searchAst = null;
        let searchTerms = [];
        if (query) {
            try {
                searchAst = parseFilterQuery(query);
                searchTerms = collectHighlightTerms(searchAst);
            } catch (err) {
                if (!err || !err.isFilterError) throw err;
                state.query = query;
                state.searchError = err.message;
                search.setAttribute('aria-invalid', 'true');
                updateToolbarState();
                setMeta();
                return false;
            }
        }
        state.query = query;
        state.searchAst = searchAst;
        state.searchTerms = searchTerms;
        state.searchError = '';
        const newKey = filterSemanticKey(searchAst);
        if (newKey !== state.lastBuilderKey) {
            state.lastBuilderKey = '';
            state.lastBuilderMode = '';
        }
        search.removeAttribute('aria-invalid');
        rebuildHighlightPattern();
        renderAll();
        return true;
    }

    function clearView() {
        state.clearEpoch += 1;
        state.entries = [];
        state.visibleCount = 0;
        state.unseenCount = 0;
        state.unseenSeqs.clear();
        updateNewIndicator();
        renderAll();
        setActionStatus(
            `View cleared locally; the server buffer is unchanged (${state.serverBuffered} entries).`,
            'success'
        );
    }

    async function copyVisibleLogs() {
        flushPendingSearch();
        const tokenAtStart = state.token;
        const clearEpochAtStart = state.clearEpoch;
        const stillCurrent = () => state.viewActive
            && state.token === tokenAtStart
            && state.clearEpoch === clearEpochAtStart;
        const entries = filteredEntries();
        if (!entries.length) {
            setActionStatus('Nothing to copy; no log entries match the current filter.', 'warning');
            return;
        }
        const text = exportText(entries);
        let copied = false;
        try {
            if (typeof navigator !== 'undefined'
                && navigator.clipboard
                && typeof navigator.clipboard.writeText === 'function') {
                await navigator.clipboard.writeText(text);
                if (!stillCurrent()) return;
                copied = true;
            }
        } catch (e) {
            copied = false;
        }
        if (!stillCurrent()) return;
        if (!copied) {
            const active = typeof document.activeElement !== 'undefined'
                ? document.activeElement
                : null;
            let area = null;
            try {
                area = document.createElement('textarea');
                area.value = text;
                area.setAttribute('readonly', '');
                area.style.position = 'fixed';
                area.style.opacity = '0';
                document.body.appendChild(area);
                if (typeof area.select === 'function') area.select();
                copied = typeof document.execCommand === 'function'
                    && document.execCommand('copy') === true;
            } catch (e) {
                copied = false;
            } finally {
                if (area) area.remove();
                if (active && typeof active.focus === 'function') active.focus();
            }
        }
        if (!stillCurrent()) return;
        if (copied) {
            const noun = entries.length === 1 ? 'entry' : 'entries';
            setActionStatus(`Copied ${entries.length} log ${noun} to the clipboard.`, 'success');
        } else {
            setActionStatus('Copy failed; use Download instead.', 'error');
        }
    }

    function downloadVisibleLogs() {
        flushPendingSearch();
        const entries = filteredEntries();
        if (!entries.length) {
            setActionStatus('Nothing to download; no log entries match the current filter.', 'warning');
            return;
        }
        const text = exportText(entries);
        const now = new Date();
        const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
        const filename = `pypowerwall-logs-${stamp}.txt`;
        let downloaded = false;
        let link = null;
        let objectUrl = null;
        try {
            if (typeof Blob !== 'undefined'
                && typeof URL !== 'undefined'
                && typeof URL.createObjectURL === 'function') {
                const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
                objectUrl = URL.createObjectURL(blob);
                link = document.createElement('a');
                link.href = objectUrl;
                link.download = filename;
                link.style.display = 'none';
                document.body.appendChild(link);
                if (typeof link.click === 'function') {
                    link.click();
                    downloaded = true;
                }
            }
        } catch (e) {
            downloaded = false;
        } finally {
            if (link) link.remove();
            if (objectUrl && typeof URL !== 'undefined'
                && typeof URL.revokeObjectURL === 'function') {
                setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
            }
        }
        if (downloaded) {
            const noun = entries.length === 1 ? 'entry' : 'entries';
            setActionStatus(`Downloaded ${entries.length} log ${noun} as ${filename}.`, 'success');
        } else {
            setActionStatus('Download is not available in this browser.', 'error');
        }
    }


    // ---------------------------------------------------------------- rendering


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
        const summary = activeFilterSummary();
        if (summary) parts.push({ text: summary, cls: 'meta-filter' });
        if (state.searchError) {
            parts.push({
                text: `Search error: ${state.searchError} The filter was not applied.`,
                cls: 'meta-filter-error',
            });
        }
        if (state.notice) parts.push({ text: state.notice, cls: 'meta-warning' });
        if (state.actionStatus) {
            parts.push({
                text: state.actionStatus,
                cls: `meta-action ${state.actionStatusKind || ''}`.trim(),
            });
        }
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

    function makeRow(entry, allowHighlight = true, preparedRanges = null) {
        const row = document.createElement('tr');
        row.className = `log-row level-${String(entry.level || '').toLowerCase()}`;
        row.dataset.seq = String(entry.seq);
        row._logEntry = entry;
        const highlight = Boolean(allowHighlight && state.highlightPattern);
        const rangesByField = highlight
            ? (preparedRanges || collectEntryHighlightRanges(
                entry,
                Math.min(MAX_HIGHLIGHT_ROW_MARKS, state.highlightBudget)
            ))
            : null;

        const time = document.createElement('td');
        time.className = 'log-time';
        time.textContent = formatTime(entry.time);
        time.title = entry.time || '';

        const level = document.createElement('td');
        level.className = 'log-level';
        appendHighlightedRanges(
            level, entry.level || '', rangesByField ? rangesByField[0] : null
        );

        const logger = document.createElement('td');
        logger.className = 'log-logger';
        appendHighlightedRanges(
            logger, entry.logger || '', rangesByField ? rangesByField[1] : null
        );
        logger.title = entry.logger || '';

        const message = document.createElement('td');
        message.className = 'log-message';
        appendHighlightedRanges(
            message, entry.message || '', rangesByField ? rangesByField[2] : null
        );
        if (entry.exc) {
            const exc = document.createElement('pre');
            exc.className = 'log-exc';
            appendHighlightedRanges(
                exc, entry.exc, rangesByField ? rangesByField[3] : null
            );
            message.appendChild(exc);
        }

        row.append(time, level, logger, message);
        return row;
    }

    function rowHasMarks(row) {
        return Boolean(
            row && row.querySelectorAll
            && row.querySelectorAll('.log-match').length > 0
        );
    }

    function rowInDom(row) {
        return Boolean(row && (row.parentNode || row.parent));
    }

    function reclaimHighlights(target) {
        if (state.highlightBudget >= target) return;
        while (state.highlightBudget < target && state.markedRows.length) {
            const row = state.markedRows.shift();
            if (!rowInDom(row) || !row.querySelectorAll
                || typeof row.replaceWith !== 'function') {
                continue;
            }
            const markCount = row.querySelectorAll('.log-match').length;
            const replacement = makeRow(row._logEntry, false);
            row.replaceWith(replacement);
            state.reclaimedRows.push(replacement);
            state.highlightBudget = Math.min(
                MAX_HIGHLIGHT_MARKS_TOTAL,
                state.highlightBudget + markCount
            );
        }
    }

    function refillReclaimedRows() {
        if (!state.highlightPattern) {
            state.reclaimedRows = [];
            return;
        }
        while (state.highlightBudget > 0 && state.reclaimedRows.length) {
            const row = state.reclaimedRows.pop();
            if (!rowInDom(row)) continue;
            const replacement = makeRow(row._logEntry);
            row.replaceWith(replacement);
            if (rowHasMarks(replacement)) {
                state.markedRows.unshift(replacement);
            }
        }
    }

    function emptyMessage() {
        if (!state.entries.length) return 'No log entries yet.';
        return 'No log entries match the current filter.';
    }

    function renderAll() {
        const rows = $('logs-rows');
        rows.textContent = '';
        state.highlightBudget = MAX_HIGHLIGHT_MARKS_TOTAL;
        state.markedRows = [];
        state.reclaimedRows = [];
        const fragment = document.createDocumentFragment();
        const visibleEntries = state.entries.filter(entryMatches);
        const rowNodes = [];
        for (let i = visibleEntries.length - 1; i >= 0; i -= 1) {
            rowNodes.push(makeRow(visibleEntries[i]));
        }
        for (let i = rowNodes.length - 1; i >= 0; i -= 1) {
            fragment.appendChild(rowNodes[i]);
        }
        state.markedRows = rowNodes.filter(rowHasMarks).reverse();
        const visible = visibleEntries.length;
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
        if (state.follow) {
            state.unseenCount = 0;
            state.unseenSeqs.clear();
        } else {
            let unseen = 0;
            for (const entry of visibleEntries) {
                if (state.unseenSeqs.has(String(entry.seq))) unseen += 1;
            }
            state.unseenCount = unseen;
        }
        updateNewIndicator();
        updateToolbarState();
        setMeta();
        if (state.follow && visible) scrollToBottom();
    }

    function appendEntries(entries) {
        const rows = $('logs-rows');
        const empty = $('logs-empty');
        const fragment = document.createDocumentFragment();
        const matching = entries.filter(entryMatches);
        const rowNodes = [];
        const newMarkedRows = [];
        for (let i = matching.length - 1; i >= 0; i -= 1) {
            let prepared = null;
            const canHighlight = Boolean(
                state.highlightPattern
                && (state.highlightBudget > 0 || state.markedRows.length > 0)
            );
            if (canHighlight) {
                prepared = collectEntryHighlightRanges(matching[i]);
                const needed = countEntryHighlights(prepared);
                if (needed > state.highlightBudget && state.markedRows.length) {
                    reclaimHighlights(needed);
                }
            }
            const row = makeRow(matching[i], true, prepared);
            if (state.highlightPattern && rowHasMarks(row)) {
                newMarkedRows.push(row);
            }
            rowNodes.push(row);
        }
        for (let i = rowNodes.length - 1; i >= 0; i -= 1) {
            fragment.appendChild(rowNodes[i]);
        }
        const added = matching.length;
        if (!added) {
            if (empty) {
                const cell = empty.querySelector('td');
                if (cell) cell.textContent = emptyMessage();
            }
            updateToolbarState();
            setMeta();
            return;
        }
        if (empty) empty.remove();
        rows.appendChild(fragment);
        for (let i = newMarkedRows.length - 1; i >= 0; i -= 1) {
            state.markedRows.push(newMarkedRows[i]);
        }
        refillReclaimedRows();
        state.visibleCount += added;
        if (state.follow) {
            state.unseenCount = 0;
            state.unseenSeqs.clear();
        } else {
            for (const entry of matching) {
                state.unseenSeqs.add(String(entry.seq));
            }
            state.unseenCount += added;
        }
        // Update the meta line before scrolling: if extra status/notices grow
        // .logs-meta, the maximum scroll offset changes and a scroll queued
        // before setMeta() would otherwise disable autoscroll.
        updateToolbarState();
        setMeta();
        updateNewIndicator();
        if (state.follow) scrollToBottom();
    }

    function removeRowsBySeq(entries) {
        if (!entries.length) return;
        const rows = $('logs-rows');
        const seqs = new Set(entries.map(entry => String(entry.seq)));
        for (const entry of entries) {
            state.unseenSeqs.delete(String(entry.seq));
        }
        const removedRows = [];
        for (const row of Array.from(rows.children)) {
            const seq = row.dataset && row.dataset.seq;
            if (seq && seqs.has(seq)) {
                const removedMarks = row.querySelectorAll
                    ? row.querySelectorAll('.log-match').length
                    : 0;
                state.highlightBudget = Math.min(
                    MAX_HIGHLIGHT_MARKS_TOTAL,
                    state.highlightBudget + removedMarks
                );
                removedRows.push(row);
                row.remove();
                state.visibleCount -= 1;
                state.unseenSeqs.delete(seq);
            }
        }
        if (removedRows.length) {
            const removed = new Set(removedRows);
            if (state.markedRows.length) {
                state.markedRows = state.markedRows.filter(row => !removed.has(row));
            }
            if (state.reclaimedRows.length) {
                state.reclaimedRows = state.reclaimedRows
                    .filter(row => !removed.has(row));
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
            state.unseenSeqs.clear();
            clearViewActionStatus();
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
            clearViewActionStatus();
        }
        state.since = data.next_seq;
        const overflow = state.entries.length - MAX_ENTRIES;
        let evicted = [];
        if (overflow > 0) {
            evicted = state.entries.splice(0, overflow);
            for (const entry of evicted) {
                state.unseenSeqs.delete(String(entry.seq));
            }
            removeRowsBySeq(evicted);
        }
        if (fresh.length) {
            appendEntries(fresh.slice(-MAX_ENTRIES));
        } else {
            setMeta();
        }
        if (evicted.length) {
            recountUnseen();
            updateNewIndicator();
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
        closeFilterBuilder();
        clearActionStatus();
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
        state.unseenCount = 0;
        state.unseenSeqs.clear();
        clearStoredToken();
        resetFilterState();
        updateNewIndicator();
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
        state.unseenCount = 0;
        state.unseenSeqs.clear();
        state.clearEpoch = 0;
        state.notice = '';
        clearActionStatus();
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
        // Firefox restores form controls on reload independently of JS state;
        // start from the documented empty filter and search.
        const initialLevel = $('logs-level');
        if (initialLevel) initialLevel.value = '';
        const initialSearch = $('logs-search');
        if (initialSearch) initialSearch.value = '';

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
        $('logs-clear').addEventListener('click', clearView);
        $('logs-copy').addEventListener('click', () => copyVisibleLogs());
        $('logs-download').addEventListener('click', downloadVisibleLogs);
        $('logs-new').addEventListener('click', () => {
            setFollow(true);
            $('logs-list').focus();
        });
        $('logs-follow').addEventListener('change', event => {
            setFollow(event.target.checked);
        });

        const level = $('logs-level');
        level.addEventListener('change', () => {
            state.filterLevel = level.value;
            renderAll();
        });

        const search = $('logs-search');
        search.addEventListener('input', () => {
            clearSearchTimer();
            state.searchTimer = setTimeout(() => {
                state.searchTimer = null;
                applySearchQuery(search.value);
            }, 120);
        });

        $('logs-reset-filters').addEventListener('click', resetFilters);
        $('logs-filter-builder').addEventListener('click', openFilterBuilder);
        $('logs-filter-form').addEventListener('submit', applyFilterBuilder);
        $('logs-filter-cancel').addEventListener('click', closeFilterBuilder);
        $('logs-filter-clear').addEventListener('click', clearFilterBuilderFields);
        $('logs-filter-include').addEventListener('input', editFilterBuilder);
        $('logs-filter-exclude').addEventListener('input', editFilterBuilder);
        $('logs-filter-match').addEventListener('change', changeFilterBuilderMode);
        const filterDialog = $('logs-filter-dialog');
        bindDialogBackdropClose(filterDialog, closeFilterBuilder);

        const list = $('logs-list');
        list.addEventListener('scroll', () => {
            if (!state.follow) return;
            const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 24;
            if (!atBottom) setFollow(false);
        });

        updateToolbarState();
        updateNewIndicator();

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
