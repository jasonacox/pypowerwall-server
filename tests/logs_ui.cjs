// Exercise logs.js without a browser or Powerwall. The fake DOM keeps just
// enough behavior for textContent rendering, events, storage and timers.
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../app/static/js/logs.js'), 'utf8');
const activeFixtures = [];

afterEach(() => {
    const unexpected = activeFixtures
        .splice(0)
        .flatMap(fixture => fixture.unexpectedFetches);
    assert.deepEqual(
        unexpected,
        [],
        `unexpected fetch calls: ${unexpected.join(', ')}`
    );
});

class Fragment {
    constructor() {
        this.isFragment = true;
        this.children = [];
    }
    appendChild(node) {
        this.children.push(node);
        return node;
    }
}

class Element {
    constructor(tag, id = '') {
        this.tagName = tag.toUpperCase();
        this.id = id;
        this.children = [];
        this.parent = null;
        this.listeners = {};
        this.attrs = {};
        this.dataset = {};
        this.style = {};
        this._text = '';
        this.className = '';
        this.hidden = false;
        this.checked = false;
        this.disabled = false;
        this.value = '';
        this.type = '';
        this.title = '';
        this.open = false;
        this.scrollTop = 0;
        this.scrollHeight = 500;
        this.clientHeight = 500;
    }
    get textContent() {
        return this._text + this.children.map(child => child.textContent).join('');
    }
    set textContent(value) {
        this._text = String(value);
        for (const child of this.children) child.parent = null;
        this.children = [];
    }
    appendChild(node) {
        if (node && node.isFragment) {
            for (const child of node.children) this.appendChild(child);
            node.children = [];
            return node;
        }
        if (node) {
            node.parent = this;
            this.children.push(node);
        }
        return node;
    }
    append(...nodes) {
        for (const node of nodes) this.appendChild(node);
    }
    remove() {
        if (!this.parent) return;
        const index = this.parent.children.indexOf(this);
        if (index >= 0) this.parent.children.splice(index, 1);
        this.parent = null;
    }
    querySelector(selector) {
        return this.querySelectorAll(selector)[0] || null;
    }
    querySelectorAll(selector) {
        const matches = [];
        const walk = node => {
            for (const child of node.children) {
                if (matchesSelector(child, selector)) matches.push(child);
                walk(child);
            }
        };
        walk(this);
        return matches;
    }
    addEventListener(type, fn) {
        if (!this.listeners[type]) this.listeners[type] = [];
        this.listeners[type].push(fn);
    }
    async dispatch(type, event = {}) {
        event.target = event.target || this;
        event.preventDefault = event.preventDefault || (() => {});
        const results = [];
        for (const fn of this.listeners[type] || []) {
            results.push(fn(event));
        }
        await Promise.all(results);
        await new Promise(setImmediate);
    }
    setAttribute(name, value) {
        this.attrs[name] = String(value);
        if (name === 'hidden') this.hidden = true;
    }
    removeAttribute(name) {
        delete this.attrs[name];
        if (name === 'hidden') this.hidden = false;
    }
    focus() {
        this.focused = true;
    }
    select() {
        this.selected = true;
    }
    click() {
        this.clicked = (this.clicked || 0) + 1;
    }
    showModal() {
        this.open = true;
    }
    close() {
        this.open = false;
    }
}

function matchesSelector(element, selector) {
    if (selector === 'td') return element.tagName === 'TD';
    if (selector === 'button[type="submit"]') {
        return element.tagName === 'BUTTON' && element.type === 'submit';
    }
    if (selector.startsWith('.')) {
        return element.className.split(/\s+/).includes(selector.slice(1));
    }
    if (selector.startsWith('#')) return element.id === selector.slice(1);
    return element.tagName === selector.toUpperCase();
}

