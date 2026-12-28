// Exercise the setup status wrappers and v1r request/polling helpers.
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
    'globalThis.__PWSetupTest = { setCloudPhase, setFleetAuthStatus, setFleetCompleteStatus, setFleetStatus, setFleetPhase, setV1rStatus, setV1rAuthStatus, setV1rRegisterStatus, setV1rPhase, applyV1rResult, updateV1rCheckVisibility, updateV1rFormChange, v1rEmailValue, v1rMethodForCard, v1rStatusRequest, registerV1rKey, startV1rPolling, pollV1rVerification, checkV1rKey, clearCloudLoginUi, clearFleetLoginUi, clearV1rLoginUi, resetAuthorizedClients, refreshAuthorizedClients, removeAuthorizedClient, generateKey, checkAuth, copyFleetKey, setGatewayActionBusy, setAuthActionBusy, syncGatewayEmail, syncV1rEmail, syncSiteIdFields, updateCloudAuthVisibility, useCloudAuth, startCloudAuth, completeCloudAuth, importCloudTokens, uploadAuthFile, validateConfig, markDirty, saveConfig, writeYamlConfig, resetSetupSession, scanNetwork, refreshDependencies, scheduleStatusRefresh, clearStatusRefresh, completeFleetSetup, startFleetSetup, completeV1rLogin, startV1rLogin, uploadV1rAuthFile, updateV1rFileSelection, updateAuthFileSelection, focusSetting, focusGateway, openMigration, deleteConfig, activateEnv, previewEnv, state };\n})();\n'
);
assert.notEqual(exposed, setupSource, 'test hook inserted into setup.js');

function harness(options = {}) {
    const fetchCalls = [];
    const timers = [];
    const cleared = [];
    const context = {
        window: {
            matchMedia: () => ({ matches: false }),
            scrollTo() {},
            confirm: options.confirm || (() => false),
            setTimeout(fn, delay) {
                const id = timers.length + 1;
                timers.push({ id, fn, delay });
                return id;
            },
            clearTimeout(id) {
                const index = timers.findIndex((timer) => timer.id === id);
                if (index >= 0) timers.splice(index, 1);
            },
        },
        document: {
            addEventListener() {},
            getElementById(id) {
                return options.elements && options.elements[id]
                    ? options.elements[id]
                    : null;
            },
            querySelector(selector) {
                return options.querySelector
                    ? options.querySelector(selector)
                    : null;
            },
            querySelectorAll(selector) {
                return options.querySelectorAll
                    ? options.querySelectorAll(selector)
                    : [];
            },
            createElement() {
                return {
                    className: "",
                    textContent: "",
                    children: [],
                    appendChild(child) {
                        this.children.push(child);
                    },
                    replaceChildren() {
                        this.children = [];
                    },
                    scrollIntoView() {},
                };
            },
            body: { contains() { return true; } },
        },
        localStorage: {
            getItem() { return null; },
            setItem() {},
            removeItem() {},
        },
        sessionStorage: {
            getItem() { return null; },
            setItem() {},
            removeItem() {},
        },
        fetch: async (url, opts) => {
            fetchCalls.push({ url, opts });
            if (options.fetchImpl) return options.fetchImpl(url, opts);
            return {
                ok: true,
                status: 200,
                text: async () => JSON.stringify({ ok: true }),
            };
        },
        navigator: {
            clipboard: {
                writeText: options.writeClipboard || (async () => {}),
            },
        },
        AbortController: global.AbortController,
        setTimeout: (fn, delay) => {
            const id = timers.length + 1;
            timers.push({ id, fn, delay });
            return id;
        },
        clearTimeout(id) {
            cleared.push(id);
            const index = timers.findIndex((timer) => timer.id === id);
            if (index >= 0) timers.splice(index, 1);
        },
        console,
    };
    vm.createContext(context);
    vm.runInContext(exposed, context, { filename: 'setup.js' });
    return { api: context.__PWSetupTest, fetchCalls, timers, cleared };
}

function statusCard() {
    const elements = {
        '[data-cloud-phase]': { className: 'old', textContent: 'old' },
        '.fleet-auth-status': { className: 'old', textContent: 'old' },
        '.fleet-complete-status': { className: 'old', textContent: 'old' },
        '.fleet-status': { className: 'old', textContent: 'old' },
        '[data-fleet-phase]': { className: 'old', textContent: 'old' },
        '.v1r-status': { className: 'old', textContent: 'old' },
        '.v1r-auth-status': { className: 'old', textContent: 'old' },
        '.v1r-register-status': { className: 'old', textContent: 'old' },
        '[data-v1r-phase]': { className: 'old', textContent: 'old' },
    };
    return {
        elements,
        card: {
            querySelector(selector) { return elements[selector] || null; },
            dataset: { v1rMethod: 'fleet' },
        },
    };
}

function pollingCard(overrides = {}) {
    const values = {
        authpath: ' /data/auth ',
        email: ' owner@example.com ',
        gatewayEmail: '',
        siteid: ' 12345 ',
        mode: 'tedapi_v1r',
        keyPath: '/data/tedapi_rsa_private.pem',
        ...overrides,
    };
    const elements = {
        '[data-field="authpath"]': { value: values.authpath },
        '[data-field="mode"]': { value: values.mode },
        '[data-field="email"]': { value: values.gatewayEmail },
        '[data-field="rsa_key_path"]': { value: values.keyPath },
        '.v1r-email': { value: values.email },
        '[data-field="siteid"]': { value: values.siteid, dataset: { field: 'siteid' } },
        '.v1r-sites': { innerHTML: '' },
        '.v1r-proof': { hidden: true, textContent: '' },
        '.v1r-check': {
            hidden: false,
            textContent: 'Check verification',
            dataset: {},
            disabled: false,
        },
        '.v1r-register': {
            textContent: 'Register with Owner API',
            dataset: {},
            disabled: false,
        },
        '.v1r-register-fleet': {
            textContent: 'Register with FleetAPI',
            dataset: {},
            disabled: false,
        },
        '.connection-diagnostics': { innerHTML: '' },
        '.generate-key': {
            textContent: 'Generate v1r key',
            dataset: {},
            disabled: false,
        },
        '.check-auth': {
            textContent: 'Check auth files',
            dataset: {},
            disabled: false,
        },
        '.v1r-register-status': { className: '', textContent: '' },
        '.v1r-status': { className: '', textContent: '' },
        '[data-v1r-phase]': { className: '', textContent: '' },
    };
    const card = {
        querySelector(selector) { return elements[selector] || null; },
        querySelectorAll(selector) {
            return Object.entries(elements)
                .filter(
                    ([key, value]) =>
                        key.startsWith(".") &&
                        value &&
                        typeof value === "object" &&
                        "disabled" in value &&
                        selector.includes(key)
                )
                .map(([, value]) => value);
        },
        dataset: { v1rMethod: 'fleetapi' },
    };
    elements['[data-field="siteid"]'].closest = () => card;
    return { elements, card };
}

test('setup status wrappers preserve their classes and text behavior', () => {
    const { api } = harness();
    const { card, elements } = statusCard();

    api.setCloudPhase(card, 'Cloud ready', 'ok');
    assert.equal(elements['[data-cloud-phase]'].className, 'status-pill ok');
    assert.equal(elements['[data-cloud-phase]'].textContent, 'Cloud ready');

    api.setFleetAuthStatus(card, 'Fleet auth', 'warning');
    assert.equal(
        elements['.fleet-auth-status'].className,
        'v1r-auth-status fleet-auth-status warning'
    );
    assert.equal(elements['.fleet-auth-status'].textContent, 'Fleet auth');

    api.setFleetCompleteStatus(card, '', 'error');
    assert.equal(
        elements['.fleet-complete-status'].className,
        'v1r-auth-status fleet-complete-status error'
    );
    assert.equal(elements['.fleet-complete-status'].textContent, '');

    api.setFleetStatus(card, 'Fleet status', 'success');
    assert.equal(
        elements['.fleet-status'].className,
        'v1r-register-status fleet-status success'
    );
    assert.equal(elements['.fleet-status'].textContent, 'Fleet status');

    api.setFleetPhase(card, undefined, '');
    assert.equal(elements['[data-fleet-phase]'].className, 'status-pill');
    assert.equal(elements['[data-fleet-phase]'].textContent, undefined);

    api.setV1rStatus(card, 'V1r status', 'error');
    assert.equal(elements['.v1r-status'].className, 'v1r-status error');
    assert.equal(elements['.v1r-status'].textContent, 'V1r status');

    api.setV1rAuthStatus(card, '', 'warning');
    assert.equal(elements['.v1r-auth-status'].className, 'v1r-auth-status warning');
    assert.equal(elements['.v1r-auth-status'].textContent, '');

    api.setV1rRegisterStatus(card, 'Register status', 'success');
    assert.equal(elements['.v1r-register-status'].className, 'v1r-register-status success');
    assert.equal(elements['.v1r-register-status'].textContent, 'Register status');

    api.setV1rPhase(card, 'Verified', 'ok');
    assert.equal(elements['[data-v1r-phase]'].className, 'status-pill ok');
    assert.equal(elements['[data-v1r-phase]'].textContent, 'Verified');

    const missing = { querySelector() { return null; } };
    assert.doesNotThrow(() => api.setCloudPhase(missing, 'ignored', 'ok'));
    for (const wrapper of [
        api.setFleetAuthStatus,
        api.setFleetCompleteStatus,
        api.setFleetStatus,
        api.setFleetPhase,
        api.setV1rStatus,
        api.setV1rAuthStatus,
        api.setV1rRegisterStatus,
        api.setV1rPhase,
    ]) {
        assert.throws(
            () => wrapper(missing, 'ignored', 'ok'),
            (error) => error.name === 'TypeError' && /className/.test(error.message)
        );
    }
});

test('setup status auto-refresh only schedules for unreachable gateways', () => {
    const { api, timers, cleared } = harness();
    api.state.token = 'test-token';
    api.state.status = { state: 'configured' };
    api.scheduleStatusRefresh();
    assert.equal(timers.length, 0);

    api.state.status = { state: 'unreachable' };
    api.scheduleStatusRefresh();
    assert.equal(timers.length, 1);
    assert.equal(timers[0].delay, 2000);
    const first = api.state.statusRefreshTimer;

    api.scheduleStatusRefresh();
    assert.equal(timers.length, 1);
    assert.deepEqual(cleared, [first]);

    api.clearStatusRefresh();
    assert.equal(api.state.statusRefreshTimer, null);
    assert.equal(timers.length, 0);

    api.state.token = '';
    api.scheduleStatusRefresh();
    assert.equal(timers.length, 0);
});

test('v1r status request keeps the existing payload and headers', async () => {
    const { api, fetchCalls } = harness();
    api.state.token = 'test-token';
    const { card } = pollingCard();

    const result = await api.v1rStatusRequest(card);

    assert.equal(result.ok, true);
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].url, '/api/setup/v1r/register/status');
    assert.equal(fetchCalls[0].opts.method, 'POST');
    assert.equal(fetchCalls[0].opts.headers['X-PW-Setup-Token'], 'test-token');
    assert.deepEqual(JSON.parse(fetchCalls[0].opts.body), {
        authpath: '/data/auth',
        email: 'owner@example.com',
        siteid: '12345',
        method: 'fleetapi',
        rsa_key_path: '/data/tedapi_rsa_private.pem',
    });

    const defaultCard = pollingCard();
    defaultCard.card.dataset = {};
    await api.v1rStatusRequest(defaultCard.card);
    assert.equal(fetchCalls.length, 2);
    assert.equal(JSON.parse(fetchCalls[1].opts.body).method, 'auto');

    const fleetCard = pollingCard({ mode: 'hybrid_fleetapi', keyPath: ' /keys/custom.pem ' });
    fleetCard.card.dataset = {};
    await api.v1rStatusRequest(fleetCard.card);
    const fleetPayload = JSON.parse(fetchCalls[2].opts.body);
    assert.equal(fleetPayload.method, 'fleetapi');
    assert.equal(fleetPayload.rsa_key_path, '/keys/custom.pem');
});

test('v1r status request falls back to the gateway email when the v1r email is blank', async () => {
    const { api, fetchCalls } = harness();
    const { card } = pollingCard({ email: '   ', gatewayEmail: ' gateway@example.com ' });

    await api.v1rStatusRequest(card);

    const payload = JSON.parse(fetchCalls[0].opts.body);
    assert.equal(payload.email, 'gateway@example.com');

    const explicit = pollingCard({ email: 'owner@example.com', gatewayEmail: 'gateway@example.com' });
    await api.v1rStatusRequest(explicit.card);
    assert.equal(JSON.parse(fetchCalls[1].opts.body).email, 'owner@example.com');
});

test('automatic v1r polling keeps three attempts at five seconds', async () => {
    const { api, fetchCalls, timers } = harness();
    const { card } = pollingCard();

    api.startV1rPolling(card);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(fetchCalls.length, 1);
    assert.equal(timers.length, 1);
    assert.equal(timers[0].delay, 5000);

    await timers[0].fn();
    assert.equal(fetchCalls.length, 2);
    assert.equal(timers.length, 2);
    assert.equal(timers[1].delay, 5000);

    await timers[1].fn();
    assert.equal(fetchCalls.length, 3);
    assert.equal(timers.length, 2);
});

test('automatic v1r polling does not request without a site id', async () => {
    const { api, fetchCalls, timers } = harness();
    const { card } = pollingCard({ siteid: '   ' });

    api.startV1rPolling(card);
    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.equal(fetchCalls.length, 0);
    assert.equal(timers.length, 0);
});

test('manual v1r polling keeps ten second retry and 120 second deadline', async () => {
    const { api, fetchCalls, timers } = harness();
    const { card, elements } = pollingCard();

    await api.pollV1rVerification(card, Date.now() + 120000, true);
    assert.equal(fetchCalls.length, 1);
    assert.equal(timers.length, 1);
    assert.equal(timers[0].delay, 10000);
    assert.equal(elements['.v1r-check'].disabled, true);
    assert.match(
        elements['.v1r-status'].textContent,
        /Waiting for verification/
    );

    timers.length = 0;
    await api.pollV1rVerification(card, Date.now() - 1, false);
    assert.equal(timers.length, 0);
    assert.match(
        elements['.v1r-status'].textContent,
        /still pending after 120 seconds/
    );
    assert.equal(elements['.v1r-check'].disabled, false);
});

