// Exercise setup token storage scoping/cross-tab cleanup and API timeouts.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const setupSource = fs.readFileSync(
    path.join(__dirname, '../app/static/js/setup.js'),
    'utf8'
);
const exposed = setupSource.replace(
    /\}\)\(\);\s*$/,
    'globalThis.__PWSetupTest = { initSetupTokenStorage, storeSetupToken, clearStoredSetupToken, connectWithToken, refreshStatus, resetSetupSession, api, state, SETUP_TOKEN_KEY, SETUP_REMEMBER_KEY };\n})();\n'
);
assert.notEqual(exposed, setupSource, 'test hook inserted into setup.js');

class Element {
    constructor(id) {
        this.id = id;
        this.value = '';
        this.checked = false;
        this.hidden = false;
        this.className = '';
        this.textContent = '';
        this.listeners = {};
    }
    addEventListener(type, fn) {
        if (!this.listeners[type]) this.listeners[type] = [];
        this.listeners[type].push(fn);
    }
    focus() {
        this.focused = true;
    }
    dispatch(type, event = {}) {
        event.target = event.target || this;
        for (const fn of this.listeners[type] || []) fn(event);
    }
}

class FakeStorage {
    constructor() { this.data = new Map(); }
    getItem(key) { return this.data.has(key) ? this.data.get(key) : null; }
    setItem(key, value) { this.data.set(key, String(value)); }
    removeItem(key) { this.data.delete(key); }
}

function fixture({ base = '', fetchImpl = null } = {}) {
    const elements = {
        'setup-token': new Element('setup-token'),
        'setup-remember': new Element('setup-remember'),
        'global-message': new Element('global-message'),
        'status-card': new Element('status-card'),
    };
    elements['status-card'].hidden = true;
    const document = {
        listeners: {},
        getElementById(id) { return elements[id] || null; },
        addEventListener(type, fn) {
            if (!this.listeners[type]) this.listeners[type] = [];
            this.listeners[type].push(fn);
        },
        querySelector() { return null; },
        querySelectorAll() { return []; },
        body: { contains() { return true; } },
    };
    const window = {
        _BASE: base || undefined,
        listeners: {},
        matchMedia: () => ({ matches: false }),
        scrollTo() {},
        addEventListener(type, fn) {
            if (!this.listeners[type]) this.listeners[type] = [];
            this.listeners[type].push(fn);
        },
    };
    const localStorage = new FakeStorage();
    const sessionStorage = new FakeStorage();
    let nextTimer = 1;
    const timers = new Map();
    const fetchCalls = [];
    const fetchMock = async (url, opts) => {
        fetchCalls.push({ url, opts });
        if (fetchImpl) return fetchImpl(url, opts);
        return { ok: true, status: 200, text: async () => '{"ok":true}' };
    };
    const context = {
        window,
        document,
        localStorage,
        sessionStorage,
        fetch: fetchMock,
        AbortController: global.AbortController,
        setTimeout: (fn, delay) => {
            const id = nextTimer;
            nextTimer += 1;
            timers.set(id, { fn, delay });
            return id;
        },
        clearTimeout: id => timers.delete(id),
        console,
    };
    vm.createContext(context);
    vm.runInContext(exposed, context, { filename: 'setup.js' });
    const api = context.__PWSetupTest;
    api.initSetupTokenStorage();
    const runTimer = async delay => {
        const entry = [...timers.entries()].find(([, timer]) => timer.delay === delay);
        assert.ok(entry, `expected a ${delay}ms timer`);
        timers.delete(entry[0]);
        await entry[1].fn();
        await new Promise(setImmediate);
    };
    return {
        api,
        elements,
        window,
        localStorage,
        sessionStorage,
        fetchCalls,
        timers,
        runTimer,
    };
}