function makeBody(processId, count, {
    start = 1,
    seqStart = 1,
    reset = false,
    dropped = 0,
    pid = 123,
    prefix = 'startup',
    time = null,
} = {}) {
    const stamp = time || new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const entries = [];
    for (let i = 0; i < count; i += 1) {
        const seq = seqStart + i;
        entries.push({
            seq,
            time: stamp,
            level: 'INFO',
            logger: 'app.test',
            message: `${prefix}-${start + i}`,
            exc: null,
        });
    }
    const latestSeq = seqStart + count - 1;
    return {
        entries,
        next_seq: latestSeq,
        oldest_seq: seqStart,
        latest_seq: latestSeq,
        reset,
        dropped,
        buffered: count,
        buffer_size: 1000,
        pid,
        process_id: processId,
    };
}

class FakeStorage {
    constructor() { this.data = new Map(); }
    getItem(key) { return this.data.has(key) ? this.data.get(key) : null; }
    setItem(key, value) { this.data.set(key, String(value)); }
    removeItem(key) { this.data.delete(key); }
}

function fixture({
    base = '',
    localStorage = new FakeStorage(),
    sessionStorage = new FakeStorage(),
    initialResponses = [],
    beforeScript = null,
} = {}) {
    const body = new Element('body');
    const ids = {};
    const add = (tag, id, setup) => {
        const element = new Element(tag, id);
        ids[id] = element;
        body.appendChild(element);
        if (setup) setup(element);
        return element;
    };

    add('section', 'logs-gate');
    const form = add('form', 'logs-token-form', element => {
        const submit = new Element('button');
        submit.type = 'submit';
        submit.textContent = 'Connect';
        element.appendChild(submit);
    });
    const tokenInput = add('input', 'logs-token', element => {
        element.type = 'password';
        form.appendChild(element);
    });
    const toggle = add('button', 'logs-token-toggle');
    const eyeOpen = new Element('svg');
    eyeOpen.className = 'eye-open';
    const eyeClosed = new Element('svg');
    eyeClosed.className = 'eye-closed';
    eyeClosed.hidden = true;
    toggle.append(eyeOpen, eyeClosed);
    add('button', 'logs-token-info');
    add('dialog', 'logs-token-info-dialog', element => {
        const dialogBody = new Element('div');
        dialogBody.className = 'confirm-dialog-body';
        dialogBody.textContent = 'Docker: docker logs pypowerwall-server';
        element.appendChild(dialogBody);
    });
    add('button', 'logs-token-info-ok');
    add('input', 'logs-remember', element => { element.type = 'checkbox'; });
    add('p', 'logs-gate-error', element => { element.hidden = true; });
    add('section', 'logs-view', element => { element.hidden = true; });
    add('span', 'logs-connection');
    add('div', 'logs-meta');
    add('div', 'logs-error', element => { element.hidden = true; });
    add('div', 'logs-list');
    const rows = add('tbody', 'logs-rows');
    const empty = new Element('tr', 'logs-empty');
    empty.className = 'logs-empty-row';
    const emptyCell = new Element('td');
    emptyCell.textContent = 'No log entries yet.';
    empty.appendChild(emptyCell);
    ids['logs-empty'] = empty;
    rows.appendChild(empty);
    add('button', 'logs-pause', element => { element.textContent = 'Pause'; });
    add('input', 'logs-follow', element => { element.type = 'checkbox'; element.checked = true; });
    add('button', 'logs-clear');
    add('button', 'logs-lock');
    add('button', 'logs-copy');
    add('button', 'logs-download');
    add('button', 'logs-new', element => { element.hidden = true; });
    add('select', 'logs-level');
    add('input', 'logs-search', element => { element.type = 'search'; });
    add('button', 'logs-reset-filters', element => { element.hidden = true; });
    add('button', 'logs-filter-builder');
    add('dialog', 'logs-filter-dialog');
    add('form', 'logs-filter-form');
    add('select', 'logs-filter-match', element => { element.value = 'all'; });
    add('input', 'logs-filter-include', element => { element.type = 'text'; });
    add('input', 'logs-filter-exclude', element => { element.type = 'text'; });
    add('code', 'logs-filter-preview');
    add('p', 'logs-filter-error', element => { element.hidden = true; });
    add('p', 'logs-filter-note', element => { element.hidden = true; });
    add('button', 'logs-filter-clear');
    add('button', 'logs-filter-cancel');
    add('button', 'logs-filter-apply');

    const findById = (node, id) => {
        if (node.id === id) return node;
        for (const child of node.children) {
            const found = findById(child, id);
            if (found) return found;
        }
        return null;
    };
    const document = {
        body,
        documentElement: body,
        hidden: false,
        listeners: {},
        getElementById(id) { return findById(body, id); },
        createElement(tag) {
            return new Element(tag);
        },
        createTextNode(text) {
            const node = new Element('#text');
            node._text = String(text);
            return node;
        },
        createDocumentFragment() { return new Fragment(); },
        addEventListener(type, fn) {
            if (!this.listeners[type]) this.listeners[type] = [];
            this.listeners[type].push(fn);
        },
    };

    let nextTimerId = 1;
    const timers = new Map();
    const setTimeoutFake = (fn, delay) => {
        const id = nextTimerId;
        nextTimerId += 1;
        timers.set(id, { fn, delay });
        return id;
    };
    const clearTimeoutFake = id => timers.delete(id);
    const runTimer = async delay => {
        const entry = [...timers.entries()].find(([, timer]) => timer.delay === delay);
        assert.ok(entry, `expected a ${delay}ms timer; got ${[...timers.values()].map(t => t.delay).join(', ')}`);
        timers.delete(entry[0]);
        await entry[1].fn();
        await new Promise(setImmediate);
    };

    const requests = [];
    const responses = [...initialResponses];
    const unexpectedFetches = [];
    const fetchMock = async (url, options = {}) => {
        requests.push({ url, headers: options.headers || {}, cache: options.cache });
        const next = responses.shift();
        if (!next) {
            unexpectedFetches.push(url);
            throw new Error(`unexpected fetch ${url}`);
        }
        const spec = typeof next === 'function' ? await next(url, options) : next;
        const status = spec.status === undefined ? 200 : spec.status;
        return {
            status,
            ok: status >= 200 && status < 300,
            async json() {
                if (typeof spec.json === 'function') return spec.json(options.signal);
                return spec.body;
            },
        };
    };

    const copiedTexts = [];
    const blobContents = new Map();
    let nextBlobUrl = 1;
    const sandbox = {
        document,
        window: null,
        sessionStorage,
        localStorage,
        fetch: fetchMock,
        AbortController: global.AbortController,
        setTimeout: setTimeoutFake,
        clearTimeout: clearTimeoutFake,
        console,
        URLSearchParams,
        navigator: {
            clipboard: {
                async writeText(text) {
                    copiedTexts.push(text);
                },
            },
        },
        Blob: class FakeBlob {
            constructor(parts, options) {
                this.parts = parts;
                this.type = options && options.type;
            }
        },
        URL: {
            createObjectURL(blob) {
                const url = `blob:test/${nextBlobUrl}`;
                nextBlobUrl += 1;
                blobContents.set(url, blob);
                return url;
            },
            revokeObjectURL(url) {
                blobContents.delete(url);
            },
        },
    };
    if (base) sandbox._BASE = base;
    sandbox.window = sandbox;
    sandbox.window.addEventListener = (type, fn) => {
        if (!sandbox.listeners) sandbox.listeners = {};
        if (!sandbox.listeners[type]) sandbox.listeners[type] = [];
        sandbox.listeners[type].push(fn);
    };
    if (typeof beforeScript === 'function') {
        beforeScript(sandbox, ids, document);
    }
    vm.createContext(sandbox);
    vm.runInContext(source, sandbox, { filename: 'app/static/js/logs.js' });

    const fireStorage = event => {
        for (const fn of (sandbox.listeners && sandbox.listeners.storage) || []) {
            fn(event);
        }
    };

    const api = {
        ids,
        requests,
        responses,
        unexpectedFetches,
        runTimer,
        timers,
        tokenInput,
        form,
        rows,
        sandbox,
        localStorage,
        sessionStorage,
        fireStorage,
        copiedTexts,
        blobContents,
    };
    activeFixtures.push(api);
    return api;
}