test('manual v1r polling still sends an empty site id like before', async () => {
    const { api, fetchCalls } = harness();
    const { card } = pollingCard({ siteid: '   ' });

    await api.pollV1rVerification(card, Date.now() + 120000, true);

    assert.equal(fetchCalls.length, 1);
    assert.equal(JSON.parse(fetchCalls[0].opts.body).siteid, '');
});

test('Check verification stays visible for unknown and verified v1r key states', () => {
    const { api } = harness();
    const { card, elements } = pollingCard();
    const base = {
        fingerprint: '9baf986162016ddd',
        private_key_path: '/data/tedapi_rsa_private.pem',
        needs_site: false,
        sites: [],
    };

    api.applyV1rResult(card, {
        ...base,
        state: null,
        message: 'No key state was reported. Check verification again.',
    });
    assert.equal(elements['.v1r-check'].hidden, false);
    assert.equal(elements['.v1r-proof'].hidden, true);
    assert.equal(elements['[data-v1r-phase]'].textContent, 'Check status');
    assert.match(elements['.v1r-status'].textContent, /No key state was reported/);
    assert.match(elements['.v1r-status'].textContent, /Fingerprint: 9baf986162016ddd/);

    api.applyV1rResult(card, {
        ...base,
        state: 3,
        verified: true,
        pending: false,
        message: 'Key is VERIFIED and ready for use.',
    });
    assert.equal(elements['.v1r-check'].hidden, false);
    assert.equal(elements['.v1r-proof'].hidden, true);
    assert.equal(elements['[data-v1r-phase]'].textContent, 'Verified');

    api.applyV1rResult(card, {
        ...base,
        state: 1,
        pending: true,
        proof_hint: 'Physical proof instructions',
        message: 'Key registered.',
    });
    assert.equal(elements['.v1r-check'].hidden, false);
    assert.equal(elements['.v1r-proof'].hidden, false);
    assert.equal(elements['[data-v1r-phase]'].textContent, 'Pending verification');

    api.applyV1rResult(card, {
        ...base,
        state: null,
        needs_site: true,
        message: 'Select the Tesla energy site for this gateway, then register the key.',
    });
    assert.equal(elements['.v1r-check'].hidden, true);
    assert.equal(elements['[data-v1r-phase]'].textContent, 'Select site');
});

test('Check verification visibility follows v1r mode and configured key path', () => {
    const { api } = harness();
    const makeCard = (mode, key) => {
        const elements = {
            '.v1r-check': { hidden: true },
            '[data-field="mode"]': { value: mode },
            '[data-field="rsa_key_path"]': { value: key },
        };
        return {
            elements,
            card: {
                querySelector(selector) {
                    return elements[selector] || null;
                },
            },
        };
    };

    for (const mode of ['tedapi_v1r', 'hybrid', 'hybrid_fleetapi']) {
        const { card, elements } = makeCard(mode, '/data/tedapi_rsa_private.pem');
        api.updateV1rCheckVisibility(card);
        assert.equal(elements['.v1r-check'].hidden, false, mode);
    }
    for (const [mode, key] of [
        ['tedapi_v1r', ''],
        ['local', '/data/tedapi_rsa_private.pem'],
        ['cloud', '/data/tedapi_rsa_private.pem'],
        ['tedapi', '/data/tedapi_rsa_private.pem'],
    ]) {
        const { card, elements } = makeCard(mode, key);
        api.updateV1rCheckVisibility(card);
        assert.equal(elements['.v1r-check'].hidden, true, `${mode}:${key}`);
    }
    const missing = { querySelector() { return null; } };
    assert.doesNotThrow(() => api.updateV1rCheckVisibility(missing));
});

test('needs_site keeps Check verification hidden until a site is selected', () => {
    const { api } = harness();
    const { card, elements } = pollingCard({ siteid: '   ' });
    const needsSite = {
        fingerprint: '9baf986162016ddd',
        private_key_path: '/data/tedapi_rsa_private.pem',
        needs_site: true,
        sites: [],
        message: 'Select the Tesla energy site for this gateway, then register the key.',
    };

    api.applyV1rResult(card, needsSite);
    assert.equal(elements['.v1r-check'].hidden, true);

    // Editing unrelated fields while the site is still missing must not reveal it.
    elements['.v1r-email'].value = 'other@example.com';
    api.updateV1rFormChange(card);
    assert.equal(elements['.v1r-check'].hidden, true);

    elements['[data-field="siteid"]'].value = '12345';
    api.updateV1rFormChange(card);
    assert.equal(elements['.v1r-check'].hidden, false);
});

test('read-only v1r status results never overwrite the form or mark it dirty', () => {
    const { api } = harness();
    const { card, elements } = pollingCard({
        keyPath: '/keys/custom.pem',
        siteid: '12345',
    });
    api.state.saved = true;
    api.state.savedSnapshot = 'saved-snapshot';
    api.state.validated = true;

    api.applyV1rResult(
        card,
        {
            verified: true,
            pending: false,
            timed_out: false,
            removed: false,
            needs_site: false,
            fingerprint: '9baf986162016ddd',
            private_key_path: '/data/tedapi_rsa_private.pem',
            siteid: '99999',
            sites: [],
            message: 'Key is VERIFIED and ready for use.',
        },
        { readOnly: true }
    );

    assert.equal(elements['[data-field="rsa_key_path"]'].value, '/keys/custom.pem');
    assert.equal(elements['[data-field="siteid"]'].value, '12345');
    assert.equal(api.state.saved, true);
    assert.equal(api.state.savedSnapshot, 'saved-snapshot');
    assert.equal(api.state.validated, true);
    assert.equal(elements['[data-v1r-phase]'].textContent, 'Verified');
});

test('registration results only mark the form dirty when values actually change', () => {
    const { api } = harness();
    const { card, elements } = pollingCard({
        keyPath: '/data/tedapi_rsa_private.pem',
        siteid: '12345',
    });
    // pollingCard overrides siteid with the exact value stored in the field.
    elements['[data-field="siteid"]'].value = '12345';
    const result = {
        verified: true,
        pending: false,
        timed_out: false,
        removed: false,
        needs_site: false,
        fingerprint: '9baf986162016ddd',
        private_key_path: '/data/tedapi_rsa_private.pem',
        siteid: '12345',
        sites: [],
        message: 'Key is VERIFIED and ready for use.',
    };

    api.state.saved = true;
    api.state.savedSnapshot = 'saved-snapshot';
    api.state.validated = true;
    api.applyV1rResult(card, result);
    assert.equal(api.state.saved, true);
    assert.equal(api.state.savedSnapshot, 'saved-snapshot');

    api.applyV1rResult(card, {
        ...result,
        private_key_path: '/keys/generated.pem',
    });
    assert.equal(elements['[data-field="rsa_key_path"]'].value, '/keys/generated.pem');
    assert.equal(api.state.saved, false);
    assert.equal(api.state.savedSnapshot, null);
    assert.equal(api.state.validated, false);
});

test('failed v1r registration restores Check verification and sends the key path', async () => {
    const fetchPayloads = [];
    const { api } = harness({
        fetchImpl: async (url, opts) => {
            fetchPayloads.push(JSON.parse(opts.body));
            return {
                ok: false,
                status: 500,
                text: async () => JSON.stringify({ detail: 'Simulated failure' }),
            };
        },
    });
    const { card, elements } = pollingCard({ keyPath: '/keys/custom.pem' });
    elements['.v1r-check'].hidden = false;

    await api.registerV1rKey(card, 'fleetapi');

    assert.equal(elements['.v1r-check'].hidden, false);
    assert.equal(elements['.v1r-register-status'].textContent, 'Simulated failure');
    assert.equal(elements['[data-v1r-phase]'].textContent, 'Action required');
    assert.equal(elements['.v1r-register-fleet'].disabled, false);
    assert.equal(elements['.v1r-register-fleet'].textContent, 'Register with FleetAPI');
    assert.equal(elements['.v1r-register'].disabled, false);
    assert.deepEqual(fetchPayloads[0], {
        authpath: '/data/auth',
        email: 'owner@example.com',
        siteid: '12345',
        method: 'fleetapi',
        rsa_key_path: '/keys/custom.pem',
    });
});

test('login helpers clear stale cloud, fleet and v1r login UI', () => {
    const { api } = harness();
    const elements = {
        '.cloud-link': { innerHTML: 'old link' },
        '.cloud-login-result': { hidden: false },
        '.fleet-login-result': { hidden: false },
        '.fleet-login-link': { hidden: false },
        '.v1r-login-result': { hidden: false },
        '.v1r-login-link': { hidden: false },
    };
    const card = {
        querySelector(selector) { return elements[selector] || null; },
    };

    api.clearCloudLoginUi(card);
    api.clearFleetLoginUi(card);
    api.clearV1rLoginUi(card);

    assert.equal(elements['.cloud-link'].innerHTML, '');
    assert.equal(elements['.cloud-login-result'].hidden, true);
    assert.equal(elements['.fleet-login-result'].hidden, true);
    assert.equal(elements['.fleet-login-link'].hidden, true);
    assert.equal(elements['.v1r-login-result'].hidden, true);
    assert.equal(elements['.v1r-login-link'].hidden, true);
});

test('site, email and v1r email sync only report actual changes', () => {
    const siteInput = { value: '12345', dataset: { field: 'siteid' } };
    const siteCard = {
        querySelector(selector) {
            return selector === '[data-field="siteid"]' ? siteInput : null;
        },
    };
    siteInput.closest = () => siteCard;
    const { api } = harness({
        querySelectorAll: (selector) =>
            selector.includes('siteid') ? [siteInput] : [],
    });
    assert.equal(api.syncSiteIdFields('12345', siteCard), false);
    assert.equal(api.syncSiteIdFields('99999', siteCard), true);
    assert.equal(siteInput.value, '99999');

    const email = { value: 'owner@example.com' };
    const emailCard = {
        querySelector(selector) {
            return selector === '[data-field="email"]' ? email : null;
        },
    };
    assert.equal(api.syncGatewayEmail(emailCard, 'owner@example.com'), false);
    assert.equal(api.syncGatewayEmail(emailCard, 'new@example.com'), true);
    assert.equal(email.value, 'new@example.com');

    const v1rEmail = { value: '' };
    const gatewayEmail = { value: '' };
    const v1rCard = {
        querySelector(selector) {
            if (selector === '.v1r-email') return v1rEmail;
            if (selector === '[data-field="email"]') return gatewayEmail;
            return null;
        },
    };
    assert.equal(
        api.syncV1rEmail(v1rCard, 'owner@example.com', { gatewayIfEmpty: true }),
        true
    );
    assert.equal(v1rEmail.value, 'owner@example.com');
    assert.equal(gatewayEmail.value, 'owner@example.com');
    assert.equal(
        api.syncV1rEmail(v1rCard, 'other@example.com', { gatewayIfEmpty: true }),
        false
    );
    assert.equal(v1rEmail.value, 'other@example.com');
    assert.equal(gatewayEmail.value, 'owner@example.com');
});

test('site changes outside the card clear needs_site and reveal Check verification', () => {
    let siteInput = null;
    const { api } = harness({
        querySelectorAll: (selector) =>
            selector.includes('siteid') && siteInput ? [siteInput] : [],
    });
    const { card, elements } = pollingCard({ siteid: '' });
    siteInput = elements['[data-field="siteid"]'];
    api.applyV1rResult(card, {
        fingerprint: '9baf986162016ddd',
        private_key_path: '/data/tedapi_rsa_private.pem',
        needs_site: true,
        sites: [],
        message: 'Select the Tesla energy site for this gateway, then register the key.',
    });
    assert.equal(elements['.v1r-check'].hidden, true);
    assert.equal(api.syncSiteIdFields('12345', card), true);
    assert.equal(siteInput.value, '12345');
    assert.equal(elements['.v1r-check'].hidden, false);
});

test('generateKey sends the configured key path and only marks dirty on change', async () => {
    let next = {
        created: false,
        private_key_path: '/keys/custom.pem',
        public_key_path: '/keys/tedapi_rsa_public.der',
        fingerprint: 'abc',
        registration_required: true,
    };
    const { api, fetchCalls } = harness({
        fetchImpl: async () => ({
            ok: true,
            status: 200,
            text: async () => JSON.stringify(next),
        }),
    });
    const { card, elements } = pollingCard({ keyPath: '/keys/custom.pem' });
    api.state.saved = true;
    api.state.savedSnapshot = 'saved-snapshot';
    api.state.validated = true;

    await api.generateKey(card);
    assert.deepEqual(JSON.parse(fetchCalls[0].opts.body), {
        authpath: '/data/auth',
        rsa_key_path: '/keys/custom.pem',
    });
    assert.equal(elements['[data-field="rsa_key_path"]'].value, '/keys/custom.pem');
    assert.equal(api.state.saved, true);
    assert.equal(api.state.savedSnapshot, 'saved-snapshot');
    assert.equal(api.state.validated, true);

    next = { ...next, private_key_path: '/keys/generated.pem' };
    await api.generateKey(card);
    assert.equal(elements['[data-field="rsa_key_path"]'].value, '/keys/generated.pem');
    assert.equal(api.state.saved, false);
    assert.equal(api.state.savedSnapshot, null);
    assert.equal(api.state.validated, false);
});

test('checkAuth serializes gateway actions while running', async () => {
    let resolveResponse;
    const pending = new Promise((resolve) => {
        resolveResponse = resolve;
    });
    const { api } = harness({ fetchImpl: () => pending });
    const testButton = { disabled: false, dataset: {} };
    const checkButton = {
        disabled: false,
        dataset: {},
        textContent: 'Check auth files',
    };
    const elements = {
        '.connection-diagnostics': { innerHTML: '' },
        '.check-auth': checkButton,
        '[data-field="mode"]': { value: 'hybrid' },
        '[data-field="authpath"]': { value: '/data' },
    };
    const card = {
        querySelector(selector) {
            return elements[selector] || null;
        },
        querySelectorAll() {
            return [testButton, checkButton];
        },
    };

    const request = api.checkAuth(card);
    assert.equal(testButton.disabled, true);
    assert.equal(checkButton.disabled, true);
    resolveResponse({
        ok: true,
        status: 200,
        text: async () =>
            JSON.stringify({ ready: true, files: { auth: true } }),
    });
    await request;
    assert.equal(testButton.disabled, false);
    assert.equal(checkButton.disabled, false);
    assert.match(
        elements['.connection-diagnostics'].innerHTML,
        /All required auth files are present/
    );
});