test('setup token and remember keys are scoped by proxy base', () => {
    const f = fixture({ base: '/api' });
    f.elements['setup-remember'].checked = true;
    f.elements['setup-remember'].dispatch('change');
    f.elements['setup-token'].value = ' setup-secret ';
    f.elements['setup-token'].dispatch('input');
    assert.equal(f.localStorage.getItem('pw_setup_token:/api'), 'setup-secret');
    assert.equal(f.localStorage.getItem('pw_setup_remember:/api'), '1');
    assert.equal(f.localStorage.getItem('pw_setup_token'), null);
    assert.equal(f.localStorage.getItem('pw_setup_remember'), null);
    assert.equal(f.sessionStorage.getItem('pw_setup_token:/api'), null);

    const other = fixture({ base: '/ap' });
    other.elements['setup-token'].value = 'other-secret';
    other.elements['setup-token'].dispatch('input');
    assert.equal(other.sessionStorage.getItem('pw_setup_token:/ap'), 'other-secret');
    assert.equal(other.sessionStorage.getItem('pw_setup_token'), null);

    const plain = fixture();
    plain.elements['setup-remember'].checked = true;
    plain.elements['setup-remember'].dispatch('change');
    plain.elements['setup-token'].value = 'plain-secret';
    plain.elements['setup-token'].dispatch('input');
    assert.equal(plain.localStorage.getItem('pw_setup_token'), 'plain-secret');
    assert.equal(plain.localStorage.getItem('pw_setup_remember'), '1');
});

test('setup API URLs include the proxy base when needed', async () => {
    for (const [base, expected] of [
        ['', '/api/setup/status'],
        ['/pws', '/pws/api/setup/status'],
        ['/api', '/api/api/setup/status'],
        ['/ap', '/ap/api/setup/status'],
    ]) {
        const f = fixture({ base });
        f.api.state.token = 'test-token';
        await f.api.api('/status');
        assert.equal(f.fetchCalls.length, 1);
        assert.equal(f.fetchCalls[0].url, expected);
        assert.equal(f.fetchCalls[0].opts.headers['X-PW-Setup-Token'], 'test-token');
    }
});

test('cross-tab removal clears the saved setup token and active session', () => {
    const f = fixture({ base: '/pws' });
    f.elements['setup-remember'].checked = true;
    f.elements['setup-token'].value = 'secret';
    f.elements['setup-token'].dispatch('input');
    f.api.state.token = 'secret';
    f.elements['setup-token'].value = '';
    f.elements['setup-token'].value = 'secret';
    f.elements['status-card'].hidden = false;

    // A different base's removal is ignored.
    for (const fn of f.window.listeners.storage || []) {
        fn({ key: 'pw_setup_token:/other', newValue: null });
    }
    assert.equal(f.api.state.token, 'secret');
    assert.equal(f.elements['setup-token'].value, 'secret');

    for (const fn of f.window.listeners.storage || []) {
        fn({ key: 'pw_setup_token:/pws', newValue: null });
    }
    assert.equal(f.api.state.token, '');
    assert.equal(f.elements['setup-token'].value, '');
    assert.equal(f.elements['setup-remember'].checked, false);
    assert.equal(f.elements['status-card'].hidden, true);
    assert.match(f.elements['global-message'].textContent, /cleared in another tab/);
    assert.match(f.elements['global-message'].className, /warning/);
});

test('cross-tab token removal clears rendered wizard state and returns to step 1', () => {
    const f = fixture({ base: '/pws' });
    f.elements['gateway-list'] = { innerHTML: '<article>old gateway</article>' };
    f.elements['settings-groups'] = { innerHTML: '<details>old settings</details>' };
    f.elements['save-status'] = { textContent: 'Saved', className: 'status-pill ok' };
    f.elements['save-result'] = { textContent: 'saved', className: 'notice success' };
    f.api.state.token = 'secret';
    f.api.state.status = { state: 'configured' };
    f.api.state.schema = { settings: [] };
    f.api.state.step = 4;
    f.api.state.saved = true;
    f.api.state.validated = true;
    f.api.state.gatewaysRendered = true;
    f.api.state.settingsRendered = true;
    f.elements['status-card'].hidden = false;

    for (const fn of f.window.listeners.storage || []) {
        fn({ key: 'pw_setup_token:/pws', newValue: null });
    }

    assert.equal(f.api.state.token, '');
    assert.equal(f.api.state.status, null);
    assert.equal(f.api.state.schema, null);
    assert.equal(f.api.state.step, 1);
    assert.equal(f.api.state.saved, false);
    assert.equal(f.api.state.validated, false);
    assert.equal(f.api.state.gatewaysRendered, false);
    assert.equal(f.api.state.settingsRendered, false);
    assert.equal(f.elements['gateway-list'].innerHTML, '');
    assert.equal(f.elements['settings-groups'].innerHTML, '');
    assert.equal(f.elements['save-status'].textContent, 'Ready');
    assert.equal(f.elements['save-result'].textContent, '');
    assert.equal(f.elements['status-card'].hidden, true);
});