async function connect(f, { token = 'admin-token', remember = false } = {}) {
    f.tokenInput.value = token;
    f.ids['logs-remember'].checked = remember;
    await f.form.dispatch('submit');
}

test('logs page reloads the full buffer when process_id changes', async () => {
    const f = fixture();
    f.responses.push({ body: makeBody('aaaaaaaaaaaaaaaa', 20, { prefix: 'startup' }) });
    await connect(f);
    assert.equal(f.rows.children.length, 20);
    f.responses.push({ body: makeBody('bbbbbbbbbbbbbbbb', 40, { start: 21, seqStart: 21, prefix: 'startup' }) });
    f.responses.push({ body: makeBody('bbbbbbbbbbbbbbbb', 60, { seqStart: 1, prefix: 'startup' }) });
    await f.runTimer(2000);
    assert.equal(f.rows.children.length, 60);
    assert.match(f.ids['logs-meta'].textContent, /Server process changed/);
});

test('pause during an in-flight poll drops the batch and resume uses the old cursor', async () => {
    const f = fixture();
    f.responses.push({ body: makeBody('aaaaaaaaaaaaaaaa', 20) });
    await connect(f);
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    f.responses.push(() => pending);
    const pollDone = f.runTimer(2000);
    await new Promise(setImmediate);
    await f.ids['logs-pause'].dispatch('click');
    release({ body: makeBody('aaaaaaaaaaaaaaaa', 5, { start: 21, seqStart: 21, prefix: 'live' }) });
    await pollDone;
    assert.equal(f.rows.children.length, 20);
    assert.equal(f.ids['logs-connection'].textContent, 'Paused');
    f.responses.push({ body: makeBody('aaaaaaaaaaaaaaaa', 5, { start: 21, seqStart: 21, prefix: 'live' }) });
    await f.ids['logs-pause'].dispatch('click');
    await f.runTimer(0);
    assert.equal(f.requests[2].url, '/api/logs?limit=1000&since=20&process_id=aaaaaaaaaaaaaaaa');
    assert.equal(f.rows.children.length, 25);
});