test('setGatewayActionBusy also disables authorized-client remove buttons', () => {
    const { api } = harness();
    const remove = { disabled: false, dataset: {} };
    const card = {
        querySelectorAll() {
            return [remove];
        },
    };
    api.setGatewayActionBusy(card, true);
    assert.equal(remove.disabled, true);
    assert.equal(remove.dataset.busyWasEnabled, 'true');
    api.setGatewayActionBusy(card, false);
    assert.equal(remove.disabled, false);
    assert.equal(remove.dataset.busyWasEnabled, undefined);
});

test('stale Check verification response cannot overwrite a new registration', async () => {
    let resolveStatus;
    let resolveRegister;
    const { api, timers } = harness({
        fetchImpl: (url) => {
            if (url.endsWith('/v1r/register/status')) {
                return new Promise((resolve) => {
                    resolveStatus = resolve;
                });
            }
            if (url.endsWith('/v1r/register')) {
                return new Promise((resolve) => {
                    resolveRegister = resolve;
                });
            }
            return Promise.resolve({
                ok: true,
                status: 200,
                text: async () => '{}',
            });
        },
    });
    const { card, elements } = pollingCard();

    const checkPromise = api.checkV1rKey(card);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(elements['.v1r-check'].disabled, true);

    const registerPromise = api.registerV1rKey(card, 'owner');
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(elements['.v1r-register'].disabled, true);
    assert.equal(elements['.v1r-register-fleet'].disabled, true);
    assert.equal(elements['[data-v1r-phase]'].textContent, 'Registering');

    resolveStatus({
        ok: true,
        status: 200,
        text: async () =>
            JSON.stringify({
                verified: true,
                pending: false,
                timed_out: false,
                removed: false,
                needs_site: false,
                state: 3,
                siteid: '12345',
                fingerprint: 'abc',
                private_key_path: '/data/tedapi_rsa_private.pem',
                sites: [],
                message: 'Key is VERIFIED and ready for use.',
            }),
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(elements['[data-v1r-phase]'].textContent, 'Registering');
    assert.equal(
        elements['.v1r-register-status'].textContent,
        'Registering the v1r key…'
    );
    assert.equal(elements['.v1r-check'].hidden, true);
    assert.equal(
        timers.filter((timer) => timer.delay === 5000 || timer.delay === 10000)
            .length,
        0
    );

    resolveRegister({
        ok: true,
        status: 200,
        text: async () =>
            JSON.stringify({
                verified: true,
                pending: false,
                timed_out: false,
                removed: false,
                needs_site: false,
                state: 3,
                siteid: '12345',
                fingerprint: 'abc',
                private_key_path: '/data/tedapi_rsa_private.pem',
                sites: [],
                message: 'Key is VERIFIED and ready for use.',
            }),
    });
    await registerPromise;
    await checkPromise;
    assert.equal(elements['.v1r-register'].disabled, false);
    assert.equal(elements['.v1r-register-fleet'].disabled, false);
    assert.equal(elements['[data-v1r-phase]'].textContent, 'Verified');
    assert.equal(elements['.v1r-check'].hidden, false);
});

test('authorized-client refresh ignores responses after a mode reset', async () => {
    let resolveRequest;
    const { api } = harness({
        fetchImpl: () =>
            new Promise((resolve) => {
                resolveRequest = resolve;
            }),
    });
    const refreshButton = {
        disabled: false,
        dataset: {},
        textContent: 'Refresh keys',
    };
    const detailsToggle = { disabled: false, checked: false };
    const elements = {
        '.authorized-clients-refresh': refreshButton,
        '.authorized-clients-details': detailsToggle,
        '.authorized-clients-status': { className: '', textContent: '' },
        '[data-authorized-clients-phase]': { className: '', textContent: '' },
        '.authorized-clients-list': {
            innerHTML: '<div class="hint">initial</div>',
        },
    };
    const card = {
        querySelector(selector) {
            return elements[selector] || null;
        },
        querySelectorAll() {
            return [];
        },
        dataset: {},
    };

    const request = api.refreshAuthorizedClients(card, false);
    assert.equal(refreshButton.disabled, true);
    api.resetAuthorizedClients(card);
    assert.match(
        elements['.authorized-clients-list'].innerHTML,
        /Refresh to read/
    );
    resolveRequest({
        ok: true,
        status: 200,
        text: async () =>
            JSON.stringify({
                clients: [{ fingerprint: 'a'.repeat(64), current_key: false }],
                details: false,
            }),
    });
    await request;
    assert.match(
        elements['.authorized-clients-list'].innerHTML,
        /Refresh to read/
    );
    assert.equal(refreshButton.disabled, false);
    assert.equal(detailsToggle.disabled, false);
});

test('cloud auth actions are mutually busy and ignore stale responses after reset', async () => {
    let resolveUse;
    const newSite = { value: "" };
    const { api, fetchCalls } = harness({
        fetchImpl: () =>
            new Promise((resolve) => {
                resolveUse = resolve;
            }),
        querySelectorAll: (selector) =>
            selector.includes("siteid") ? [newSite] : [],
    });
    const cloudStart = {
        disabled: false,
        dataset: {},
        textContent: "Start Tesla login",
    };
    const cloudUse = {
        disabled: false,
        dataset: {},
        textContent: "Use existing Cloud auth",
    };
    const elements = {
        '[data-field="email"]': { value: "owner@example.com" },
        '[data-field="authpath"]': { value: "/data" },
        '[data-field="siteid"]': { value: "12345", dataset: { field: "siteid" } },
        ".cloud-messages": {
            innerHTML: "",
            querySelectorAll() {
                return [];
            },
        },
        ".cloud-start": cloudStart,
        ".cloud-use-existing": cloudUse,
        ".cloud-auth-upload": {
            disabled: false,
            dataset: {},
            textContent: "Import Cloud auth file",
        },
    };
    const card = {
        querySelector(selector) {
            return elements[selector] || null;
        },
        querySelectorAll(selector) {
            return Object.entries(elements)
                .filter(
                    ([key, value]) =>
                        key.startsWith(".") &&
                        value &&
                        typeof value === "object" &&
                        "disabled" in value &&
                        selector.includes(key)
                )
                .map(([, value]) => value);
        },
        dataset: {},
    };
    elements['[data-field="siteid"]'].closest = () => card;
    api.state.token = "token";

    const request = api.useCloudAuth(card);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(cloudUse.disabled, true);
    assert.equal(cloudStart.disabled, true);
    assert.equal(elements[".cloud-auth-upload"].disabled, true);

    api.resetSetupSession();
    resolveUse({
        ok: true,
        status: 200,
        text: async () =>
            JSON.stringify({
                saved: true,
                email: "owner@example.com",
                authpath: "/data",
                sites: [{ siteid: "99999", name: "Other" }],
                siteid: "99999",
                needs_site: false,
                notes: ["Existing Cloud auth loaded."],
            }),
    });
    await request;
    assert.equal(newSite.value, "");
    assert.equal(cloudUse.disabled, false);
    assert.equal(cloudStart.disabled, false);
    assert.match(
        elements[".cloud-messages"].innerHTML,
        /Checking the existing Tesla auth file/
    );
    assert.equal(fetchCalls.length, 1);
});

test('registration fills an empty gateway email and reports dirty correctly', async () => {
    const { api } = harness({
        fetchImpl: async () => ({
            ok: true,
            status: 200,
            text: async () =>
                JSON.stringify({
                    state: 3,
                    state_name: "VERIFIED",
                    verified: true,
                    pending: false,
                    timed_out: false,
                    removed: false,
                    needs_site: false,
                    email: "owner@example.com",
                    siteid: "12345",
                    fingerprint: "abc",
                    private_key_path: "/data/tedapi_rsa_private.pem",
                    sites: [],
                    message: "Key is VERIFIED and ready for use.",
                }),
        }),
    });
    const { card, elements } = pollingCard({ gatewayEmail: "" });
    card.dataset = {};
    api.state.saved = true;
    api.state.savedSnapshot = "saved-snapshot";
    api.state.validated = true;

    await api.registerV1rKey(card, "owner");

    assert.equal(elements['[data-field="email"]'].value, "owner@example.com");
    assert.equal(elements[".v1r-email"].value, "owner@example.com");
    assert.equal(card.dataset.v1rMethod, "owner");
    assert.equal(api.state.saved, false);
    assert.equal(api.state.savedSnapshot, null);
    assert.equal(api.state.validated, false);
});

test('failed registration restores the previous method and context changes clear it', async () => {
    const { api } = harness({
        fetchImpl: async () => ({
            ok: false,
            status: 500,
            text: async () =>
                JSON.stringify({ detail: "Simulated registration failure" }),
        }),
    });
    const { card, elements } = pollingCard();
    card.dataset = { v1rMethod: "owner" };
    await api.registerV1rKey(card, "fleetapi");
    assert.equal(card.dataset.v1rMethod, "owner");
    assert.equal(
        elements[".v1r-register-status"].textContent,
        "Simulated registration failure"
    );

    api.updateV1rFormChange(card);
    elements['[data-field="authpath"]'].value = "/other";
    api.updateV1rFormChange(card);
    assert.equal(card.dataset.v1rMethod, undefined);
});

test('checkAuth discards results when connection settings change', async () => {
    let resolveResponse;
    const { api } = harness({
        fetchImpl: () =>
            new Promise((resolve) => {
                resolveResponse = resolve;
            }),
    });
    const testButton = { disabled: false, dataset: {} };
    const checkButton = {
        disabled: false,
        dataset: {},
        textContent: "Check auth files",
    };
    const elements = {
        ".connection-diagnostics": { innerHTML: "" },
        ".check-auth": checkButton,
        '[data-field="mode"]': { value: "hybrid" },
        '[data-field="authpath"]': { value: "/data" },
    };
    const card = {
        querySelector(selector) {
            return elements[selector] || null;
        },
        querySelectorAll() {
            return [testButton, checkButton];
        },
        dataset: {},
    };

    const request = api.checkAuth(card);
    await new Promise((resolve) => setTimeout(resolve, 0));
    elements['[data-field="mode"]'].value = "fleetapi";
    resolveResponse({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ready: true, files: { auth: true } }),
    });
    await request;
    assert.match(
        elements[".connection-diagnostics"].innerHTML,
        /Connection settings changed/
    );
    assert.doesNotMatch(
        elements[".connection-diagnostics"].innerHTML,
        /All required auth files/
    );
    assert.equal(checkButton.disabled, false);
});

test('cloud auth action discards results when form context changes during request', async () => {
    let resolveUse;
    const { api } = harness({
        fetchImpl: () =>
            new Promise((resolve) => {
                resolveUse = resolve;
            }),
    });
    const cloudStart = {
        disabled: false,
        dataset: {},
        textContent: "Start Tesla login",
    };
    const cloudUse = {
        disabled: false,
        dataset: {},
        textContent: "Use existing Cloud auth",
    };
    const phase = { className: "", textContent: "" };
    const elements = {
        '[data-field="email"]': { value: "owner@example.com" },
        '[data-field="authpath"]': { value: "/data" },
        '[data-field="siteid"]': { value: "12345" },
        "[data-cloud-phase]": phase,
        ".cloud-messages": {
            innerHTML: "",
            querySelectorAll() {
                return [];
            },
        },
        ".cloud-start": cloudStart,
        ".cloud-use-existing": cloudUse,
    };
    const card = {
        querySelector(selector) {
            return elements[selector] || null;
        },
        querySelectorAll(selector) {
            return Object.entries(elements)
                .filter(
                    ([key, value]) =>
                        key.startsWith(".") &&
                        value &&
                        typeof value === "object" &&
                        "disabled" in value &&
                        selector.includes(key)
                )
                .map(([, value]) => value);
        },
        dataset: {},
    };
    api.state.token = "token";

    const request = api.useCloudAuth(card);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(cloudStart.disabled, true);
    elements['[data-field="authpath"]'].value = "/other";
    resolveUse({
        ok: true,
        status: 200,
        text: async () =>
            JSON.stringify({
                saved: true,
                email: "new@example.com",
                authpath: "/other",
                sites: [{ siteid: "99999", name: "Other" }],
                siteid: "99999",
                needs_site: false,
                notes: ["Existing Cloud auth loaded."],
            }),
    });
    await request;
    assert.equal(elements['[data-field="email"]'].value, "owner@example.com");
    assert.equal(elements['[data-field="siteid"]'].value, "12345");
    assert.match(
        elements[".cloud-messages"].innerHTML,
        /Connection settings changed/
    );
    assert.equal(phase.textContent, "Action required");
    assert.equal(cloudStart.disabled, false);
});

test('generateKey discards results after context change or session reset', async () => {
    let resolver;
    const { api } = harness({
        fetchImpl: () =>
            new Promise((resolve) => {
                resolver = resolve;
            }),
    });
    const { card, elements } = pollingCard({ keyPath: "/keys/custom.pem" });
    card.dataset = {};
    api.state.token = "token";

    const first = api.generateKey(card);
    await new Promise((resolve) => setTimeout(resolve, 0));
    elements['[data-field="authpath"]'].value = "/other";
    resolver({
        ok: true,
        status: 200,
        text: async () =>
            JSON.stringify({
                created: true,
                private_key_path: "/keys/generated.pem",
                public_key_path: "/keys/tedapi_rsa_public.der",
                fingerprint: "abc",
            }),
    });
    await first;
    assert.equal(
        elements['[data-field="rsa_key_path"]'].value,
        "/keys/custom.pem"
    );
    assert.match(
        elements[".v1r-register-status"].textContent,
        /Connection settings changed/
    );
    assert.equal(elements["[data-v1r-phase]"].textContent, "Action required");

    elements['[data-field="authpath"]'].value = "/data/auth";
    elements[".v1r-register-status"].textContent = "";
    elements["[data-v1r-phase]"].textContent = "";
    const second = api.generateKey(card);
    await new Promise((resolve) => setTimeout(resolve, 0));
    api.resetSetupSession();
    resolver({
        ok: true,
        status: 200,
        text: async () =>
            JSON.stringify({
                created: true,
                private_key_path: "/keys/generated.pem",
                public_key_path: "/keys/tedapi_rsa_public.der",
                fingerprint: "abc",
            }),
    });
    await second;
    assert.equal(
        elements['[data-field="rsa_key_path"]'].value,
        "/keys/custom.pem"
    );
    assert.equal(
        elements[".v1r-register-status"].textContent,
        "Generating an RSA-4096 key…"
    );
    assert.equal(elements["[data-v1r-phase]"].textContent, "");
});