test('failed reconnect clears the previously connected setup view', async () => {
    const f = fixture({
        fetchImpl: async () => ({
            ok: false,
            status: 401,
            text: async () => JSON.stringify({ detail: 'Invalid setup token' }),
        }),
    });
    f.elements['gateway-list'] = { innerHTML: '<article>old gateway</article>' };
    f.elements['settings-groups'] = { innerHTML: '<details>old settings</details>' };
    f.elements['save-status'] = { textContent: 'Saved', className: 'status-pill ok' };
    f.elements['save-result'] = { textContent: 'saved', className: 'notice success' };
    f.elements['setup-token'].value = 'wrong-token';
    f.elements['setup-remember'].checked = true;
    f.api.state.token = 'old-token';
    f.api.state.status = { state: 'configured' };
    f.api.state.schema = { settings: [] };
    f.api.state.step = 3;
    f.api.state.saved = true;
    f.api.state.validated = true;
    f.elements['status-card'].hidden = false;

    await f.api.connectWithToken({ preventDefault() {} });

    assert.equal(f.api.state.token, '');
    assert.equal(f.api.state.status, null);
    assert.equal(f.api.state.schema, null);
    assert.equal(f.api.state.step, 1);
    assert.equal(f.api.state.saved, false);
    assert.equal(f.api.state.validated, false);
    assert.equal(f.elements['gateway-list'].innerHTML, '');
    assert.equal(f.elements['settings-groups'].innerHTML, '');
    assert.equal(f.elements['save-status'].textContent, 'Ready');
    assert.equal(f.elements['save-result'].textContent, '');
    assert.equal(f.elements['status-card'].hidden, true);
    assert.equal(f.elements['setup-token'].value, '');
    assert.equal(f.elements['setup-token'].focused, true);
    assert.equal(f.localStorage.getItem('pw_setup_token'), null);
    assert.equal(f.sessionStorage.getItem('pw_setup_token'), null);
    assert.match(f.elements['global-message'].textContent, /Invalid setup token/);
    assert.match(f.elements['global-message'].className, /error/);
});

test('stale connect responses cannot reopen the view after a session reset', async () => {
    const pending = [];
    const f = fixture({
        fetchImpl: (url) =>
            new Promise((resolve) => {
                pending.push({ url, resolve });
            }),
    });
    f.elements['setup-token'].value = 'secret';
    const request = f.api.connectWithToken({ preventDefault() {} });
    await new Promise(setImmediate);
    assert.equal(pending.length, 2);
    f.api.resetSetupSession();
    for (const item of pending) {
        item.resolve({
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ state: 'configured' }),
        });
    }
    await request;
    assert.equal(f.api.state.token, '');
    assert.equal(f.api.state.status, null);
    assert.equal(f.api.state.schema, null);
    assert.equal(f.elements['status-card'].hidden, true);
});

test('stale status refresh responses are ignored after a session reset', async () => {
    let resolveRequest;
    const f = fixture({
        fetchImpl: () =>
            new Promise((resolve) => {
                resolveRequest = resolve;
            }),
    });
    f.api.state.token = 'secret';
    f.api.state.sessionSeq = 3;
    f.api.state.status = { state: 'configured' };
    const request = f.api.refreshStatus({ silent: true });
    await new Promise(setImmediate);
    f.api.resetSetupSession();
    resolveRequest({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ state: 'configured' }),
    });
    assert.equal(await request, false);
    assert.equal(f.api.state.status, null);
    assert.equal(f.elements['status-card'].hidden, true);
});

function addStatusElements(f) {
    for (const id of [
        'status-pill',
        'status-source',
        'status-path',
        'status-gateways',
        'status-writable',
        'status-warnings',
        'continue-to-gateways',
        'delete-config',
    ]) {
        f.elements[id] = new Element(id);
    }
    f.elements['status-card'].closest = () => null;
}

