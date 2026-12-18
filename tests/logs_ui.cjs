// Exercise logs.js without a browser or Powerwall. The fake DOM keeps just
// enough behavior for textContent rendering, events, storage and timers.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../app/static/js/logs.js'), 'utf8');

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
    time = '2026-12-18T12:00:00.000Z',
} = {}) {
    const entries = [];
    for (let i = 0; i < count; i += 1) {
        const seq = seqStart + i;
        entries.push({
            seq,
            time,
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
    add('select', 'logs-level');
    add('input', 'logs-search', element => { element.type = 'search'; });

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
        createElement(tag) { return new Element(tag); },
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
    const responses = [];
    const fetchMock = async (url, options = {}) => {
        requests.push({ url, headers: options.headers || {}, cache: options.cache });
        const next = responses.shift();
        assert.ok(next, `unexpected fetch ${url}`);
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
    };
    if (base) sandbox._BASE = base;
    sandbox.window = sandbox;
    sandbox.window.addEventListener = (type, fn) => {
        if (!sandbox.listeners) sandbox.listeners = {};
        if (!sandbox.listeners[type]) sandbox.listeners[type] = [];
        sandbox.listeners[type].push(fn);
    };
    vm.createContext(sandbox);
    vm.runInContext(source, sandbox, { filename: 'app/static/js/logs.js' });

    const fireStorage = event => {
        for (const fn of (sandbox.listeners && sandbox.listeners.storage) || []) {
            fn(event);
        }
    };

    return {
        ids,
        requests,
        responses,
        runTimer,
        timers,
        tokenInput,
        form,
        rows,
        sandbox,
        localStorage,
        sessionStorage,
        fireStorage,
    };
}

async function connect(f, { token = 'admin-token', remember = false } = {}) {
    f.tokenInput.value = token;
    f.ids['logs-remember'].checked = remember;
    await f.form.dispatch('submit');
}

test('logs page reloads the full buffer when process_id changes even with the same PID and a fitting cursor', async () => {
    const f = fixture();

    // Initial login: old process has 20 lines; cursor becomes 20.
    f.responses.push({
        body: makeBody('aaaaaaaaaaaaaaaa', 20, { prefix: 'startup', pid: 123 }),
    });
    await connect(f);
    assert.equal(f.requests.length, 1);
    assert.equal(f.requests[0].url, '/api/logs?limit=1000');
    assert.equal(f.requests[0].headers['X-PW-Admin-Token'], 'admin-token');
    assert.equal(f.rows.children.length, 20);
    assert.match(f.rows.children[0].textContent, /startup-1/);
    assert.equal(f.ids['logs-gate'].hidden, true);
    assert.equal(f.ids['logs-view'].hidden, false);

    // Restart: same PID 123, new process_id, 60 startup lines. The poll
    // carries the old process_id. Even if a server answers the old cursor
    // with reset=false starting at line 21, the page reloads the full
    // snapshot instead of skipping lines 1-20.
    f.responses.push({
        body: makeBody('bbbbbbbbbbbbbbbb', 40, { start: 21, seqStart: 21, prefix: 'startup', pid: 123 }),
    });
    f.responses.push({
        body: makeBody('bbbbbbbbbbbbbbbb', 60, { seqStart: 1, prefix: 'startup', pid: 123 }),
    });
    await f.runTimer(2000);
    assert.deepEqual(
        f.requests.map(request => request.url),
        [
            '/api/logs?limit=1000',
            '/api/logs?limit=1000&since=20&process_id=aaaaaaaaaaaaaaaa',
            '/api/logs?limit=1000',
        ],
    );
    assert.equal(f.rows.children.length, 60);
    assert.match(f.rows.children[0].textContent, /startup-1/);
    assert.match(f.rows.children[59].textContent, /startup-60/);
    assert.match(f.ids['logs-meta'].textContent, /Server process changed/);

    // The next poll stays incremental with the new cursor and process.
    f.responses.push({
        body: {
            ...makeBody('bbbbbbbbbbbbbbbb', 1, { start: 61, seqStart: 61, prefix: 'live', pid: 123 }),
            oldest_seq: 1,
            buffered: 61,
        },
    });
    await f.runTimer(2000);
    assert.equal(f.requests.length, 4);
    assert.equal(f.requests[3].url, '/api/logs?limit=1000&since=60&process_id=bbbbbbbbbbbbbbbb');
    assert.equal(f.rows.children.length, 61);
    assert.match(f.rows.children[60].textContent, /live-61/);
    assert.doesNotMatch(f.ids['logs-meta'].textContent, /Server process changed/);
});

test('server process_id mismatch resets in one request', async () => {
    const f = fixture();
    f.responses.push({ body: makeBody('aaaaaaaaaaaaaaaa', 20) });
    await connect(f);

    f.responses.push({
        body: makeBody('bbbbbbbbbbbbbbbb', 60, { seqStart: 1, reset: true, pid: 123 }),
    });
    await f.runTimer(2000);
    assert.equal(f.requests.length, 2);
    assert.equal(f.requests[1].url, '/api/logs?limit=1000&since=20&process_id=aaaaaaaaaaaaaaaa');
    assert.equal(f.rows.children.length, 60);
    assert.match(f.rows.children[0].textContent, /startup-1/);
    assert.match(f.rows.children[59].textContent, /startup-60/);
    assert.match(f.ids['logs-meta'].textContent, /Server process changed/);
});

test('incremental polls trim only evicted rows and keep retained row nodes', async () => {
    const f = fixture();
    f.responses.push({ body: makeBody('aaaaaaaaaaaaaaaa', 1000, { prefix: 'startup' }) });
    await connect(f);
    assert.equal(f.rows.children.length, 1000);
    const retained = f.rows.children[2];
    assert.match(retained.textContent, /startup-3/);

    f.responses.push({
        body: {
            ...makeBody('aaaaaaaaaaaaaaaa', 2, { start: 1001, seqStart: 1001, prefix: 'live' }),
            buffered: 1000,
        },
    });
    await f.runTimer(2000);
    assert.equal(f.rows.children.length, 1000);
    assert.equal(f.rows.children[0], retained);
    assert.match(f.rows.children[0].textContent, /startup-3/);
    assert.match(f.rows.children[999].textContent, /live-1002/);
    assert.match(f.ids['logs-meta'].textContent, /1000 shown of 1000 loaded/);
});

test('pause during an in-flight poll drops the batch and resume uses the old cursor', async () => {
    const f = fixture();
    f.responses.push({ body: makeBody('aaaaaaaaaaaaaaaa', 20) });
    await connect(f);
    assert.equal(f.rows.children.length, 20);

    let release;
    const pending = new Promise(resolve => { release = resolve; });
    f.responses.push(() => pending);
    const pollDone = f.runTimer(2000);
    await new Promise(setImmediate);

    await f.ids['logs-pause'].dispatch('click');
    assert.equal(f.ids['logs-pause'].textContent, 'Resume');
    assert.equal(f.ids['logs-connection'].textContent, 'Paused');

    release({ body: makeBody('aaaaaaaaaaaaaaaa', 5, { start: 21, seqStart: 21, prefix: 'live' }) });
    await pollDone;
    assert.equal(f.rows.children.length, 20);
    assert.equal(f.ids['logs-connection'].textContent, 'Paused');

    f.responses.push({ body: makeBody('aaaaaaaaaaaaaaaa', 5, { start: 21, seqStart: 21, prefix: 'live' }) });
    await f.ids['logs-pause'].dispatch('click');
    assert.equal(f.ids['logs-pause'].textContent, 'Pause');
    await f.runTimer(0);
    assert.equal(f.requests.length, 3);
    assert.equal(f.requests[2].url, '/api/logs?limit=1000&since=20&process_id=aaaaaaaaaaaaaaaa');
    assert.equal(f.rows.children.length, 25);
    assert.match(f.rows.children[24].textContent, /live-25/);
});

test('request timeout stays active while the response body is parsed', async () => {
    const f = fixture();
    f.responses.push({
        status: 200,
        json: signal => new Promise((resolve, reject) => {
            signal.addEventListener('abort', () => {
                reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
            });
        }),
    });
    f.tokenInput.value = 'admin-token';
    const submit = f.form.dispatch('submit');
    await new Promise(setImmediate);
    assert.ok(
        [...f.timers.values()].some(timer => timer.delay === 15000),
        'body parse must still be guarded by the request timer'
    );

    await Promise.all([f.runTimer(15000), submit]);
    assert.equal(f.requests.length, 1);
    assert.equal(f.ids['logs-view'].hidden, true);
    assert.match(f.ids['logs-gate-error'].textContent, /server timeout/);
    assert.ok(![...f.timers.values()].some(timer => timer.delay === 15000));
});

test('proxy base prefixes the API and scopes token storage per instance', async () => {
    for (const [base, expectedUrl] of [
        ['/api', '/api/api/logs?limit=1000'],
        ['/ap', '/ap/api/logs?limit=1000'],
        ['/pws', '/pws/api/logs?limit=1000'],
    ]) {
        const f = fixture({ base });
        f.responses.push({ body: makeBody('aaaaaaaaaaaaaaaa', 1) });
        await connect(f, { remember: true });
        assert.equal(f.requests[0].url, expectedUrl);
        assert.equal(f.localStorage.getItem(`pw_logs_token:${base}`), 'admin-token');
        assert.equal(f.localStorage.getItem('pw_logs_token'), null);
        assert.equal(f.sessionStorage.getItem('pw_logs_token'), null);
    }
    const plain = fixture();
    plain.responses.push({ body: makeBody('aaaaaaaaaaaaaaaa', 1) });
    await connect(plain, { remember: true });
    assert.equal(plain.localStorage.getItem('pw_logs_token'), 'admin-token');
});

test('logout broadcasts a marker and clears session tokens in other tabs', async () => {
    const f = fixture();
    f.responses.push({ body: makeBody('aaaaaaaaaaaaaaaa', 1) });
    await connect(f, { remember: false });
    assert.equal(f.sessionStorage.getItem('pw_logs_token'), 'admin-token');
    assert.equal(f.localStorage.getItem('pw_logs_token'), null);

    await f.ids['logs-lock'].dispatch('click');
    assert.equal(f.ids['logs-gate'].hidden, false);
    assert.equal(f.sessionStorage.getItem('pw_logs_token'), null);
    assert.ok(f.localStorage.getItem('pw_logs_logout'));

    // Receiver tab with a sessionStorage-only token.
    f.responses.push({ body: makeBody('aaaaaaaaaaaaaaaa', 1) });
    await connect(f, { remember: false });
    assert.equal(f.ids['logs-gate'].hidden, true);
    assert.equal(f.sessionStorage.getItem('pw_logs_token'), 'admin-token');
    f.fireStorage({ key: 'pw_logs_logout', newValue: 'other-tab' });
    await new Promise(setImmediate);
    assert.equal(f.ids['logs-gate'].hidden, false);
    assert.equal(f.sessionStorage.getItem('pw_logs_token'), null);

    // Receiver tab with a remembered token also clears localStorage.
    f.responses.push({ body: makeBody('aaaaaaaaaaaaaaaa', 1) });
    await connect(f, { remember: true });
    assert.equal(f.localStorage.getItem('pw_logs_token'), 'admin-token');
    f.fireStorage({ key: 'pw_logs_logout', newValue: 'other-tab-2' });
    await new Promise(setImmediate);
    assert.equal(f.ids['logs-gate'].hidden, false);
    assert.equal(f.localStorage.getItem('pw_logs_token'), null);
});

test('previous-day timestamps split date and time for wrapping', async () => {
    const f = fixture();
    f.responses.push({
        body: makeBody('aaaaaaaaaaaaaaaa', 1, { time: '2020-01-02T03:04:05.000Z' }),
    });
    await connect(f);
    const timeCell = f.rows.children[0].children[0];
    assert.match(timeCell.textContent, /^\d{4}-\d{2}-\d{2}\n\d{2}:\d{2}:\d{2}\.\d{3}$/);
});