test('card busy covers auth and gateway buttons and stops active check polling', () => {
    const { api } = harness();
    const buttons = [
        ".test-gateway",
        ".generate-key",
        ".cloud-start",
        ".v1r-check",
    ].map((selector) => ({
        selector,
        disabled: false,
        dataset: {},
        textContent: "Action",
    }));
    const elements = {
        ".v1r-check": buttons[3],
        ".v1r-status": { className: "", textContent: "" },
    };
    const card = {
        querySelector(selector) {
            return elements[selector] || null;
        },
        querySelectorAll(selector) {
            return buttons.filter((button) => selector.includes(button.selector));
        },
        _v1rCheckActive: true,
    };

    api.setGatewayActionBusy(card, true);
    assert.equal(card._v1rCheckActive, false);
    assert.match(
        elements[".v1r-status"].textContent,
        /Verification check stopped/
    );
    assert.ok(buttons.every((button) => button.disabled));
    api.setGatewayActionBusy(card, false);
    assert.ok(buttons.every((button) => !button.disabled));
});

test('cloud token import is mutually busy and discards changed context', async () => {
    let resolveTokens;
    const { api } = harness({
        fetchImpl: () =>
            new Promise((resolve) => {
                resolveTokens = resolve;
            }),
    });
    const tokenButton = {
        disabled: false,
        dataset: {},
        textContent: "Save pasted tokens",
    };
    const startButton = {
        disabled: false,
        dataset: {},
        textContent: "Start Tesla login",
    };
    const refresh = { value: "rt-value" };
    const access = { value: "" };
    const elements = {
        '[data-field="email"]': { value: "owner@example.com" },
        '[data-field="authpath"]': { value: "/data" },
        '[data-field="siteid"]': { value: "12345" },
        ".cloud-refresh-token": refresh,
        ".cloud-access-token": access,
        ".cloud-token-status": { className: "", textContent: "" },
        "[data-cloud-phase]": { className: "", textContent: "" },
        ".cloud-token-import": tokenButton,
        ".cloud-start": startButton,
    };
    const card = {
        querySelector(selector) {
            return elements[selector] || null;
        },
        querySelectorAll(selector) {
            return [tokenButton, startButton].filter((button) =>
                selector.includes(
                    button === tokenButton
                        ? ".cloud-token-import"
                        : ".cloud-start"
                )
            );
        },
        dataset: {},
    };
    api.state.token = "token";

    const request = api.importCloudTokens(card);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(tokenButton.disabled, true);
    assert.equal(startButton.disabled, true);
    refresh.value = "rt-changed";
    resolveTokens({
        ok: true,
        status: 200,
        text: async () =>
            JSON.stringify({
                saved: true,
                email: "new@example.com",
                siteid: "99999",
                needs_site: false,
                message: "Saved tokens.",
            }),
    });
    await request;
    assert.equal(refresh.value, "rt-changed");
    assert.equal(elements['[data-field="email"]'].value, "owner@example.com");
    assert.equal(elements["[data-cloud-phase]"].textContent, "Action required");
    assert.match(elements[".cloud-token-status"].textContent, /changed/);
    assert.equal(tokenButton.disabled, false);
    assert.equal(startButton.disabled, false);
});

test('cloud auth file import discards changed context and keeps the file selection', async () => {
    let resolveImport;
    const { api } = harness({
        fetchImpl: () =>
            new Promise((resolve) => {
                resolveImport = resolve;
            }),
    });
    const fileInput = {
        value: "C:\\fakepath\\first.auth",
        files: [
            {
                name: "first.auth",
                size: 3,
                lastModified: 1,
                text: async () => "{}",
            },
        ],
    };
    const uploadButton = {
        disabled: false,
        dataset: {},
        textContent: "Import Cloud auth file",
    };
    const elements = {
        '[data-field="email"]': { value: "owner@example.com" },
        '[data-field="authpath"]': { value: "/data" },
        '[data-field="siteid"]': { value: "12345" },
        ".cloud-auth-file": fileInput,
        ".cloud-import-status": { className: "", textContent: "" },
        "[data-cloud-phase]": { className: "", textContent: "" },
        ".cloud-auth-upload": uploadButton,
        ".cloud-auth-file-button": { disabled: false, dataset: {} },
    };
    const card = {
        querySelector(selector) {
            return elements[selector] || null;
        },
        querySelectorAll(selector) {
            return selector.includes(".cloud-auth-upload") ||
                selector.includes(".cloud-auth-file-button")
                ? selector.includes(".cloud-auth-upload")
                    ? [uploadButton]
                    : [elements[".cloud-auth-file-button"]]
                : [];
        },
        dataset: {},
    };
    api.state.token = "token";

    const request = api.uploadAuthFile(card, "cloud");
    await new Promise((resolve) => setTimeout(resolve, 0));
    fileInput.value = "C:\\fakepath\\second.auth";
    fileInput.files = [
        {
            name: "second.auth",
            size: 3,
            lastModified: 2,
            text: async () => "{}",
        },
    ];
    resolveImport({
        ok: true,
        status: 200,
        text: async () =>
            JSON.stringify({
                saved: true,
                email: "new@example.com",
                siteid: "99999",
                needs_site: false,
                message: "Imported Cloud auth.",
            }),
    });
    await request;
    assert.equal(fileInput.value, "C:\\fakepath\\second.auth");
    assert.equal(elements['[data-field="email"]'].value, "owner@example.com");
    assert.equal(elements["[data-cloud-phase]"].textContent, "Action required");
    assert.match(elements[".cloud-import-status"].textContent, /changed/);
    assert.equal(uploadButton.disabled, false);
});

test('Check verification polling stops when its context changes', async () => {
    let resolveStatus;
    const { api } = harness({
        fetchImpl: () =>
            new Promise((resolve) => {
                resolveStatus = resolve;
            }),
    });
    const { card, elements } = pollingCard();

    const request = api.checkV1rKey(card);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(elements[".v1r-check"].disabled, true);
    elements['[data-field="siteid"]'].value = "99999";
    resolveStatus({
        ok: true,
        status: 200,
        text: async () =>
            JSON.stringify({
                state: 3,
                state_name: "VERIFIED",
                verified: true,
                pending: false,
                timed_out: false,
                removed: false,
                needs_site: false,
                sites: [],
                siteid: "12345",
                fingerprint: "abc",
                private_key_path: "/data/tedapi_rsa_private.pem",
                message: "Key is VERIFIED and ready for use.",
            }),
    });
    await request;
    assert.match(
        elements[".v1r-status"].textContent,
        /Connection settings changed/
    );
    assert.equal(elements["[data-v1r-phase]"].textContent, "Action required");
    assert.equal(elements[".v1r-check"].disabled, false);
});