test('proxy base prefixes the API and scopes token storage', async () => {
    const f = fixture({ base: '/pws' });
    f.responses.push({ body: makeBody('aaaaaaaaaaaaaaaa', 1) });
    await connect(f, { remember: true });
    assert.equal(f.requests[0].url, '/pws/api/logs?limit=1000');
    assert.equal(f.localStorage.getItem('pw_logs_token:/pws'), 'admin-token');
    assert.equal(f.localStorage.getItem('pw_logs_token'), null);
});

test('logout marker locks other tabs and clears stored tokens', async () => {
    const f = fixture();
    f.responses.push({ body: makeBody('aaaaaaaaaaaaaaaa', 1) });
    await connect(f, { remember: true });
    await f.ids['logs-lock'].dispatch('click');
    assert.equal(f.ids['logs-gate'].hidden, false);
    assert.equal(f.localStorage.getItem('pw_logs_token'), null);
    assert.ok(f.localStorage.getItem('pw_logs_logout'));
    f.responses.push({ body: makeBody('aaaaaaaaaaaaaaaa', 1) });
    await connect(f, { remember: false });
    f.fireStorage({ key: 'pw_logs_logout', newValue: 'other-tab' });
    assert.equal(f.ids['logs-gate'].hidden, false);
    assert.equal(f.sessionStorage.getItem('pw_logs_token'), null);
});