test('status refresh responses are discarded after a config action started', async () => {
    let resolveRefresh;
    const f = fixture({
        fetchImpl: () =>
            new Promise((resolve) => {
                resolveRefresh = resolve;
            }),
    });
    addStatusElements(f);
    f.api.state.token = 'secret';
    f.api.state.sessionSeq = 3;
    f.api.state.status = { state: 'configured', config_file_revision: 'rev-1' };
    f.api.state.gatewaysRendered = true;
    f.api.state.settingsRendered = true;

    const request = f.api.refreshStatus();
    await new Promise(setImmediate);
    f.api.state.configActionSeq += 1;
    f.api.state.configActionBusy = false;
    f.api.state.status = {
        state: 'restart_required',
        config_file_revision: 'rev-2',
    };
    resolveRefresh({
        ok: true,
        status: 200,
        text: async () =>
            JSON.stringify({
                state: 'configured',
                config_file_revision: 'rev-1',
            }),
    });
    assert.equal(await request, false);
    assert.equal(f.api.state.status.state, 'restart_required');
    assert.equal(f.api.state.status.config_file_revision, 'rev-2');
    assert.equal(f.elements['status-card'].hidden, true);
    assert.equal(f.elements['status-pill'].textContent, '');
});

test('latest status refresh wins over an older response', async () => {
    const pending = [];
    const f = fixture({
        fetchImpl: () =>
            new Promise((resolve) => {
                pending.push(resolve);
            }),
    });
    addStatusElements(f);
    f.api.state.token = 'secret';
    f.api.state.sessionSeq = 3;
    f.api.state.status = { state: 'configured', config_file_revision: 'rev-1' };
    f.api.state.gatewaysRendered = true;
    f.api.state.settingsRendered = true;

    const first = f.api.refreshStatus({ silent: true });
    await new Promise(setImmediate);
    const second = f.api.refreshStatus();
    await new Promise(setImmediate);
    assert.equal(pending.length, 2);
    pending[1]({
        ok: true,
        status: 200,
        text: async () =>
            JSON.stringify({
                state: 'restart_required',
                config_file_revision: 'rev-new',
            }),
    });
    assert.equal(await second, true);
    assert.equal(f.api.state.status.state, 'restart_required');
    pending[0]({
        ok: true,
        status: 200,
        text: async () =>
            JSON.stringify({
                state: 'configured',
                config_file_revision: 'rev-old',
            }),
    });
    assert.equal(await first, false);
    assert.equal(f.api.state.status.state, 'restart_required');
    assert.equal(f.api.state.status.config_file_revision, 'rev-new');
});

test('status refresh clears a stale migration preview when the revision changes', async () => {
    let resolveRefresh;
    const f = fixture({
        fetchImpl: () =>
            new Promise((resolve) => {
                resolveRefresh = resolve;
            }),
    });
    addStatusElements(f);
    Object.assign(f.elements, {
        'env-preview': { hidden: false, textContent: 'old yaml' },
        'activate-env': { hidden: false },
        'env-import-help': { hidden: false, textContent: 'old help' },
        'env-import-status': { textContent: 'old status', className: '' },
    });
    f.api.state.token = 'secret';
    f.api.state.sessionSeq = 3;
    f.api.state.status = {
        state: 'configured',
        config_file_revision: 'rev-1',
    };
    f.api.state.envRevision = 'rev-1';
    f.api.state.envTarget = '/data/gateways.yaml';
    f.api.state.gatewaysRendered = true;
    f.api.state.settingsRendered = true;

    const request = f.api.refreshStatus();
    await new Promise(setImmediate);
    resolveRefresh({
        ok: true,
        status: 200,
        text: async () =>
            JSON.stringify({
                state: 'configured',
                config_file_revision: 'rev-2',
            }),
    });
    assert.equal(await request, true);
    assert.equal(f.api.state.envRevision, null);
    assert.equal(f.api.state.envTarget, null);
    assert.equal(f.elements['env-preview'].hidden, true);
    assert.equal(f.elements['env-preview'].textContent, '');
    assert.equal(f.elements['activate-env'].hidden, true);
    assert.equal(f.elements['env-import-help'].hidden, true);
    assert.equal(f.elements['env-import-help'].textContent, '');
    assert.equal(f.elements['env-import-status'].textContent, '');
});