test('automatic v1r polling stops when its context changes', async () => {
    let resolveStatus;
    const { api, timers } = harness({
        fetchImpl: () =>
            new Promise((resolve) => {
                resolveStatus = resolve;
            }),
    });
    const { card, elements } = pollingCard();

    api.startV1rPolling(card);
    await new Promise((resolve) => setTimeout(resolve, 0));
    elements['[data-field="authpath"]'].value = "/other";
    resolveStatus({
        ok: true,
        status: 200,
        text: async () =>
            JSON.stringify({
                state: 1,
                state_name: "PENDING",
                verified: false,
                pending: true,
                timed_out: false,
                removed: false,
                needs_site: false,
                sites: [],
                siteid: "12345",
                fingerprint: "abc",
                private_key_path: "/data/tedapi_rsa_private.pem",
                message: "Key registered.",
            }),
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.match(
        elements[".v1r-register-status"].textContent,
        /Automatic status check stopped/
    );
    assert.equal(
        timers.filter((timer) => timer.delay === 5000).length,
        0
    );
});

test('authorized-client refresh discards results when gateway settings change', async () => {
    let resolveRequest;
    const { api } = harness({
        fetchImpl: () =>
            new Promise((resolve) => {
                resolveRequest = resolve;
            }),
        querySelectorAll: () => [],
    });
    const refreshButton = {
        disabled: false,
        dataset: {},
        textContent: "Refresh keys",
    };
    const detailsToggle = { disabled: false, checked: false };
    const elements = {
        '.authorized-clients-refresh': refreshButton,
        '.authorized-clients-details': detailsToggle,
        '.authorized-clients-status': { className: '', textContent: '' },
        '[data-authorized-clients-phase]': { className: '', textContent: '' },
        '.authorized-clients-list': { innerHTML: '' },
        '[data-field="mode"]': { value: "tedapi_v1r" },
        '[data-field="host"]': { value: "192.168.1.10" },
    };
    const card = {
        querySelector(selector) {
            return elements[selector] || null;
        },
        querySelectorAll() {
            return [];
        },
        dataset: {},
    };

    const request = api.refreshAuthorizedClients(card, false);
    assert.equal(refreshButton.disabled, true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    elements['[data-field="host"]'].value = "192.168.1.20";
    resolveRequest({
        ok: true,
        status: 200,
        text: async () =>
            JSON.stringify({
                clients: [{ fingerprint: "a".repeat(64), current_key: false }],
                details: false,
            }),
    });
    await request;
    assert.equal(elements['.authorized-clients-list'].innerHTML, "");
    assert.match(
        elements['.authorized-clients-status'].textContent,
        /Gateway settings changed/
    );
    assert.equal(elements['[data-authorized-clients-phase]'].textContent, "Action required");
    assert.equal(refreshButton.disabled, false);
});

test('scan results are ignored after a session reset', async () => {
    let resolveScan;
    const scanButton = {
        disabled: false,
        dataset: {},
        textContent: "Scan network",
    };
    const scanStatus = { className: "hint", textContent: "" };
    const scanResults = { innerHTML: "" };
    const elements = {
        "scan-gateways": scanButton,
        "scan-status": scanStatus,
        "scan-results": scanResults,
        "scan-cidr": { value: "" },
    };
    const { api } = harness({
        elements,
        fetchImpl: () =>
            new Promise((resolve) => {
                resolveScan = resolve;
            }),
    });
    api.state.token = "token";

    const request = api.scanNetwork();
    assert.equal(scanButton.disabled, true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    api.resetSetupSession();
    resolveScan({
        ok: true,
        status: 200,
        text: async () =>
            JSON.stringify({
                message: "Found 1 gateway",
                gateways: [{ ip: "192.168.1.50" }],
            }),
    });
    await request;
    assert.equal(scanResults.innerHTML, "");
    assert.doesNotMatch(scanStatus.textContent, /Found 1 gateway/);
    assert.equal(scanButton.disabled, false);
    assert.equal(scanButton.textContent, "Scan network");
});

test('resetSetupSession clears migration and scan view state', () => {
    const scanButton = {
        disabled: true,
        textContent: "Scanning…",
        dataset: {},
    };
    const elements = {
        "env-preview": { hidden: false, textContent: "old yaml" },
        "activate-env": { hidden: false },
        "env-import-help": { hidden: false, textContent: "old help" },
        "env-import-status": { textContent: "old status", className: "old" },
        "scan-results": { innerHTML: "<button>old</button>" },
        "scan-status": { textContent: "Found 1", className: "hint error" },
        "scan-cidr": { value: "192.168.1.0/24" },
        "scan-output": {
            classList: {
                added: false,
                add() {
                    this.added = true;
                },
            },
        },
        "scan-output-toggle": {
            attrs: {},
            setAttribute(key, value) {
                this.attrs[key] = value;
            },
        },
        "scan-gateways": scanButton,
        "save-config": { disabled: false, textContent: "Saving…" },
    };
    const { api } = harness({ elements });
    api.state.envRevision = "rev";
    api.state.envTarget = "/data/gateways.yaml";
    api.state.scanSeq = 3;

    api.resetSetupSession();

    assert.equal(api.state.envRevision, null);
    assert.equal(api.state.envTarget, null);
    assert.ok(api.state.scanSeq > 3);
    assert.equal(elements["env-preview"].hidden, true);
    assert.equal(elements["env-preview"].textContent, "");
    assert.equal(elements["activate-env"].hidden, true);
    assert.equal(elements["env-import-help"].hidden, true);
    assert.equal(elements["env-import-help"].textContent, "");
    assert.equal(elements["env-import-status"].textContent, "");
    assert.equal(elements["scan-results"].innerHTML, "");
    assert.equal(elements["scan-status"].textContent, "");
    assert.equal(elements["scan-cidr"].value, "");
    assert.equal(elements["scan-output"].classList.added, true);
    assert.equal(elements["scan-output-toggle"].attrs["aria-expanded"], "false");
    assert.equal(scanButton.disabled, false);
    assert.equal(scanButton.textContent, "Scan network");
    assert.equal(elements["save-config"].disabled, true);
    assert.equal(elements["save-config"].textContent, "Save configuration");
});

test('writeYamlConfig warns when the form changes during the write', async () => {
    let resolveWrite;
    const hostInput = { value: "192.168.1.10" };
    const fakeCard = {
        dataset: {},
        querySelector(selector) {
            const match = selector.match(/^\[data-field="([^"]+)"\]$/);
            if (!match) return null;
            if (match[1] === "host") return hostInput;
            if (match[1] === "id") return { value: "home" };
            return null;
        },
        querySelectorAll(selector) {
            if (selector !== "[data-field]") return [];
            return [
                {
                    dataset: { field: "host" },
                    type: "text",
                    value: hostInput.value,
                },
            ];
        },
    };
    const elements = {
        "write-yaml-config": { disabled: false, textContent: "Write to YAML" },
        "global-message": { hidden: true, textContent: "", className: "" },
        "env-preview": { hidden: false, textContent: "old yaml" },
        "activate-env": { hidden: false },
        "env-import-help": { hidden: false, textContent: "old help" },
        "env-import-status": { textContent: "old status", className: "" },
    };
    const { api } = harness({
        elements,
        fetchImpl: () =>
            new Promise((resolve) => {
                resolveWrite = resolve;
            }),
        querySelectorAll: (selector) =>
            selector === ".gateway-card" ? [fakeCard] : [],
    });
    api.state.status = { can_write_yaml: true };
    api.state.sessionSeq = 1;
    api.state.configActionBusy = false;
    api.state.configActionSeq = 0;
    api.state.envRevision = "rev-1";
    api.state.envTarget = "/data/gateways.yaml";

    const request = api.writeYamlConfig(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(elements["write-yaml-config"].disabled, true);
    hostInput.value = "192.168.1.20";
    resolveWrite({
        ok: true,
        status: 200,
        text: async () =>
            JSON.stringify({
                config_path: "/data/gateways.yaml",
                revision: "rev-1",
                backup_path: null,
            }),
    });
    await request;
    assert.match(
        elements["global-message"].textContent,
        /form changed during the write/
    );
    assert.equal(elements["global-message"].className, "setup-alert warning");
    assert.equal(api.state.status.config_file_revision, "rev-1");
    assert.equal(elements["write-yaml-config"].disabled, false);
    assert.equal(api.state.envRevision, null);
    assert.equal(api.state.envTarget, null);
    assert.equal(elements["env-preview"].hidden, true);
    assert.equal(elements["env-preview"].textContent, "");
    assert.equal(elements["activate-env"].hidden, true);
    assert.equal(elements["env-import-help"].hidden, true);
    assert.equal(elements["env-import-help"].textContent, "");
    assert.equal(elements["env-import-status"].textContent, "");
});

test('dependency validation responses are ignored after a session change', async () => {
    let resolveValidate;
    const fakeCard = {
        dataset: {},
        querySelector(selector) {
            if (selector === '[data-field="id"]') return { value: "home" };
            return null;
        },
    };
    const { api, fetchCalls } = harness({
        fetchImpl: () =>
            new Promise((resolve) => {
                resolveValidate = resolve;
            }),
        querySelectorAll: (selector) =>
            selector === ".gateway-card" ? [fakeCard] : [],
    });
    api.state.status = {};
    api.state.step = 2;
    api.state.sessionSeq = 1;
    api.state.dependencies = [];
    api.state.dependencySeq = 0;

    const request = api.refreshDependencies();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(fetchCalls.length, 1);
    api.state.sessionSeq += 1;
    resolveValidate({
        ok: true,
        status: 200,
        text: async () =>
            JSON.stringify({
                dependencies: [
                    {
                        setting: "battery_dispatch",
                        level: "warning",
                        message: "Requires:",
                        requirements: [],
                    },
                ],
            }),
    });
    await request;
    assert.deepEqual(api.state.dependencies, []);
});

test('copyFleetKey warns when context changes while copying', async () => {
    let resolveClipboard;
    const { api } = harness({
        writeClipboard: () =>
            new Promise((resolve) => {
                resolveClipboard = resolve;
            }),
    });
    const authpath = { value: "/data" };
    const status = { className: "", textContent: "" };
    const elements = {
        "[data-fleet-public-key]": { textContent: "PUBLIC KEY" },
        '[data-field="authpath"]': authpath,
        ".fleet-auth-status": status,
    };
    const card = {
        querySelector(selector) {
            return elements[selector] || null;
        },
    };
    api.state.sessionSeq = 2;

    const request = api.copyFleetKey(card);
    await new Promise((resolve) => setTimeout(resolve, 0));
    authpath.value = "/other";
    resolveClipboard();
    await request;
    assert.match(status.textContent, /settings changed while copying/);
    assert.equal(
        status.className,
        "v1r-auth-status fleet-auth-status warning"
    );
});

test('validation is serialized and ignores stale results after edits', async () => {
    let resolveValidate;
    const elements = {
        "validation-summary": {
            className: "",
            textContent: "",
            replaceChildren() {},
            appendChild() {},
            scrollIntoView() {},
        },
        "validate-config": { disabled: false },
        "save-config": { disabled: true },
    };
    const { api, fetchCalls } = harness({
        elements,
        fetchImpl: () =>
            new Promise((resolve) => {
                resolveValidate = resolve;
            }),
    });
    api.state.status = { can_write: true };
    api.state.sessionSeq = 4;

    const first = api.validateConfig();
    assert.equal(elements["validate-config"].disabled, true);
    const second = api.validateConfig();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(fetchCalls.length, 1);

    api.state.validated = true;
    await api.saveConfig();
    assert.equal(fetchCalls.length, 1);

    api.markDirty();
    assert.equal(api.state.validated, false);
    resolveValidate({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ valid: true, warnings: [] }),
    });
    await Promise.all([first, second]);
    assert.equal(api.state.validated, false);
    assert.equal(elements["save-config"].disabled, true);
    assert.equal(elements["validate-config"].disabled, false);
    assert.equal(
        elements["validation-summary"].className,
        "notice warning"
    );
    assert.match(
        elements["validation-summary"].textContent,
        /changed during validation/
    );
});

test('background form changes refresh step 4 and move out of step 5', () => {
    const elements = {
        "setup-intro": { hidden: false },
        "global-message": {
            hidden: true,
            textContent: "",
            className: "",
            classList: { contains: () => false },
        },
        "review-json": { textContent: "" },
        "validation-summary": {
            className: "",
            textContent: "",
            replaceChildren() {},
            appendChild() {},
            scrollIntoView() {},
        },
        "save-config": { disabled: false, textContent: "Save configuration" },
        "save-status": { textContent: "Saved", className: "status-pill ok" },
        "save-result": { className: "notice success", textContent: "saved" },
    };
    const { api } = harness({ elements });
    api.state.step = 4;
    api.state.saved = false;
    api.state.validated = true;

    api.markDirty();
    assert.equal(api.state.step, 4);
    assert.equal(api.state.validated, false);
    assert.equal(elements["save-config"].disabled, true);
    assert.equal(
        elements["validation-summary"].className,
        "notice warning"
    );
    assert.match(
        elements["validation-summary"].textContent,
        /configuration changed\. Validate again/i
    );
    assert.deepEqual(JSON.parse(elements["review-json"].textContent), {
        gateways: [],
    });

    api.state.step = 5;
    api.state.saved = true;
    api.state.savedSnapshot = "{}";
    api.state.validated = true;
    api.markDirty();
    assert.equal(api.state.step, 4);
    assert.equal(api.state.saved, false);
    assert.equal(api.state.validated, false);
    assert.equal(elements["save-status"].textContent, "Not saved");
    assert.equal(elements["save-config"].disabled, true);
    assert.match(
        elements["validation-summary"].textContent,
        /changed since it was saved/
    );
    assert.match(
        elements["global-message"].textContent,
        /changed since it was saved/
    );
});

test('programmatic field sync refreshes dependencies and foreign login UI', async () => {
    const siteInput = { value: "12345" };
    const { api, timers } = harness({
        fetchImpl: async () => ({
            ok: true,
            status: 200,
            text: async () =>
                JSON.stringify({
                    saved: true,
                    email: "background@example.com",
                    authpath: "/data",
                    sites: [{ siteid: "99999", name: "Other" }],
                    siteid: "99999",
                    needs_site: false,
                    notes: ["Existing Cloud auth loaded."],
                }),
        }),
        querySelectorAll: (selector) =>
            selector.includes('[data-field="siteid"]') ? [siteInput] : [],
    });
    const useButton = {
        disabled: false,
        dataset: {},
        textContent: "Use existing Cloud auth",
    };
    const elements = {
        '[data-field="email"]': { value: "owner@example.com" },
        '[data-field="authpath"]': { value: "/data" },
        '[data-field="siteid"]': siteInput,
        ".cloud-region": { value: "us" },
        "[data-cloud-phase]": { className: "", textContent: "" },
        ".cloud-messages": {
            innerHTML: "",
            querySelectorAll() {
                return [];
            },
        },
        ".cloud-link": { innerHTML: "" },
        ".cloud-login-result": { hidden: true },
        ".cloud-use-existing": useButton,
        ".v1r-email": { value: "" },
        ".v1r-login-link": { href: "#", hidden: false },
        ".v1r-login-result": { hidden: false },
        ".v1r-auth-status": { className: "", textContent: "" },
        "[data-v1r-phase]": { className: "", textContent: "" },
    };
    const card = {
        querySelector(selector) {
            return elements[selector] || null;
        },
        querySelectorAll(selector) {
            return selector.includes(".cloud-use-existing") ? [useButton] : [];
        },
        dataset: {},
        _v1rLoginContext: {
            email: "owner@example.com",
            authpath: "/data",
            region: "us",
        },
    };
    api.state.token = "token";
    api.state.step = 2;

    await api.useCloudAuth(card);
    assert.equal(elements['[data-field="email"]'].value, "background@example.com");
    assert.equal(siteInput.value, "99999");
    assert.equal(timers.filter((timer) => timer.delay === 700).length, 1);
    assert.equal(card._v1rLoginContext, undefined);
    assert.equal(elements[".v1r-login-result"].hidden, true);
    assert.equal(elements[".v1r-login-link"].hidden, true);
    assert.match(elements[".v1r-auth-status"].textContent, /since starting/);
    assert.equal(elements["[data-v1r-phase]"].textContent, "Action required");
    assert.equal(elements["[data-cloud-phase]"].textContent, "Auth loaded");
});

test('useCloudAuth discards results when the site changes during the request', async () => {
    let resolveUse;
    const { api } = harness({
        fetchImpl: () =>
            new Promise((resolve) => {
                resolveUse = resolve;
            }),
    });
    const useButton = {
        disabled: false,
        dataset: {},
        textContent: "Use existing Cloud auth",
    };
    const phase = { className: "", textContent: "" };
    const elements = {
        '[data-field="email"]': { value: "owner@example.com" },
        '[data-field="authpath"]': { value: "/data" },
        '[data-field="siteid"]': { value: "12345" },
        "[data-cloud-phase]": phase,
        ".cloud-messages": {
            innerHTML: "",
            querySelectorAll() {
                return [];
            },
        },
        ".cloud-use-existing": useButton,
    };
    const card = {
        querySelector(selector) {
            return elements[selector] || null;
        },
        querySelectorAll(selector) {
            return selector.includes(".cloud-use-existing") ? [useButton] : [];
        },
        dataset: {},
    };
    api.state.token = "token";

    const request = api.useCloudAuth(card);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(useButton.disabled, true);
    elements['[data-field="siteid"]'].value = "77777";
    resolveUse({
        ok: true,
        status: 200,
        text: async () =>
            JSON.stringify({
                saved: true,
                email: "new@example.com",
                authpath: "/data",
                sites: [{ siteid: "99999", name: "Other" }],
                siteid: "99999",
                needs_site: false,
                notes: ["Existing Cloud auth loaded."],
            }),
    });
    await request;
    assert.equal(elements['[data-field="siteid"]'].value, "77777");
    assert.equal(elements['[data-field="email"]'].value, "owner@example.com");
    assert.match(
        elements[".cloud-messages"].innerHTML,
        /Connection settings changed/
    );
    assert.equal(phase.textContent, "Action required");
    assert.equal(useButton.disabled, false);
});

test('completeFleetSetup discards results when the site changes during the request', async () => {
    let resolveComplete;
    const { api } = harness({
        fetchImpl: () =>
            new Promise((resolve) => {
                resolveComplete = resolve;
            }),
    });
    const completeButton = {
        disabled: false,
        dataset: {},
        textContent: "Complete Tesla login",
    };
    const elements = {
        ".fleet-callback": {
            value: "https://example.com/callback?code=a&state=b",
        },
        '[data-field="authpath"]': { value: "/data" },
        '[data-field="siteid"]': { value: "12345" },
        ".fleet-complete-status": { className: "", textContent: "" },
        ".fleet-status": { className: "", textContent: "" },
        "[data-fleet-phase]": { className: "", textContent: "" },
        ".fleet-complete": completeButton,
    };
    const card = {
        querySelector(selector) {
            return elements[selector] || null;
        },
        querySelectorAll(selector) {
            return selector.includes(".fleet-complete")
                ? [completeButton]
                : [];
        },
        dataset: {},
    };
    api.state.token = "token";

    const request = api.completeFleetSetup(card);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(completeButton.disabled, true);
    elements['[data-field="siteid"]'].value = "77777";
    resolveComplete({
        ok: true,
        status: 200,
        text: async () =>
            JSON.stringify({
                saved: true,
                authpath: "/data",
                config_file: "/data/.pypowerwall.fleetapi",
                sites: [{ siteid: "99999", name: "Other" }],
                siteid: "99999",
                needs_site: false,
                message: "FleetAPI login saved.",
            }),
    });
    await request;
    assert.equal(elements['[data-field="siteid"]'].value, "77777");
    assert.match(elements[".fleet-complete-status"].textContent, /changed/);
    assert.equal(
        elements["[data-fleet-phase]"].textContent,
        "Action required"
    );
    assert.equal(completeButton.disabled, false);
});

test('startV1rLogin detects gateway email changes used as fallback', async () => {
    let resolveStart;
    const { api, fetchCalls } = harness({
        fetchImpl: () =>
            new Promise((resolve) => {
                resolveStart = resolve;
            }),
    });
    const loginButton = {
        disabled: false,
        dataset: {},
        textContent: "Start Tesla login",
    };
    const elements = {
        '[data-field="email"]': { value: "owner@example.com" },
        '[data-field="authpath"]': { value: "/data" },
        ".v1r-email": { value: "" },
        ".v1r-region": { value: "us" },
        ".v1r-login": loginButton,
        ".v1r-login-link": { href: "", hidden: true },
        ".v1r-login-result": { hidden: true },
        ".v1r-auth-status": { className: "", textContent: "" },
        "[data-v1r-phase]": { className: "", textContent: "" },
    };
    const card = {
        querySelector(selector) {
            return elements[selector] || null;
        },
        querySelectorAll(selector) {
            return selector.includes(".v1r-login") ? [loginButton] : [];
        },
        dataset: {},
    };
    api.state.token = "token";

    const request = api.startV1rLogin(card);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(loginButton.disabled, true);
    assert.equal(fetchCalls.length, 1);
    assert.equal(JSON.parse(fetchCalls[0].opts.body).email, "owner@example.com");
    elements['[data-field="email"]'].value = "other@example.com";
    resolveStart({
        ok: true,
        status: 200,
        text: async () =>
            JSON.stringify({
                auth_url: "https://tesla.example/login",
                expires_in: 600,
            }),
    });
    await request;
    assert.equal(elements[".v1r-login-link"].hidden, true);
    assert.equal(elements[".v1r-login-link"].href, "");
    assert.match(elements[".v1r-auth-status"].textContent, /Connection settings changed/);
    assert.equal(elements["[data-v1r-phase]"].textContent, "Action required");
    assert.equal(loginButton.disabled, false);
});

test('completeV1rLogin discards results when the gateway email changes', async () => {
    let resolveComplete;
    const { api } = harness({
        fetchImpl: () =>
            new Promise((resolve) => {
                resolveComplete = resolve;
            }),
    });
    const completeButton = {
        disabled: false,
        dataset: {},
        textContent: "Complete Tesla login",
    };
    const elements = {
        '[data-field="authpath"]': { value: "/data" },
        '[data-field="siteid"]': { value: "12345" },
        '[data-field="email"]': { value: "owner@example.com" },
        ".v1r-email": { value: "" },
        ".v1r-callback": {
            value: "https://tesla.example/callback?code=a&state=b",
        },
        ".v1r-sites": { innerHTML: "" },
        ".v1r-login-result": { hidden: true },
        ".v1r-login-link": { href: "#", hidden: true },
        ".v1r-auth-status": { className: "", textContent: "" },
        ".v1r-register-status": { className: "", textContent: "" },
        "[data-v1r-phase]": { className: "", textContent: "" },
        ".v1r-complete": completeButton,
    };
    const card = {
        querySelector(selector) {
            return elements[selector] || null;
        },
        querySelectorAll(selector) {
            return selector.includes(".v1r-complete")
                ? [completeButton]
                : [];
        },
        dataset: {},
    };
    api.state.token = "token";

    const request = api.completeV1rLogin(card);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(completeButton.disabled, true);
    elements['[data-field="email"]'].value = "other@example.com";
    resolveComplete({
        ok: true,
        status: 200,
        text: async () =>
            JSON.stringify({
                saved: true,
                email: "auth@example.com",
                authpath: "/data",
                sites: [{ siteid: "99999", name: "Other" }],
                siteid: "99999",
                needs_site: false,
                notes: ["Tesla authentication saved."],
            }),
    });
    await request;
    assert.equal(elements['[data-field="siteid"]'].value, "12345");
    assert.equal(elements[".v1r-email"].value, "");
    assert.equal(
        elements[".v1r-callback"].value,
        "https://tesla.example/callback?code=a&state=b"
    );
    assert.match(
        elements[".v1r-auth-status"].textContent,
        /Connection settings changed while completing the v1r Tesla login/
    );
    assert.equal(elements["[data-v1r-phase]"].textContent, "Action required");
    assert.equal(completeButton.disabled, false);
});

test('uploadV1rAuthFile discards results when the v1r email changes', async () => {
    let resolveUpload;
    const { api } = harness({
        fetchImpl: () =>
            new Promise((resolve) => {
                resolveUpload = resolve;
            }),
    });
    const fileInput = {
        value: "C:\\fakepath\\auth.auth",
        files: [
            {
                name: "auth.auth",
                size: 3,
                lastModified: 1,
                text: async () => "{}",
            },
        ],
    };
    const uploadButton = {
        disabled: false,
        dataset: {},
        textContent: "Import auth file",
    };
    const fileButton = { disabled: false, dataset: {} };
    const elements = {
        '[data-field="authpath"]': { value: "/data" },
        '[data-field="email"]': { value: "owner@example.com" },
        ".v1r-email": { value: "" },
        ".v1r-auth-file": fileInput,
        "[data-v1r-file-name]": { textContent: "auth.auth" },
        ".v1r-auth-upload": uploadButton,
        ".v1r-auth-file-button": fileButton,
        ".v1r-auth-status": { className: "", textContent: "" },
        ".v1r-register-status": { className: "", textContent: "" },
        "[data-v1r-phase]": { className: "", textContent: "" },
    };
    const buttons = [uploadButton, fileButton];
    const card = {
        querySelector(selector) {
            return elements[selector] || null;
        },
        querySelectorAll(selector) {
            return buttons.filter((button) =>
                selector.includes(
                    button === uploadButton
                        ? ".v1r-auth-upload"
                        : ".v1r-auth-file-button"
                )
            );
        },
        dataset: {},
    };
    api.state.token = "token";

    const request = api.uploadV1rAuthFile(card);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(uploadButton.disabled, true);
    assert.equal(fileButton.disabled, true);
    elements[".v1r-email"].value = "typed@example.com";
    resolveUpload({
        ok: true,
        status: 200,
        text: async () =>
            JSON.stringify({
                saved: true,
                email: "auth@example.com",
                message: "Imported v1r auth.",
            }),
    });
    await request;
    assert.equal(elements[".v1r-email"].value, "typed@example.com");
    assert.equal(elements['[data-field="email"]'].value, "owner@example.com");
    assert.match(
        elements[".v1r-auth-status"].textContent,
        /Connection settings or the selected file changed/
    );
    assert.equal(elements["[data-v1r-phase]"].textContent, "Action required");
    assert.equal(uploadButton.disabled, false);
});

test('file changes during an upload keep the upload button disabled', async () => {
    let resolveUpload;
    const { api } = harness({
        fetchImpl: () =>
            new Promise((resolve) => {
                resolveUpload = resolve;
            }),
    });
    const fileInput = {
        value: "C:\\fakepath\\first.auth",
        files: [
            {
                name: "first.auth",
                size: 3,
                lastModified: 1,
                text: async () => "{}",
            },
        ],
    };
    const uploadButton = {
        disabled: false,
        dataset: {},
        textContent: "Import auth file",
    };
    const fileButton = { disabled: false, dataset: {} };
    const elements = {
        '[data-field="authpath"]': { value: "/data" },
        '[data-field="email"]': { value: "owner@example.com" },
        ".v1r-email": { value: "" },
        ".v1r-auth-file": fileInput,
        "[data-v1r-file-name]": { textContent: "first.auth" },
        ".v1r-auth-upload": uploadButton,
        ".v1r-auth-file-button": fileButton,
        ".v1r-auth-status": { className: "", textContent: "" },
        ".v1r-register-status": { className: "", textContent: "" },
        "[data-v1r-phase]": { className: "", textContent: "" },
    };
    const buttons = [uploadButton, fileButton];
    const card = {
        querySelector(selector) {
            return elements[selector] || null;
        },
        querySelectorAll(selector) {
            return buttons.filter((button) =>
                selector.includes(
                    button === uploadButton
                        ? ".v1r-auth-upload"
                        : ".v1r-auth-file-button"
                )
            );
        },
        dataset: {},
    };
    api.state.token = "token";

    const request = api.uploadV1rAuthFile(card);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(uploadButton.disabled, true);
    assert.equal(fileButton.disabled, true);
    fileInput.value = "C:\\fakepath\\second.auth";
    fileInput.files = [
        {
            name: "second.auth",
            size: 3,
            lastModified: 2,
            text: async () => "{}",
        },
    ];
    api.updateV1rFileSelection(card);
    assert.equal(elements["[data-v1r-file-name]"].textContent, "second.auth");
    assert.equal(uploadButton.disabled, true);
    resolveUpload({
        ok: true,
        status: 200,
        text: async () =>
            JSON.stringify({
                saved: true,
                email: "",
                message: "Imported.",
            }),
    });
    await request;
    assert.equal(uploadButton.disabled, false);
    assert.equal(fileButton.disabled, false);
});

test('successful cloud auth file import clears the selection and disables upload', async () => {
    const { api } = harness({
        fetchImpl: async () => ({
            ok: true,
            status: 200,
            text: async () =>
                JSON.stringify({
                    saved: true,
                    email: "new@example.com",
                    siteid: "99999",
                    needs_site: false,
                    message: "Imported Cloud auth.",
                }),
        }),
    });
    let selectedFileValue = "C:\\fakepath\\auth.auth";
    let selectedFiles = [
        {
            name: "auth.auth",
            size: 3,
            lastModified: 1,
            text: async () => "{}",
        },
    ];
    const fileInput = {
        get value() {
            return selectedFileValue;
        },
        set value(next) {
            selectedFileValue = next;
            if (!next) selectedFiles = [];
        },
        get files() {
            return selectedFiles;
        },
        set files(next) {
            selectedFiles = next;
        },
    };
    const uploadButton = {
        disabled: false,
        dataset: {},
        textContent: "Import Cloud auth file",
    };
    const fileButton = { disabled: false, dataset: {} };
    const elements = {
        '[data-field="email"]': { value: "owner@example.com" },
        '[data-field="authpath"]': { value: "/data" },
        '[data-field="siteid"]': { value: "12345" },
        ".cloud-auth-file": fileInput,
        "[data-cloud-file-name]": { textContent: "auth.auth" },
        ".cloud-import-status": { className: "", textContent: "" },
        "[data-cloud-phase]": { className: "", textContent: "" },
        ".cloud-auth-upload": uploadButton,
        ".cloud-auth-file-button": fileButton,
    };
    const buttons = [uploadButton, fileButton];
    const card = {
        querySelector(selector) {
            return elements[selector] || null;
        },
        querySelectorAll(selector) {
            return buttons.filter((button) =>
                selector.includes(
                    button === uploadButton
                        ? ".cloud-auth-upload"
                        : ".cloud-auth-file-button"
                )
            );
        },
        dataset: {},
    };
    api.state.token = "token";

    await api.uploadAuthFile(card, "cloud");
    assert.equal(fileInput.value, "");
    assert.equal(elements["[data-cloud-file-name]"].textContent, "No file selected");
    assert.equal(uploadButton.disabled, true);
    assert.equal(fileButton.disabled, false);
});

test('config action navigation guard covers dependency jumps and migration', () => {
    const elements = {
        "global-message": { hidden: true, textContent: "", className: "" },
    };
    const { api } = harness({ elements });
    api.state.configActionBusy = true;
    api.state.step = 2;
    api.state.status = { can_write_yaml: true };
    api.state.schema = { settings: [] };

    api.focusSetting("siteid");
    assert.equal(api.state.step, 2);
    assert.match(
        elements["global-message"].textContent,
        /configuration action is still running/
    );
    assert.equal(elements["global-message"].className, "setup-alert warning");

    elements["global-message"].textContent = "";
    api.focusGateway("host", "home");
    assert.equal(api.state.step, 2);
    assert.match(
        elements["global-message"].textContent,
        /configuration action is still running/
    );

    elements["global-message"].textContent = "";
    api.openMigration();
    assert.equal(api.state.step, 2);
    assert.match(
        elements["global-message"].textContent,
        /configuration action is still running/
    );
});

test('startCloudAuth stores login context and clears it when settings change', async () => {
    const { api, fetchCalls } = harness({
        fetchImpl: async (url) => {
            if (url.endsWith("/auth/status")) {
                return {
                    ok: true,
                    status: 200,
                    text: async () =>
                        JSON.stringify({
                            mode: "cloud",
                            authpath: "/data",
                            files: { auth: false, site: false, fleetapi: false },
                            ready: false,
                            command: "",
                            notes: [],
                        }),
                };
            }
            if (url.endsWith("/auth/cloud/start")) {
                return {
                    ok: true,
                    status: 200,
                    text: async () =>
                        JSON.stringify({
                            auth_url: "https://tesla.example/login",
                            expires_in: 600,
                        }),
                };
            }
            return { ok: true, status: 200, text: async () => "{}" };
        },
    });
    const startButton = {
        disabled: false,
        dataset: {},
        textContent: "Start Tesla login",
    };
    const elements = {
        '[data-field="email"]': { value: "owner@example.com" },
        '[data-field="authpath"]': { value: "/data" },
        '[data-field="siteid"]': { value: "12345" },
        ".cloud-region": { value: "us" },
        "[data-cloud-phase]": { className: "", textContent: "" },
        ".cloud-messages": {
            innerHTML: "",
            querySelectorAll() {
                return [];
            },
        },
        ".cloud-link": { innerHTML: "" },
        ".cloud-login-result": { hidden: true },
        ".cloud-start": startButton,
    };
    const card = {
        querySelector(selector) {
            return elements[selector] || null;
        },
        querySelectorAll(selector) {
            return selector.includes(".cloud-start") ? [startButton] : [];
        },
        dataset: {},
    };
    api.state.token = "token";

    await api.startCloudAuth(card);
    assert.equal(fetchCalls.length, 2);
    assert.equal(card._cloudLoginContext.email, "owner@example.com");
    assert.equal(card._cloudLoginContext.authpath, "/data");
    assert.equal(card._cloudLoginContext.region, "us");
    assert.match(elements[".cloud-link"].innerHTML, /Tesla login/);
    assert.equal(elements[".cloud-login-result"].hidden, false);
    assert.equal(elements["[data-cloud-phase]"].textContent, "Login ready");

    elements['[data-field="authpath"]'].value = "/other";
    api.updateV1rFormChange(card);
    assert.equal(card._cloudLoginContext, undefined);
    assert.equal(elements[".cloud-link"].innerHTML, "");
    assert.equal(elements[".cloud-login-result"].hidden, true);
    assert.match(
        elements[".cloud-messages"].innerHTML,
        /Connection settings changed since starting/
    );
    assert.equal(elements["[data-cloud-phase]"].textContent, "Action required");
});

test('completeCloudAuth rejects a login context changed since login start', async () => {
    const { api, fetchCalls } = harness();
    const elements = {
        '[data-field="email"]': { value: "new@example.com" },
        '[data-field="authpath"]': { value: "/other" },
        '[data-field="siteid"]': { value: "12345" },
        ".cloud-region": { value: "us" },
        ".cloud-link": { innerHTML: "old link" },
        ".cloud-login-result": { hidden: false },
        ".cloud-callback": { value: "https://x/cb?code=a&state=b" },
        ".cloud-messages": { innerHTML: "" },
        "[data-cloud-phase]": { className: "", textContent: "" },
    };
    const card = {
        querySelector(selector) {
            return elements[selector] || null;
        },
        dataset: {},
        _cloudLoginContext: {
            email: "owner@example.com",
            authpath: "/data",
            region: "us",
        },
    };
    api.state.token = "token";

    await api.completeCloudAuth(card);
    assert.equal(fetchCalls.length, 0);
    assert.equal(card._cloudLoginContext, undefined);
    assert.equal(elements[".cloud-link"].innerHTML, "");
    assert.equal(elements[".cloud-login-result"].hidden, true);
    assert.match(
        elements[".cloud-messages"].innerHTML,
        /Connection settings changed since starting/
    );
    assert.equal(elements["[data-cloud-phase]"].textContent, "Action required");
});

test('completeCloudAuth sends the login context and clears it after success', async () => {
    const { api, fetchCalls } = harness({
        fetchImpl: async () => ({
            ok: true,
            status: 200,
            text: async () =>
                JSON.stringify({
                    saved: true,
                    email: "owner@example.com",
                    authpath: "/data",
                    sites: [{ siteid: "12345", name: "Home" }],
                    siteid: "12345",
                    needs_site: false,
                    notes: [],
                }),
        }),
    });
    const completeButton = {
        disabled: false,
        dataset: {},
        textContent: "Complete Tesla login",
    };
    const elements = {
        '[data-field="email"]': { value: "owner@example.com" },
        '[data-field="authpath"]': { value: "/data" },
        '[data-field="siteid"]': { value: "12345" },
        ".cloud-region": { value: "us" },
        ".cloud-link": { innerHTML: "old link" },
        ".cloud-login-result": { hidden: false },
        ".cloud-callback": { value: "https://x/cb?code=a&state=b" },
        ".cloud-messages": { innerHTML: "" },
        "[data-cloud-phase]": { className: "", textContent: "" },
        ".cloud-complete": completeButton,
    };
    const card = {
        querySelector(selector) {
            return elements[selector] || null;
        },
        querySelectorAll(selector) {
            return selector.includes(".cloud-complete") ? [completeButton] : [];
        },
        dataset: {},
        _cloudLoginContext: {
            email: "owner@example.com",
            authpath: "/data",
            region: "us",
        },
    };
    api.state.token = "token";

    await api.completeCloudAuth(card);
    assert.equal(fetchCalls.length, 1);
    const body = JSON.parse(fetchCalls[0].opts.body);
    assert.equal(body.authpath, "/data");
    assert.equal(body.email, "owner@example.com");
    assert.equal(body.callback_url, "https://x/cb?code=a&state=b");
    assert.equal(body.siteid, "12345");
    assert.equal(card._cloudLoginContext, undefined);
    assert.equal(elements[".cloud-callback"].value, "");
    assert.equal(elements[".cloud-link"].innerHTML, "");
    assert.equal(elements[".cloud-login-result"].hidden, true);
    assert.match(elements[".cloud-messages"].innerHTML, /Tesla authentication saved/);
    assert.equal(elements["[data-cloud-phase]"].textContent, "Signed in");
});

test('startV1rLogin stores login context and clears it when gateway email changes', async () => {
    const { api } = harness({
        fetchImpl: async () => ({
            ok: true,
            status: 200,
            text: async () =>
                JSON.stringify({
                    auth_url: "https://tesla.example/v1r-login",
                    expires_in: 600,
                }),
        }),
    });
    const loginButton = {
        disabled: false,
        dataset: {},
        textContent: "Start Tesla login",
    };
    const elements = {
        '[data-field="email"]': { value: "owner@example.com" },
        '[data-field="authpath"]': { value: "/data" },
        '[data-field="siteid"]': { value: "12345" },
        ".v1r-email": { value: "" },
        ".v1r-region": { value: "us" },
        ".v1r-login": loginButton,
        ".v1r-login-link": { href: "#", hidden: true },
        ".v1r-login-result": { hidden: true },
        ".v1r-auth-status": { className: "", textContent: "" },
        "[data-v1r-phase]": { className: "", textContent: "" },
    };
    const card = {
        querySelector(selector) {
            return elements[selector] || null;
        },
        querySelectorAll(selector) {
            return selector.includes(".v1r-login") ? [loginButton] : [];
        },
        dataset: {},
    };
    api.state.token = "token";

    await api.startV1rLogin(card);
    assert.equal(card._v1rLoginContext.email, "owner@example.com");
    assert.equal(card._v1rLoginContext.authpath, "/data");
    assert.equal(card._v1rLoginContext.region, "us");
    assert.equal(elements[".v1r-login-link"].hidden, false);

    elements['[data-field="email"]'].value = "changed@example.com";
    api.updateV1rFormChange(card);
    assert.equal(card._v1rLoginContext, undefined);
    assert.equal(elements[".v1r-login-link"].hidden, true);
    assert.equal(elements[".v1r-login-result"].hidden, true);
    assert.match(elements[".v1r-auth-status"].textContent, /since starting/);
    assert.equal(elements["[data-v1r-phase]"].textContent, "Action required");
});

test('completeV1rLogin rejects a login context changed since login start', async () => {
    const { api, fetchCalls } = harness();
    const elements = {
        '[data-field="authpath"]': { value: "/other" },
        '[data-field="siteid"]': { value: "12345" },
        '[data-field="email"]': { value: "owner@example.com" },
        ".v1r-email": { value: "" },
        ".v1r-region": { value: "us" },
        ".v1r-callback": { value: "https://x/cb?code=a&state=b" },
        ".v1r-login-result": { hidden: false },
        ".v1r-login-link": { href: "https://old", hidden: false },
        ".v1r-auth-status": { className: "", textContent: "" },
        "[data-v1r-phase]": { className: "", textContent: "" },
    };
    const card = {
        querySelector(selector) {
            return elements[selector] || null;
        },
        dataset: {},
        _v1rLoginContext: {
            email: "owner@example.com",
            authpath: "/data",
            region: "us",
        },
    };
    api.state.token = "token";

    await api.completeV1rLogin(card);
    assert.equal(fetchCalls.length, 0);
    assert.equal(card._v1rLoginContext, undefined);
    assert.equal(elements[".v1r-login-result"].hidden, true);
    assert.equal(elements[".v1r-login-link"].hidden, true);
    assert.match(elements[".v1r-auth-status"].textContent, /since starting/);
    assert.equal(elements["[data-v1r-phase]"].textContent, "Action required");
});

test('completeV1rLogin sends the login context and clears it after success', async () => {
    const { api, fetchCalls } = harness({
        fetchImpl: async () => ({
            ok: true,
            status: 200,
            text: async () =>
                JSON.stringify({
                    saved: true,
                    email: "owner@example.com",
                    authpath: "/data",
                    sites: [],
                    siteid: "12345",
                    needs_site: false,
                    notes: ["Tesla authentication saved."],
                }),
        }),
    });
    const completeButton = {
        disabled: false,
        dataset: {},
        textContent: "Complete Tesla login",
    };
    const elements = {
        '[data-field="authpath"]': { value: "/data" },
        '[data-field="siteid"]': { value: "12345" },
        '[data-field="email"]': { value: "owner@example.com" },
        ".v1r-email": { value: "" },
        ".v1r-region": { value: "us" },
        ".v1r-callback": { value: "https://x/cb?code=a&state=b" },
        ".v1r-login-result": { hidden: false },
        ".v1r-login-link": { href: "https://old", hidden: false },
        ".v1r-auth-status": { className: "", textContent: "" },
        ".v1r-register-status": { className: "", textContent: "" },
        "[data-v1r-phase]": { className: "", textContent: "" },
        ".v1r-sites": { innerHTML: "" },
        ".v1r-complete": completeButton,
    };
    const card = {
        querySelector(selector) {
            return elements[selector] || null;
        },
        querySelectorAll(selector) {
            return selector.includes(".v1r-complete") ? [completeButton] : [];
        },
        dataset: {},
        _v1rLoginContext: {
            email: "owner@example.com",
            authpath: "/data",
            region: "us",
        },
    };
    api.state.token = "token";

    await api.completeV1rLogin(card);
    assert.equal(fetchCalls.length, 1);
    const body = JSON.parse(fetchCalls[0].opts.body);
    assert.equal(body.authpath, "/data");
    assert.equal(body.email, "owner@example.com");
    assert.equal(body.callback_url, "https://x/cb?code=a&state=b");
    assert.equal(card._v1rLoginContext, undefined);
    assert.equal(elements[".v1r-callback"].value, "");
    assert.equal(elements[".v1r-login-result"].hidden, true);
    assert.equal(elements[".v1r-login-link"].hidden, true);
    assert.match(elements[".v1r-auth-status"].textContent, /Tesla login saved/);
    assert.equal(elements["[data-v1r-phase]"].textContent, "Ready to register");
});

test('scan results are discarded when the CIDR changes while scanning', async () => {
    let resolveScan;
    const scanButton = {
        disabled: false,
        dataset: {},
        textContent: "Scan network",
    };
    const scanStatus = { className: "hint", textContent: "" };
    const scanResults = { innerHTML: "" };
    const elements = {
        "scan-gateways": scanButton,
        "scan-status": scanStatus,
        "scan-results": scanResults,
        "scan-cidr": { value: "192.168.1.0/24" },
    };
    const { api, fetchCalls } = harness({
        elements,
        fetchImpl: () =>
            new Promise((resolve) => {
                resolveScan = resolve;
            }),
    });
    api.state.token = "token";

    const request = api.scanNetwork();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(fetchCalls.length, 1);
    assert.equal(
        JSON.parse(fetchCalls[0].opts.body).cidr,
        "192.168.1.0/24"
    );
    elements["scan-cidr"].value = "10.0.0.0/8";
    resolveScan({
        ok: true,
        status: 200,
        text: async () =>
            JSON.stringify({
                message: "Found 1 gateway",
                gateways: [{ ip: "192.168.1.50" }],
            }),
    });
    await request;
    assert.equal(scanResults.innerHTML, "");
    assert.equal(scanStatus.className, "hint warning");
    assert.match(scanStatus.textContent, /scan range changed/);
    assert.equal(scanButton.disabled, false);
});

function statusRenderElements(extra = {}) {
    return Object.assign(
        {
            "status-card": { hidden: true, closest: () => null },
            "status-pill": { className: "", textContent: "" },
            "status-source": { textContent: "" },
            "status-path": { textContent: "" },
            "status-gateways": { textContent: "" },
            "status-writable": { textContent: "" },
            "status-warnings": { hidden: true, className: "", innerHTML: "" },
            "continue-to-gateways": { disabled: false },
            "delete-config": { hidden: false, disabled: false },
        },
        extra
    );
}

test('activateEnv clears the migration preview after writing', async () => {
    const elements = statusRenderElements({
        "activate-env": { hidden: false },
        "env-preview": { hidden: false, textContent: "old yaml" },
        "env-import-help": { hidden: false, textContent: "old help" },
        "env-import-status": { textContent: "old status", className: "" },
        "migration-section": { hidden: false },
        "global-message": { hidden: true, textContent: "", className: "" },
    });
    const { api, fetchCalls } = harness({
        elements,
        confirm: () => true,
        fetchImpl: async () => ({
            ok: true,
            status: 200,
            text: async () =>
                JSON.stringify({
                    saved: true,
                    config_path: "/data/gateways.yaml",
                    backup_path: null,
                    revision: "rev-2",
                    source: "legacy_env",
                    requires_removal: true,
                    notes: ["Restart the server/container to activate."],
                }),
        }),
    });
    api.state.token = "token";
    api.state.sessionSeq = 1;
    api.state.step = 1;
    api.state.envRevision = "rev-1";
    api.state.envTarget = "/data/gateways.yaml";
    api.state.status = {
        state: "configured",
        config_source: "legacy_env",
        config_path: "/data/gateways.yaml",
        config_file_revision: "rev-1",
        env_migration_available: true,
        can_write: true,
        can_write_yaml: true,
        gateway_count: 1,
        warnings: [],
        settings: {},
    };

    await api.activateEnv();
    assert.equal(fetchCalls.length, 1);
    assert.equal(api.state.envRevision, null);
    assert.equal(api.state.envTarget, null);
    assert.equal(elements["env-preview"].hidden, true);
    assert.equal(elements["env-preview"].textContent, "");
    assert.equal(elements["activate-env"].hidden, true);
    assert.equal(elements["env-import-help"].hidden, true);
    assert.equal(elements["env-import-help"].textContent, "");
    assert.match(elements["env-import-status"].textContent, /Restart/);
    assert.equal(
        elements["env-import-status"].className,
        "hint migration-status warning"
    );
});

test('deleteConfig clears the migration preview after deleting', async () => {
    const elements = statusRenderElements({
        "activate-env": { hidden: false },
        "env-preview": { hidden: false, textContent: "old yaml" },
        "env-import-help": { hidden: false, textContent: "old help" },
        "env-import-status": { textContent: "old status", className: "" },
        "migration-section": { hidden: false },
        "global-message": { hidden: true, textContent: "", className: "" },
    });
    const { api, fetchCalls } = harness({
        elements,
        confirm: () => true,
        fetchImpl: async () => ({
            ok: true,
            status: 200,
            text: async () =>
                JSON.stringify({
                    deleted: true,
                    message: "Deleted configuration file.",
                    backup_path: "/data/gateways.yaml.bak",
                }),
        }),
    });
    api.state.token = "token";
    api.state.sessionSeq = 1;
    api.state.step = 1;
    api.state.envRevision = "rev-1";
    api.state.envTarget = "/data/gateways.yaml";
    api.state.status = {
        state: "configured",
        config_source: "default_file",
        config_path: "/data/gateways.yaml",
        config_file_revision: "rev-1",
        env_migration_available: true,
        can_write: true,
        can_write_yaml: true,
        gateway_count: 1,
        warnings: [],
        settings: {},
    };

    await api.deleteConfig();
    assert.equal(fetchCalls.length, 1);
    assert.equal(api.state.envRevision, null);
    assert.equal(api.state.envTarget, null);
    assert.equal(elements["env-preview"].hidden, true);
    assert.equal(elements["env-preview"].textContent, "");
    assert.equal(elements["activate-env"].hidden, true);
    assert.equal(elements["env-import-help"].hidden, true);
    assert.equal(elements["env-import-help"].textContent, "");
    assert.equal(elements["env-import-status"].textContent, "");
    assert.match(elements["global-message"].textContent, /Deleted configuration file/);
});

test('failed migration preview clears stale preview state', async () => {
    const elements = {
        "activate-env": { hidden: false },
        "env-preview": { hidden: false, textContent: "old yaml" },
        "env-import-help": { hidden: false, textContent: "old help" },
        "env-import-status": { textContent: "old status", className: "" },
        "preview-env": { disabled: false },
    };
    const { api } = harness({
        elements,
        fetchImpl: async () => ({
            ok: false,
            status: 500,
            text: async () => JSON.stringify({ detail: "preview failed" }),
        }),
    });
    api.state.token = "token";
    api.state.sessionSeq = 1;
    api.state.envRevision = "rev-1";
    api.state.envTarget = "/data/gateways.yaml";

    await api.previewEnv();
    assert.equal(api.state.envRevision, null);
    assert.equal(api.state.envTarget, null);
    assert.equal(elements["env-preview"].hidden, true);
    assert.equal(elements["env-preview"].textContent, "");
    assert.equal(elements["activate-env"].hidden, true);
    assert.equal(elements["env-import-help"].hidden, true);
    assert.equal(elements["env-import-help"].textContent, "");
    assert.equal(elements["env-import-status"].textContent, "preview failed");
    assert.equal(elements["env-import-status"].className, "hint migration-status error");
    assert.equal(elements["preview-env"].disabled, false);
});

test('startFleetSetup stores login context and invalidates it on field changes', async () => {
    const { api } = harness({
        fetchImpl: async () => ({
            ok: true,
            status: 200,
            text: async () =>
                JSON.stringify({
                    auth_url: "https://tesla.example/fleet-login",
                    expires_in: 600,
                    public_key_url: "https://example.com/key.pem",
                    config_file: "/data/.pypowerwall.fleetapi",
                    message: "FleetAPI credentials saved.",
                }),
        }),
    });
    const startButton = {
        disabled: false,
        dataset: {},
        textContent: "Verify and start setup",
    };
    const elements = {
        '[data-field="authpath"]': { value: "/data" },
        ".fleet-client-id": { value: "client-id" },
        ".fleet-client-secret": { value: "client-secret" },
        ".fleet-domain": { value: "example.com" },
        ".fleet-redirect": { value: "" },
        ".fleet-region": { value: "na" },
        ".fleet-start": startButton,
        ".fleet-login-link": { href: "#", hidden: true },
        ".fleet-login-result": { hidden: true },
        ".fleet-auth-status": { className: "", textContent: "" },
        "[data-fleet-phase]": { className: "", textContent: "" },
    };
    const card = {
        querySelector(selector) {
            return elements[selector] || null;
        },
        querySelectorAll(selector) {
            return selector.includes(".fleet-start") ? [startButton] : [];
        },
        dataset: {},
    };
    api.state.token = "token";

    await api.startFleetSetup(card);
    assert.equal(card._fleetLoginContext.authpath, "/data");
    assert.equal(card._fleetLoginContext.clientId, "client-id");
    assert.equal(card._fleetLoginContext.clientSecret, "client-secret");
    assert.equal(card._fleetLoginContext.domain, "example.com");
    assert.equal(card._fleetLoginContext.redirect, "");
    assert.equal(card._fleetLoginContext.region, "na");
    assert.equal(elements[".fleet-login-result"].hidden, false);
    assert.equal(elements[".fleet-login-link"].hidden, false);

    elements[".fleet-domain"].value = "other.example";
    api.updateV1rFormChange(card);
    assert.equal(card._fleetLoginContext, undefined);
    assert.equal(elements[".fleet-login-result"].hidden, true);
    assert.equal(elements[".fleet-login-link"].hidden, true);
    assert.match(elements[".fleet-auth-status"].textContent, /since starting/);
    assert.equal(elements["[data-fleet-phase]"].textContent, "Action required");
});

test('completeFleetSetup rejects a login context changed since login start', async () => {
    const { api, fetchCalls } = harness();
    const completeButton = {
        disabled: false,
        dataset: {},
        textContent: "Complete Tesla login",
    };
    const elements = {
        '[data-field="authpath"]': { value: "/data" },
        '[data-field="siteid"]': { value: "12345" },
        ".fleet-client-id": { value: "client-id" },
        ".fleet-client-secret": { value: "client-secret" },
        ".fleet-domain": { value: "changed.example" },
        ".fleet-redirect": { value: "" },
        ".fleet-region": { value: "na" },
        ".fleet-callback": { value: "https://example.com/cb?code=a&state=b" },
        ".fleet-login-result": { hidden: false },
        ".fleet-login-link": { href: "https://old", hidden: false },
        ".fleet-auth-status": { className: "", textContent: "" },
        ".fleet-complete-status": { className: "", textContent: "" },
        "[data-fleet-phase]": { className: "", textContent: "" },
        ".fleet-complete": completeButton,
    };
    const card = {
        querySelector(selector) {
            return elements[selector] || null;
        },
        querySelectorAll(selector) {
            return selector.includes(".fleet-complete") ? [completeButton] : [];
        },
        dataset: {},
        _fleetLoginContext: {
            authpath: "/data",
            clientId: "client-id",
            clientSecret: "client-secret",
            domain: "example.com",
            redirect: "",
            region: "na",
        },
    };
    api.state.token = "token";

    await api.completeFleetSetup(card);
    assert.equal(fetchCalls.length, 0);
    assert.equal(card._fleetLoginContext, undefined);
    assert.equal(elements[".fleet-login-result"].hidden, true);
    assert.equal(elements[".fleet-login-link"].hidden, true);
    assert.match(elements[".fleet-complete-status"].textContent, /since starting/);
    assert.equal(elements["[data-fleet-phase]"].textContent, "Action required");
});

test('automatic v1r polling stops after a session change', async () => {
    let resolveStatus;
    const { api, timers } = harness({
        fetchImpl: () =>
            new Promise((resolve) => {
                resolveStatus = resolve;
            }),
    });
    const { card, elements } = pollingCard();
    api.state.token = "token";
    api.state.sessionSeq = 1;

    api.startV1rPolling(card);
    await new Promise((resolve) => setTimeout(resolve, 0));
    api.state.sessionSeq += 1;
    resolveStatus({
        ok: true,
        status: 200,
        text: async () =>
            JSON.stringify({
                state: 3,
                state_name: "VERIFIED",
                verified: true,
                pending: false,
                timed_out: false,
                removed: false,
                needs_site: false,
                sites: [],
                siteid: "12345",
                fingerprint: "abc",
                private_key_path: "/data/tedapi_rsa_private.pem",
                message: "Key is VERIFIED and ready for use.",
            }),
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.notEqual(elements["[data-v1r-phase]"].textContent, "Verified");
    assert.equal(
        timers.filter((timer) => timer.delay === 5000).length,
        0
    );
});

test('manual Check verification stops after a session change', async () => {
    let resolveStatus;
    const { api, timers } = harness({
        fetchImpl: () =>
            new Promise((resolve) => {
                resolveStatus = resolve;
            }),
    });
    const { card, elements } = pollingCard();
    api.state.token = "token";
    api.state.sessionSeq = 1;

    const request = api.checkV1rKey(card);
    await new Promise((resolve) => setTimeout(resolve, 0));
    api.state.sessionSeq += 1;
    resolveStatus({
        ok: true,
        status: 200,
        text: async () =>
            JSON.stringify({
                state: 3,
                state_name: "VERIFIED",
                verified: true,
                pending: false,
                timed_out: false,
                removed: false,
                needs_site: false,
                sites: [],
                siteid: "12345",
                fingerprint: "abc",
                private_key_path: "/data/tedapi_rsa_private.pem",
                message: "Key is VERIFIED and ready for use.",
            }),
    });
    await request;
    assert.notEqual(elements["[data-v1r-phase]"].textContent, "Verified");
    assert.equal(
        timers.filter((timer) => timer.delay === 10000).length,
        0
    );
});

test('authorized-client refresh ignores results after a session change', async () => {
    let resolveRequest;
    const { api } = harness({
        fetchImpl: () =>
            new Promise((resolve) => {
                resolveRequest = resolve;
            }),
        querySelectorAll: () => [],
    });
    const refreshButton = {
        disabled: false,
        dataset: {},
        textContent: "Refresh keys",
    };
    const detailsToggle = { disabled: false, checked: false };
    const elements = {
        ".authorized-clients-refresh": refreshButton,
        ".authorized-clients-details": detailsToggle,
        ".authorized-clients-status": { className: "", textContent: "" },
        "[data-authorized-clients-phase]": { className: "", textContent: "" },
        ".authorized-clients-list": { innerHTML: "old list" },
        '[data-field="mode"]': { value: "tedapi_v1r" },
        '[data-field="host"]': { value: "192.168.1.10" },
    };
    const card = {
        querySelector(selector) {
            return elements[selector] || null;
        },
        querySelectorAll() {
            return [];
        },
        dataset: {},
    };
    api.state.token = "token";
    api.state.sessionSeq = 1;

    const request = api.refreshAuthorizedClients(card, false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(refreshButton.disabled, true);
    api.state.sessionSeq += 1;
    resolveRequest({
        ok: true,
        status: 200,
        text: async () =>
            JSON.stringify({
                clients: [{ fingerprint: "a".repeat(64), current_key: false }],
                details: false,
            }),
    });
    await request;
    assert.equal(elements[".authorized-clients-list"].innerHTML, "");
    assert.equal(
        elements[".authorized-clients-status"].textContent,
        "Reading authorized keys…"
    );
    assert.equal(elements["[data-authorized-clients-phase]"].textContent, "Reading");
    assert.equal(refreshButton.disabled, false);
});

test('removeAuthorizedClient ignores results after a session change', async () => {
    let resolveRequest;
    const { api } = harness({
        confirm: () => true,
        fetchImpl: () =>
            new Promise((resolve) => {
                resolveRequest = resolve;
            }),
    });
    const elements = {
        ".authorized-clients-status": { className: "", textContent: "" },
        "[data-authorized-clients-phase]": { className: "", textContent: "" },
        ".authorized-clients-details": { checked: false },
        ".authorized-clients-list": { innerHTML: "old list" },
        '[data-field="mode"]': { value: "tedapi_v1r" },
        '[data-field="host"]': { value: "192.168.1.10" },
    };
    const card = {
        querySelector(selector) {
            return elements[selector] || null;
        },
        querySelectorAll() {
            return [];
        },
        dataset: {},
        _authorizedClientsSeq: 1,
    };
    api.state.token = "token";
    api.state.sessionSeq = 1;

    const request = api.removeAuthorizedClient(card, "a".repeat(64));
    await new Promise((resolve) => setTimeout(resolve, 0));
    api.state.sessionSeq += 1;
    resolveRequest({
        ok: true,
        status: 200,
        text: async () =>
            JSON.stringify({
                removed: true,
                clients: [],
                details: false,
                message: "Authorized key removed.",
            }),
    });
    await request;
    assert.equal(elements[".authorized-clients-list"].innerHTML, "old list");
    assert.match(
        elements[".authorized-clients-status"].textContent,
        /Removing authorized key/
    );
    assert.equal(elements["[data-authorized-clients-phase]"].textContent, "");
});

test('card busy also disables gateway remove buttons', () => {
    const { api } = harness();
    const remove = { disabled: false, dataset: {} };
    const card = {
        querySelectorAll() {
            return [remove];
        },
    };
    api.setGatewayActionBusy(card, true);
    assert.equal(remove.disabled, true);
    assert.equal(remove.dataset.busyWasEnabled, "true");
    api.setGatewayActionBusy(card, false);
    assert.equal(remove.disabled, false);
    assert.equal(remove.dataset.busyWasEnabled, undefined);
    api.setAuthActionBusy(card, true);
    assert.equal(remove.disabled, true);
    assert.equal(remove.dataset.authBusyWasEnabled, "true");
    api.setAuthActionBusy(card, false);
    assert.equal(remove.disabled, false);
    assert.equal(remove.dataset.authBusyWasEnabled, undefined);
});

test('activateEnv clears an obsolete preview after a revision conflict', async () => {
    const elements = {
        "activate-env": { hidden: false },
        "env-preview": { hidden: false, textContent: "old yaml" },
        "env-import-help": { hidden: false, textContent: "old help" },
        "env-import-status": { textContent: "old status", className: "" },
    };
    const { api } = harness({
        elements,
        confirm: () => true,
        fetchImpl: async () => ({
            ok: false,
            status: 400,
            text: async () =>
                JSON.stringify({ detail: "configuration changed; preview again" }),
        }),
    });
    api.state.token = "token";
    api.state.sessionSeq = 1;
    api.state.envRevision = "rev-1";
    api.state.envTarget = "/data/gateways.yaml";

    await api.activateEnv();
    assert.equal(api.state.envRevision, null);
    assert.equal(api.state.envTarget, null);
    assert.equal(elements["env-preview"].hidden, true);
    assert.equal(elements["env-preview"].textContent, "");
    assert.equal(elements["activate-env"].hidden, true);
    assert.equal(elements["env-import-help"].hidden, true);
    assert.equal(elements["env-import-help"].textContent, "");
    assert.equal(
        elements["env-import-status"].textContent,
        "configuration changed; preview again"
    );
    assert.equal(
        elements["env-import-status"].className,
        "hint migration-status error"
    );
});

test('stale status auto-refresh ticks cannot replace a newer timer', async () => {
    let resolveFetch;
    const { api, timers } = harness({
        fetchImpl: () =>
            new Promise((resolve) => {
                resolveFetch = resolve;
            }),
    });
    api.state.token = "old-token";
    api.state.sessionSeq = 1;
    api.state.status = { state: "unreachable" };
    api.scheduleStatusRefresh();
    assert.equal(timers.filter((timer) => timer.delay === 2000).length, 1);
    const firstIndex = timers.findIndex((timer) => timer.delay === 2000);
    const firstTimer = timers.splice(firstIndex, 1)[0];
    const tickPromise = firstTimer.fn();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.ok(resolveFetch);

    api.state.token = "new-token";
    api.state.sessionSeq = 2;
    api.state.status = { state: "unreachable" };
    api.scheduleStatusRefresh();
    const statusTimers = timers.filter((timer) => timer.delay === 2000);
    assert.equal(statusTimers.length, 1);
    const secondTimer = statusTimers[0];
    assert.equal(api.state.statusRefreshTimer, secondTimer.id);

    resolveFetch({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ state: "configured" }),
    });
    await tickPromise;
    const afterTimers = timers.filter((timer) => timer.delay === 2000);
    assert.equal(afterTimers.length, 1);
    assert.equal(afterTimers[0].id, secondTimer.id);
    assert.equal(api.state.statusRefreshTimer, secondTimer.id);
});

test('dependency validation results are discarded after form edits', async () => {
    const resolvers = [];
    const inputs = {
        id: { value: "home" },
        mode: { value: "tedapi" },
        host: { value: "192.168.1.10" },
    };
    const fakeCard = {
        dataset: {},
        querySelector(selector) {
            const match = selector.match(/^\[data-field="([^"]+)"\]$/);
            return match ? inputs[match[1]] || null : null;
        },
    };
    const { api, fetchCalls } = harness({
        fetchImpl: () =>
            new Promise((resolve) => {
                resolvers.push(resolve);
            }),
        querySelectorAll: (selector) =>
            selector === ".gateway-card" ? [fakeCard] : [],
    });
    api.state.token = "token";
    api.state.status = {};
    api.state.step = 2;
    api.state.sessionSeq = 1;
    api.state.dependencies = [];
    api.state.dependencySeq = 0;

    const first = api.refreshDependencies();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(fetchCalls.length, 1);
    assert.equal(
        JSON.parse(fetchCalls[0].opts.body).gateways[0].host,
        "192.168.1.10"
    );
    inputs.host.value = "192.168.1.20";
    resolvers[0]({
        ok: true,
        status: 200,
        text: async () =>
            JSON.stringify({
                dependencies: [
                    {
                        setting: "battery_dispatch",
                        level: "warning",
                        message: "Requires:",
                        requirements: [],
                    },
                ],
            }),
    });
    await first;
    assert.deepEqual(api.state.dependencies, []);

    const second = api.refreshDependencies();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(fetchCalls.length, 2);
    assert.equal(
        JSON.parse(fetchCalls[1].opts.body).gateways[0].host,
        "192.168.1.20"
    );
    resolvers[1]({
        ok: true,
        status: 200,
        text: async () =>
            JSON.stringify({
                dependencies: [
                    {
                        setting: "battery_dispatch",
                        level: "warning",
                        message: "Requires:",
                        requirements: [],
                    },
                ],
            }),
    });
    await second;
    assert.equal(api.state.dependencies.length, 1);
});