test('previous-day timestamps split date and time for wrapping', async () => {
    const f = fixture();
    f.responses.push({ body: makeBody('aaaaaaaaaaaaaaaa', 1, { time: '2020-01-02T03:04:05.000Z' }) });
    await connect(f);
    assert.match(f.rows.children[0].children[0].textContent, /^\d{4}-\d{2}-\d{2}\n\d{2}:\d{2}:\d{2}\.\d{3}$/);
});

test('boolean search supports OR, NOT, parentheses, quotes and highlights positive terms', async () => {
    const f = fixture();
    const body = makeBody('aaaaaaaaaaaaaaaa', 5);
    body.entries[0].message = 'alpha beta';
    body.entries[1].message = 'beta gamma';
    body.entries[2].message = 'delta timeout';
    body.entries[3].message = 'alpha gamma';
    body.entries[4].message = 'literal "OR" phrase';
    f.responses.push({ body });
    await connect(f);

    f.ids['logs-search'].value = '(alpha OR delta) NOT beta';
    await f.ids['logs-search'].dispatch('input');
    await f.runTimer(120);
    assert.equal(f.rows.querySelectorAll('.log-row').length, 2);
    assert.deepEqual(
        f.rows.querySelectorAll('.log-match').map(node => node.textContent).sort(),
        ['alpha', 'delta']
    );
    assert.match(f.ids['logs-meta'].textContent, /Filter: Search: \("alpha" OR "delta"\) AND NOT "beta"/);

    f.ids['logs-search'].value = 'alpha AND NOT gamma';
    await f.ids['logs-search'].dispatch('input');
    await f.runTimer(120);
    assert.equal(f.rows.querySelectorAll('.log-row').length, 1);
    assert.match(f.rows.textContent, /alpha beta/);

    f.ids['logs-search'].value = 'alpha OR';
    await f.ids['logs-search'].dispatch('input');
    await f.runTimer(120);
    assert.equal(f.rows.querySelectorAll('.log-row').length, 1);
    assert.equal(f.ids['logs-search'].attrs['aria-invalid'], 'true');
    assert.match(f.ids['logs-meta'].textContent, /Search error: Missing term/);

    await f.ids['logs-reset-filters'].dispatch('click');
    assert.equal(f.rows.querySelectorAll('.log-row').length, 5);
    assert.equal(f.ids['logs-search'].value, '');
    assert.equal(f.ids['logs-reset-filters'].hidden, true);
    assert.equal(f.rows.querySelectorAll('.log-match').length, 0);
});