test('starting a new connection clears stale migration and scan views', () => {
    const f = fixture({ fetchImpl: () => new Promise(() => {}) });
    f.elements['env-preview'] = { hidden: false, textContent: 'old yaml' };
    f.elements['activate-env'] = { hidden: false };
    f.elements['env-import-help'] = { hidden: false, textContent: 'old help' };
    f.elements['env-import-status'] = { textContent: 'old status', className: '' };
    f.elements['scan-results'] = { innerHTML: 'old scan' };
    f.elements['scan-status'] = { textContent: 'Found 1', className: 'hint' };
    f.elements['scan-cidr'] = { value: '192.168.1.0/24' };
    f.elements['scan-output'] = {
        classList: {
            add() {},
        },
    };
    f.elements['scan-output-toggle'] = { setAttribute() {} };
    f.elements['scan-gateways'] = {
        disabled: true,
        textContent: 'Scanning…',
        dataset: {},
    };
    f.elements['setup-token'].value = 'secret';
    f.api.state.envRevision = 'rev';
    f.api.state.envTarget = '/data/gateways.yaml';
    f.api.state.scanSeq = 2;

    f.api.connectWithToken({ preventDefault() {} });

    assert.equal(f.api.state.envRevision, null);
    assert.equal(f.api.state.envTarget, null);
    assert.ok(f.api.state.scanSeq > 2);
    assert.equal(f.elements['env-preview'].hidden, true);
    assert.equal(f.elements['env-preview'].textContent, '');
    assert.equal(f.elements['activate-env'].hidden, true);
    assert.equal(f.elements['env-import-help'].hidden, true);
    assert.equal(f.elements['env-import-status'].textContent, '');
    assert.equal(f.elements['scan-results'].innerHTML, '');
    assert.equal(f.elements['scan-status'].textContent, '');
    assert.equal(f.elements['scan-cidr'].value, '');
    assert.equal(f.elements['scan-gateways'].disabled, false);
    assert.equal(f.elements['scan-gateways'].textContent, 'Scan network');
});

test('setup API honors a longer per-request timeout and strips it from fetch options', async () => {
    let rejectBody;
    const f = fixture({
        fetchImpl: (url, opts) => {
            const body = new Promise((resolve, reject) => {
                rejectBody = reject;
                opts.signal.addEventListener('abort', () => {
                    reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
                });
            });
            return Promise.resolve({
                ok: true,
                status: 200,
                text: () => body,
            });
        },
    });
    f.api.state.token = 'token';
    const request = f.api.api('/fleetapi/start', {
        method: 'POST',
        timeoutMs: 120000,
        body: '{}',
    }).then(
        () => ({ ok: true }),
        error => ({ ok: false, error })
    );
    await new Promise(setImmediate);
    assert.equal(f.fetchCalls.length, 1);
    assert.equal(f.fetchCalls[0].opts.timeoutMs, undefined);
    assert.equal(f.fetchCalls[0].opts.method, 'POST');
    assert.ok([...f.timers.values()].some(timer => timer.delay === 120000));
    assert.ok(![...f.timers.values()].some(timer => timer.delay === 15000));
    await f.runTimer(120000);
    const result = await request;
    assert.equal(result.ok, false);
    assert.match(result.error.message, /Request timed out/);
    assert.equal(result.error.status, 0);
    assert.equal(typeof rejectBody, 'function');
    assert.equal(f.timers.size, 0);
});

test('setup API timeout remains active while reading the response body', async () => {
    let rejectBody;
    const f = fixture({
        fetchImpl: (url, opts) => {
            const body = new Promise((resolve, reject) => {
                rejectBody = reject;
                opts.signal.addEventListener('abort', () => {
                    reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
                });
            });
            return Promise.resolve({
                ok: true,
                status: 200,
                text: () => body,
            });
        },
    });
    f.api.state.token = 'token';
    const request = f.api.api('/status').then(
        () => ({ ok: true }),
        error => ({ ok: false, error })
    );
    await new Promise(setImmediate);
    assert.equal(f.fetchCalls.length, 1);
    assert.ok([...f.timers.values()].some(timer => timer.delay === 15000));
    await f.runTimer(15000);
    const result = await request;
    assert.equal(result.ok, false);
    assert.match(result.error.message, /Request timed out/);
    assert.equal(result.error.status, 0);
    assert.equal(typeof rejectBody, 'function');
    assert.equal(f.timers.size, 0);
});