test('quoted phrases, apostrophes, operator boundaries and literal quotes parse correctly', async () => {
    const f = fixture();
    const body = makeBody('aaaaaaaaaaaaaaaa', 7);
    body.entries[0].message = "don't panic";
    body.entries[1].message = "can't connect to gateway";
    body.entries[2].message = 'foo one';
    body.entries[3].message = 'bar two';
    body.entries[4].message = 'baz three';
    body.entries[5].message = 'route="/api/logs" status=200';
    body.entries[6].message = 'plain info';
    f.responses.push({ body });
    await connect(f);

    const search = async query => {
        f.ids['logs-search'].value = query;
        await f.ids['logs-search'].dispatch('input');
        await f.runTimer(120);
        assert.doesNotMatch(f.ids['logs-meta'].textContent, /Search error/, query);
    };

    await search("'don't'");
    assert.equal(f.rows.querySelectorAll('.log-row').length, 1);
    assert.match(f.rows.textContent, /don't panic/);
    await search("'can't connect'");
    assert.equal(f.rows.querySelectorAll('.log-row').length, 1);
    assert.match(f.rows.textContent, /can't connect/);
    await search("('foo'OR'bar')");
    assert.equal(f.rows.querySelectorAll('.log-row').length, 2);
    assert.match(f.rows.textContent, /foo one/);
    assert.match(f.rows.textContent, /bar two/);
    await search("'foo'AND'bar'");
    assert.equal(f.rows.querySelectorAll('.log-row').length, 0);
    await search("NOT('foo'OR'bar')");
    assert.equal(f.rows.querySelectorAll('.log-row').length, 5);
    await search('foo AND ""');
    assert.equal(f.rows.querySelectorAll('.log-row').length, 1);
    assert.match(f.rows.textContent, /foo one/);
    await search('NOT ""');
    assert.equal(f.rows.querySelectorAll('.log-row').length, 7);
    assert.doesNotMatch(f.ids['logs-meta'].textContent, /Filter:/);
    await search('route="/api/logs"');
    assert.equal(f.rows.querySelectorAll('.log-row').length, 1);
    assert.match(f.rows.textContent, /route="\/api\/logs" status=200/);
});

test('filter builder builds filters, prefills simple searches and locks advanced syntax', async () => {
    const f = fixture();
    const body = makeBody('aaaaaaaaaaaaaaaa', 4);
    body.entries[0].message = '200 ok';
    body.entries[1].message = '304 ok';
    body.entries[2].message = '200 health';
    body.entries[3].message = '500 error';
    f.responses.push({ body });
    await connect(f);

    await f.ids['logs-filter-builder'].dispatch('click');
    f.ids['logs-filter-match'].value = 'any';
    f.ids['logs-filter-include'].value = '200, 304';
    await f.ids['logs-filter-include'].dispatch('input');
    assert.equal(f.ids['logs-filter-error'].hidden, true);
    assert.equal(f.ids['logs-filter-apply'].disabled, false);
    assert.equal(f.ids['logs-filter-preview'].textContent, '"200" OR "304"');
    await f.ids['logs-filter-form'].dispatch('submit');
    assert.equal(f.rows.querySelectorAll('.log-row').length, 3);
    assert.equal(f.ids['logs-search'].value, '"200" OR "304"');

    await f.ids['logs-filter-builder'].dispatch('click');
    assert.equal(f.ids['logs-filter-include'].value, '200, 304');
    assert.equal(f.ids['logs-filter-match'].value, 'any');
    f.ids['logs-filter-match'].value = 'all';
    f.ids['logs-filter-include'].value = '200';
    f.ids['logs-filter-exclude'].value = 'health';
    await f.ids['logs-filter-exclude'].dispatch('input');
    await f.ids['logs-filter-form'].dispatch('submit');
    assert.equal(f.rows.querySelectorAll('.log-row').length, 1);
    assert.match(f.rows.textContent, /200 ok/);

    f.ids['logs-search'].value = 'alpha OR (beta AND NOT gamma)';
    await f.ids['logs-search'].dispatch('input');
    await f.runTimer(120);
    await f.ids['logs-filter-builder'].dispatch('click');
    assert.equal(f.ids['logs-filter-note'].hidden, false);
    assert.equal(f.ids['logs-filter-apply'].disabled, true);
    f.ids['logs-filter-include'].value = ',';
    await f.ids['logs-filter-include'].dispatch('input');
    assert.equal(f.ids['logs-filter-note'].hidden, false);
    assert.equal(f.ids['logs-filter-apply'].disabled, true);
    await f.ids['logs-filter-cancel'].dispatch('click');
    assert.equal(f.ids['logs-search'].value, 'alpha OR (beta AND NOT gamma)');
});

test('filter builder round-trips terms containing both quote characters', async () => {
    const f = fixture();
    const body = makeBody('aaaaaaaaaaaaaaaa', 2);
    body.entries[0].message = '\'x" b" both';
    body.entries[1].message = 'unrelated';
    f.responses.push({ body });
    await connect(f);
    f.ids['logs-search'].value = '\'x" b"';
    await f.ids['logs-search'].dispatch('input');
    await f.runTimer(120);
    assert.equal(f.rows.querySelectorAll('.log-row').length, 1);
    await f.ids['logs-filter-builder'].dispatch('click');
    assert.equal(f.ids['logs-filter-apply'].disabled, false);
    await f.ids['logs-filter-form'].dispatch('submit');
    assert.equal(f.rows.querySelectorAll('.log-row').length, 1);
    assert.match(f.rows.textContent, /'x" b" both/);
});

test('highlighting caps marks per row at 10 (10,000 max for 1,000 entries)', async () => {
    const f = fixture();
    const body = makeBody('aaaaaaaaaaaaaaaa', 1000);
    body.entries.forEach(entry => { entry.message = 'q'.repeat(100); });
    f.responses.push({ body });
    await connect(f);
    f.ids['logs-search'].value = 'q';
    await f.ids['logs-search'].dispatch('input');
    await f.runTimer(120);
    const assertAllRowsCapped = () => {
        const rows = f.rows.querySelectorAll('.log-row');
        assert.equal(rows.length, 1000);
        let total = 0;
        for (const row of rows) {
            const marks = row.querySelectorAll('.log-match').length;
            assert.equal(marks, 10);
            total += marks;
        }
        assert.equal(total, 10000);
        return rows;
    };
    let rows = assertAllRowsCapped();
    assert.equal(rows[0].children[3].textContent, 'q'.repeat(100));

    const batch = makeBody('aaaaaaaaaaaaaaaa', 1, { start: 1001, seqStart: 1001 });
    batch.entries[0].message = 'q'.repeat(50);
    f.responses.push({ body: batch });
    await f.runTimer(2000);
    rows = assertAllRowsCapped();
    assert.equal(rows[0].dataset.seq, '2');
    assert.equal(rows[999].dataset.seq, '1001');
    assert.equal(rows[999].children[3].textContent, 'q'.repeat(50));
});

test('highlighting row cap is shared across level, logger, message and exception', async () => {
    const f = fixture();
    const body = makeBody('aaaaaaaaaaaaaaaa', 1);
    body.entries[0].level = 'x x';
    body.entries[0].logger = 'x x x';
    body.entries[0].message = 'x x x x x x';
    body.entries[0].exc = 'x '.repeat(10);
    f.responses.push({ body });
    await connect(f);
    f.ids['logs-search'].value = 'x';
    await f.ids['logs-search'].dispatch('input');
    await f.runTimer(120);
    const row = f.rows.children[0];
    assert.equal(row.querySelectorAll('.log-match').length, 10);
    assert.equal(row.children[1].querySelectorAll('.log-match').length, 2);
    assert.equal(row.children[2].querySelectorAll('.log-match').length, 3);
    assert.equal(row.children[3].querySelectorAll('.log-match').length, 5);
    const exc = row.querySelector('.log-exc');
    assert.equal(exc.querySelectorAll('.log-match').length, 0);
    assert.equal(row.children[1].textContent, 'x x');
    assert.equal(row.children[2].textContent, 'x x x');
    assert.equal(row.children[3].textContent, 'x x x x x x' + 'x '.repeat(10));
    assert.equal(exc.textContent, 'x '.repeat(10));
});

test('copy and download export only the filtered view', async () => {
    const f = fixture();
    const body = makeBody('aaaaaaaaaaaaaaaa', 2, { prefix: 'row' });
    f.responses.push({ body });
    await connect(f);
    f.ids['logs-search'].value = 'row-2';
    await f.ids['logs-search'].dispatch('input');
    await f.runTimer(120);
    await f.ids['logs-copy'].dispatch('click');
    assert.equal(f.copiedTexts.length, 1);
    assert.match(f.copiedTexts[0], /app\.test: row-2\n$/);
    assert.doesNotMatch(f.copiedTexts[0], /row-1/);
    assert.match(f.ids['logs-meta'].textContent, /Copied 1 log entry/);
    await f.ids['logs-download'].dispatch('click');
    assert.equal(f.blobContents.size, 1);
    const blob = [...f.blobContents.values()][0];
    assert.match(blob.parts[0], /app\.test: row-2\n$/);
});

test('copy after clear is suppressed and does not overwrite the clear status', async () => {
    const f = fixture();
    f.responses.push({ body: makeBody('aaaaaaaaaaaaaaaa', 1, { prefix: 'old' }) });
    await connect(f);
    let rejectCopy;
    const pending = new Promise((resolve, reject) => { rejectCopy = reject; });
    f.sandbox.navigator.clipboard.writeText = () => pending;
    let execCalls = 0;
    f.sandbox.document.execCommand = () => { execCalls += 1; return true; };
    const copyDone = f.ids['logs-copy'].dispatch('click');
    await new Promise(setImmediate);
    await f.ids['logs-clear'].dispatch('click');
    rejectCopy(new Error('denied'));
    await copyDone;
    assert.equal(execCalls, 0);
    assert.match(f.ids['logs-meta'].textContent, /View cleared locally/);
    assert.doesNotMatch(f.ids['logs-meta'].textContent, /Copied|Copy failed/);
});

test('new entries with autoscroll off show a jump button and filter changes keep it', async () => {
    const f = fixture();
    f.responses.push({ body: makeBody('aaaaaaaaaaaaaaaa', 1, { prefix: 'start' }) });
    await connect(f);
    f.ids['logs-follow'].checked = false;
    await f.ids['logs-follow'].dispatch('change');
    f.responses.push({ body: makeBody('aaaaaaaaaaaaaaaa', 1, { start: 2, seqStart: 2, prefix: 'live' }) });
    await f.runTimer(2000);
    assert.equal(f.ids['logs-new'].hidden, false);
    assert.equal(f.ids['logs-new'].textContent, '1 new entry');
    f.ids['logs-level'].value = 'INFO';
    await f.ids['logs-level'].dispatch('change');
    assert.equal(f.ids['logs-new'].hidden, false);
    await f.ids['logs-new'].dispatch('click');
    assert.equal(f.ids['logs-follow'].checked, true);
    assert.equal(f.ids['logs-new'].hidden, true);
});

test('clear view is local and new entries still arrive with the old cursor', async () => {
    const f = fixture();
    f.responses.push({ body: makeBody('aaaaaaaaaaaaaaaa', 2, { prefix: 'old' }) });
    await connect(f);
    await f.ids['logs-clear'].dispatch('click');
    assert.equal(f.rows.querySelectorAll('.log-row').length, 0);
    assert.match(f.ids['logs-meta'].textContent, /View cleared locally/);
    f.responses.push({ body: makeBody('aaaaaaaaaaaaaaaa', 1, { start: 3, seqStart: 3, prefix: 'fresh' }) });
    await f.runTimer(2000);
    assert.equal(f.requests[1].url, '/api/logs?limit=1000&since=2&process_id=aaaaaaaaaaaaaaaa');
    assert.equal(f.rows.querySelectorAll('.log-row').length, 1);
    assert.match(f.rows.textContent, /fresh-3/);
});

test('init resets Firefox-restored Level and Filter controls', async () => {
    const local = new FakeStorage();
    local.setItem('pw_logs_token', 'T');
    const body = makeBody('aaaaaaaaaaaaaaaa', 2);
    body.entries[0].level = 'INFO';
    body.entries[0].message = 'info row';
    body.entries[1].level = 'ERROR';
    body.entries[1].message = 'error row';
    const f = fixture({
        localStorage: local,
        initialResponses: [{ body }],
        beforeScript: (sandbox, ids) => {
            ids['logs-level'].value = 'ERROR';
            ids['logs-search'].value = 'stale';
        },
    });
    await new Promise(setImmediate);
    await new Promise(setImmediate);
    assert.equal(f.ids['logs-level'].value, '');
    assert.equal(f.ids['logs-search'].value, '');
    assert.equal(f.rows.querySelectorAll('.log-row').length, 2);
});
