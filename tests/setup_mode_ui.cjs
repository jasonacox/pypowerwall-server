// Exercise the setup page's real updateModeFields/collectGateway functions.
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
    'globalThis.__PWSetupTest = { updateModeFields, updateV1rFormChange, collectGateway, effectiveModeNote, markDirty, openStep, selectV1rSiteId, rememberSavedGatewayIds, state, formSnapshot, buildRequest, readOnlySaveNote, settingWarningHtml, refreshDependencies };\n})();\n'
);
assert.notEqual(exposed, setupSource, 'test hook inserted into setup.js');

const elements = {
    'global-message': { hidden: true, textContent: '', className: '' },
    'save-status': { hidden: false, textContent: '', className: '' },
    'save-result': { hidden: false, textContent: '', className: '' },
    'config-readonly-panel': {
        hidden: false,
        scrollIntoView() {
            this.scrolled = true;
        },
    },
    'status-warnings': {
        hidden: false,
        scrollIntoView() {
            this.scrolled = true;
        },
    },
};

let gatewayCards = [];
const context = {
    window: { scrollTo() {} },
    document: {
        addEventListener() {},
        getElementById(id) { return elements[id] || null; },
        querySelector() { return null; },
        querySelectorAll(selector) {
            return selector === '.gateway-card' ? gatewayCards : [];
        },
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
    fetch: async () => { throw new Error('unexpected fetch'); },
    console,
};
vm.createContext(context);
vm.runInContext(exposed, context, { filename: 'setup.js' });

const {
    updateModeFields,
    updateV1rFormChange,
    collectGateway,
    effectiveModeNote,
    markDirty,
    openStep,
    selectV1rSiteId,
    rememberSavedGatewayIds,
    state,
    formSnapshot,
    buildRequest,
    readOnlySaveNote,
    settingWarningHtml,
    refreshDependencies,
} = context.__PWSetupTest;

function field(value = '') {
    const node = {
        value,
        hidden: false,
        dataset: {},
        textContent: '',
    };
    node.closest = () => node._field || (node._field = { hidden: false });
    return node;
}

function makeCard(mode) {
    const fields = {};
    for (const name of [
        'id', 'name', 'mode', 'type', 'host', 'port', 'timezone',
        'email', 'authpath', 'gw_pwd', 'password', 'rsa_key_path', 'wifi_host',
    ]) {
        fields[name] = field();
    }
    fields.id.value = 'home';
    fields.name.value = 'Home';
    fields.mode.value = mode;
    fields.type.value = 'powerwall';
    fields.timezone.value = 'UTC';
    fields.host.value = '192.168.91.1';
    fields.email.value = 'owner@example.com';
    fields.authpath.value = '/auth';

    const modeFields = ['gw_pwd', 'password', 'rsa_key_path', 'wifi_host', 'email', 'authpath']
        .map((name) => {
            const node = field(fields[name].value);
            node.dataset.modeField = name;
            return node;
        });

    const elements = {
        '.generate-key': field(),
        '.check-auth': field(),
        '.network-status': field(),
        '[data-authorized-clients]': field(),
        '[data-cloud-auth]': field(),
        '[data-v1r-registration]': field(),
        '[data-fleet-registration]': field(),
        '[data-mode-description]': field(),
        '[data-mode-help]': field(),
    };
    const card = {
        dataset: {},
        querySelector(selector) {
            const match = selector.match(/^\[data-field="([^"]+)"\]$/);
            if (match) return fields[match[1]] || null;
            return elements[selector] || null;
        },
        querySelectorAll(selector) {
            if (selector === '[data-mode-field]') return modeFields;
            return [];
        },
    };
    return { card, fields, modeFields, elements };
}

test('local hides email/authpath and does not send them', () => {
    const { card, modeFields } = makeCard('local');
    updateModeFields(card);
    const email = modeFields.find((node) => node.dataset.modeField === 'email');
    const authpath = modeFields.find((node) => node.dataset.modeField === 'authpath');
    assert.equal(email.hidden, true);
    assert.equal(authpath.hidden, true);

    const data = collectGateway(card);
    assert.equal(Object.prototype.hasOwnProperty.call(data, 'email'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(data, 'authpath'), false);
    assert.equal(data.mode, 'local');
    assert.equal(data.host, '192.168.91.1');
});

test('v1r plus cloud auth notes the saved Hybrid mode', () => {
    assert.equal(
        effectiveModeNote(
            'tedapi_v1r',
            'owner@example.com',
            '/auth',
            '/keys/tedapi.pem'
        ),
        'Saved as Hybrid: local TEDAPI v1r reads + Tesla Cloud control.'
    );
});

test('effective mode note requires local credentials and cloud auth', () => {
    assert.equal(effectiveModeNote('tedapi_v1r', 'owner@example.com', '/auth', ''), '');
    assert.equal(effectiveModeNote('tedapi_v1r', '', '/auth', '/keys/tedapi.pem'), '');
    assert.equal(effectiveModeNote('tedapi_v1r', 'owner@example.com', '', '/keys/tedapi.pem'), '');
    assert.equal(effectiveModeNote('hybrid', 'owner@example.com', '/auth', '/keys/tedapi.pem'), '');
});

test('TEDAPI and Basic LAN cloud auth notes name their local source', () => {
    assert.equal(
        effectiveModeNote('tedapi', 'owner@example.com', '/auth', 'gateway-password'),
        'Saved as Hybrid: local TEDAPI reads + Tesla Cloud control.'
    );
    assert.equal(
        effectiveModeNote('basic_lan', 'owner@example.com', '/auth', 'customer-password'),
        'Saved as Hybrid: local Basic LAN reads + Tesla Cloud control.'
    );
});

for (const mode of ['basic_lan', 'tedapi', 'tedapi_v1r', 'hybrid_tedapi']) {
    test(`${mode} keeps email/authpath available for hybrid cloud control`, () => {
        const { card, modeFields } = makeCard(mode);
        updateModeFields(card);
        const email = modeFields.find((node) => node.dataset.modeField === 'email');
        const authpath = modeFields.find((node) => node.dataset.modeField === 'authpath');
        assert.equal(email.hidden, false);
        assert.equal(authpath.hidden, false);

        const data = collectGateway(card);
        assert.equal(data.email, 'owner@example.com');
        assert.equal(data.authpath, '/auth');
        assert.equal(data.mode, mode);
    });
}

const authControlVisibility = {
    local: { cloud: false, check: false },
    basic_lan: { cloud: false, check: false },
    tedapi: { cloud: false, check: false },
    tedapi_v1r: { cloud: false, check: false },
    hybrid_tedapi: { cloud: true, check: true },
    cloud: { cloud: true, check: true },
    hybrid: { cloud: true, check: true },
    fleetapi: { cloud: false, check: true },
    hybrid_fleetapi: { cloud: false, check: true },
};

for (const [mode, expected] of Object.entries(authControlVisibility)) {
    test(`${mode} cloud auth control visibility`, () => {
        const { card, elements } = makeCard(mode);
        updateModeFields(card);
        assert.equal(elements['[data-cloud-auth]'].hidden, !expected.cloud);
        assert.equal(elements['.check-auth'].hidden, !expected.check);
    });
}

const hybridCredentialField = {
    basic_lan: 'password',
    tedapi: 'gw_pwd',
    tedapi_v1r: 'rsa_key_path',
};

for (const mode of ['basic_lan', 'tedapi', 'tedapi_v1r']) {
    test(`${mode} hides cloud controls when email and auth path are empty`, () => {
        const { card, fields, elements } = makeCard(mode);
        fields[hybridCredentialField[mode]].value = 'local-credential';
        fields.email.value = '';
        fields.authpath.value = '';
        updateModeFields(card);
        assert.equal(elements['[data-cloud-auth]'].hidden, true);
        assert.equal(elements['.check-auth'].hidden, true);
    });
}

const fleetPanelVisibility = {
    local: false,
    basic_lan: false,
    tedapi: false,
    tedapi_v1r: true,
    hybrid_tedapi: false,
    cloud: false,
    hybrid: true,
    fleetapi: true,
    hybrid_fleetapi: true,
};

for (const [mode, visible] of Object.entries(fleetPanelVisibility)) {
    test(`${mode} FleetAPI setup panel visibility`, () => {
        const { card, elements } = makeCard(mode);
        updateModeFields(card);
        assert.equal(elements['[data-fleet-registration]'].hidden, !visible);
    });
}

const tedapiDiagnosticsVisibility = {
    local: false,
    basic_lan: false,
    tedapi: true,
    tedapi_v1r: true,
    hybrid_tedapi: true,
    cloud: false,
    fleetapi: false,
    hybrid: true,
    hybrid_fleetapi: true,
};

for (const [mode, visible] of Object.entries(tedapiDiagnosticsVisibility)) {
    test(`${mode} read-only TEDAPI diagnostics visibility`, () => {
        const { card, elements } = makeCard(mode);
        updateModeFields(card);
        assert.equal(elements['.network-status'].hidden, !visible);
        assert.equal(elements['[data-authorized-clients]'].hidden, !visible);
    });
}

for (const mode of ['basic_lan', 'tedapi', 'tedapi_v1r']) {
    test(`${mode} toggles cloud login and help with cloud fields`, () => {
        const { card, fields, elements } = makeCard(mode);
        const credential = hybridCredentialField[mode];
        fields[credential].value = 'local-credential';
        fields.email.value = '';
        fields.authpath.value = '';
        updateModeFields(card);
        assert.equal(elements['[data-cloud-auth]'].hidden, true);
        assert.equal(elements['.check-auth'].hidden, true);
        assert.equal(elements['[data-mode-help]'].hidden, true);

        fields.email.value = 'owner@example.com';
        fields.authpath.value = '/auth';
        updateV1rFormChange(card);
        assert.equal(elements['[data-cloud-auth]'].hidden, false);
        assert.equal(elements['.check-auth'].hidden, false);
        assert.equal(elements['[data-mode-help]'].hidden, false);
        assert.match(
            elements['[data-mode-help]'].textContent,
            /Email and auth path are set/
        );

        fields[credential].value = '';
        updateV1rFormChange(card);
        assert.equal(elements['[data-cloud-auth]'].hidden, true);
        assert.equal(elements['.check-auth'].hidden, true);
        assert.equal(elements['[data-mode-help]'].hidden, true);

        fields[credential].value = 'local-credential';
        updateV1rFormChange(card);
        assert.equal(elements['[data-cloud-auth]'].hidden, false);

        fields.authpath.value = '';
        updateV1rFormChange(card);
        assert.equal(elements['[data-cloud-auth]'].hidden, true);
        assert.equal(elements['.check-auth'].hidden, true);
        assert.equal(elements['[data-mode-help]'].hidden, true);
    });
}

test('navigation is blocked while a configuration action is running', () => {
    const previousBusy = state.configActionBusy;
    const previousStep = state.step;
    state.configActionBusy = true;
    state.step = 2;
    elements['global-message'].textContent = '';
    elements['global-message'].className = '';
    try {
        openStep(3);
        assert.equal(state.step, 2);
        assert.match(
            elements['global-message'].textContent,
            /configuration action is still running/
        );
    } finally {
        state.configActionBusy = previousBusy;
        state.step = previousStep;
    }
});

test('cloud and fleetapi modes do not send hidden host or port fields', () => {
    for (const mode of ['cloud', 'fleetapi']) {
        const { card, fields } = makeCard(mode);
        fields.port.value = '8443';
        updateModeFields(card);
        const data = collectGateway(card);
        assert.equal(Object.prototype.hasOwnProperty.call(data, 'host'), false, mode);
        assert.equal(Object.prototype.hasOwnProperty.call(data, 'port'), false, mode);
    }
    const local = makeCard('local');
    local.fields.port.value = '8443';
    updateModeFields(local.card);
    assert.equal(collectGateway(local.card).port, 8443);
});

test('mode changes reset stale authorized-client results and remove actions', () => {
    const { card, elements } = makeCard('tedapi_v1r');
    elements['.authorized-clients-list'] = {
        innerHTML: '<button class="authorized-client-remove">Remove</button>',
    };
    elements['.authorized-clients-status'] = {
        className: 'authorized-clients-status error',
        textContent: 'old error',
    };
    elements['[data-authorized-clients-phase]'] = {
        className: 'status-pill ok',
        textContent: '2 keys',
    };
    elements['[data-authorized-clients-warning]'] = {
        hidden: false,
        textContent: 'old warning',
    };
    elements['.authorized-clients-details'] = { checked: true };

    updateModeFields(card);

    assert.doesNotMatch(
        elements['.authorized-clients-list'].innerHTML,
        /authorized-client-remove/
    );
    assert.match(elements['.authorized-clients-list'].innerHTML, /Refresh to read/);
    assert.equal(elements['.authorized-clients-status'].className, 'authorized-clients-status');
    assert.equal(elements['.authorized-clients-status'].textContent, '');
    assert.equal(elements['[data-authorized-clients-phase]'].className, 'status-pill');
    assert.equal(elements['[data-authorized-clients-phase]'].textContent, 'Not loaded');
    assert.equal(elements['[data-authorized-clients-warning]'].hidden, true);
    assert.equal(elements['[data-authorized-clients-warning]'].textContent, '');
    assert.equal(elements['.authorized-clients-details'].checked, false);
});

test('editing after save marks the configuration dirty', () => {
    state.status = { config_file_revision: 'rev-1' };
    state.saved = true;
    state.savedSnapshot = formSnapshot();
    elements['save-status'].textContent = 'Saved';
    elements['save-status'].className = 'status-pill ok';

    markDirty();

    assert.equal(state.saved, false);
    assert.equal(state.savedSnapshot, null);
    assert.equal(elements['save-status'].textContent, 'Not saved');
    assert.equal(elements['save-status'].className, 'status-pill');
});

test('a missing config file sends no stale startup revision', () => {
    const previous = state.status;
    try {
        state.status = {
            config_file_revision: null,
            config_revision: 'startup-rev',
        };
        assert.equal(buildRequest().expected_revision, null);

        state.status = {
            config_file_revision: 'current-rev',
            config_revision: 'startup-rev',
        };
        assert.equal(buildRequest().expected_revision, 'current-rev');

        state.status = null;
        assert.equal(buildRequest().expected_revision, null);
    } finally {
        state.status = previous;
    }
});

test('read-only notes name the actual write blocker', () => {
    const previous = state.status;
    try {
        state.status = {
            can_write: true,
            config_source: 'default_file',
            config_writable: true,
        };
        assert.equal(readOnlySaveNote(), '');

        state.status = {
            can_write: false,
            config_source: 'legacy_env',
            config_writable: true,
        };
        assert.match(readOnlySaveNote(), /environment variables or PW_GATEWAYS/);
        assert.match(readOnlySaveNote(), /configuration file only/);

        state.status = {
            can_write: false,
            config_source: 'default_file',
            config_writable: false,
        };
        assert.match(readOnlySaveNote(), /not writable by the server/);
    } finally {
        state.status = previous;
    }
});

test('MQTT controls warning shows and escapes the configured prefix', () => {
    const previous = state.initialSettings;
    try {
        state.initialSettings = { mqtt_topic_prefix: 'solar<&' };
        const html = settingWarningHtml('mqtt_controls');
        assert.ok(!html.includes('{MQTT_TOPIC_PREFIX}'));
        assert.ok(html.includes('solar&lt;&amp;/+/control/+/set'));

        state.initialSettings = {};
        assert.ok(
            settingWarningHtml('mqtt_controls').includes(
                'pypowerwall/+/control/+/set'
            )
        );
    } finally {
        state.initialSettings = previous;
    }
});

test('Activate on a read-only configuration scrolls instead of duplicating the warning', () => {
    const previous = {
        status: state.status,
        saved: state.saved,
        step: state.step,
    };
    const panel = elements['config-readonly-panel'];
    panel.hidden = false;
    panel.scrolled = false;
    state.status = { can_write: false };
    state.saved = false;
    state.step = 4;
    elements['global-message'].textContent = 'duplicate';
    elements['global-message'].hidden = false;
    elements['global-message'].className = 'setup-alert warning';

    try {
        openStep(5);

        assert.equal(state.step, 4);
        assert.equal(panel.scrolled, true);
        assert.equal(elements['global-message'].textContent, '');
        assert.equal(elements['global-message'].hidden, true);
        assert.equal(elements['global-message'].className, 'setup-alert');
    } finally {
        state.status = previous.status;
        state.saved = previous.saved;
        state.step = previous.step;
        panel.hidden = false;
        panel.scrolled = false;
    }
});

test('Activate is blocked when the saved snapshot no longer matches', () => {
    state.status = { config_file_revision: 'rev-1' };
    state.step = 1;
    state.saved = true;
    state.savedSnapshot = 'different-snapshot';
    elements['global-message'].textContent = '';

    openStep(5);

    assert.equal(state.saved, false);
    assert.equal(state.step, 1);
    assert.match(elements['global-message'].textContent, /changed since it was saved/);
});

test('v1r site selection syncs both fields and marks the form dirty', () => {
    const cardSite = { value: '', dataset: {} };
    const settingSite = { value: '111', dataset: {} };
    const original = context.document.querySelectorAll;
    context.document.querySelectorAll = (selector) =>
        selector.includes('siteid') ? [cardSite, settingSite] : [];
    state.saved = true;
    state.savedSnapshot = 'saved';
    state.validated = true;
    elements['save-status'].textContent = 'Saved';
    elements['save-status'].className = 'status-pill ok';

    try {
        selectV1rSiteId('222');
    } finally {
        context.document.querySelectorAll = original;
    }

    assert.equal(cardSite.value, '222');
    assert.equal(settingSite.value, '222');
    assert.equal(state.saved, false);
    assert.equal(state.savedSnapshot, null);
    assert.equal(state.validated, false);
});

test('saved gateway IDs become the next original IDs', () => {
    const card = {
        dataset: { originalId: 'old-id' },
        querySelector(selector) {
            return selector === '[data-field="id"]' ? { value: 'new-id' } : null;
        },
    };
    const original = context.document.querySelectorAll;
    context.document.querySelectorAll = (selector) =>
        selector === '.gateway-card' ? [card] : [];
    try {
        rememberSavedGatewayIds([{ id: 'new-id' }]);
    } finally {
        context.document.querySelectorAll = original;
    }
    assert.equal(card.dataset.originalId, 'new-id');
});

test('saved gateway IDs use the captured payload cards', () => {
    const makeCard = (value) => ({
        dataset: {},
        querySelector(selector) {
            return selector === '[data-field="id"]' ? { value } : null;
        },
    });
    const first = makeCard('renamed-first');
    const second = makeCard('second');
    const added = makeCard('added');
    gatewayCards = [added];
    try {
        rememberSavedGatewayIds(
            [{ id: 'saved-first' }, { id: 'saved-second' }],
            [first, second]
        );
    } finally {
        gatewayCards = [];
    }
    assert.equal(first.dataset.originalId, 'saved-first');
    assert.equal(second.dataset.originalId, 'saved-second');
    assert.equal(added.dataset.originalId, undefined);
});

test('blank new gateway skips advisory dependency validation', async () => {
    const previousStatus = state.status;
    const previousStep = state.step;
    const previousSequence = state.dependencySeq;
    try {
        state.status = {};
        state.step = 2;
        state.dependencySeq = 0;
        gatewayCards = [
            {
                dataset: {},
                querySelector(selector) {
                    if (selector === '[data-field="id"]') return { value: '   ' };
                    return null;
                },
            },
        ];
        await refreshDependencies();
        assert.equal(state.dependencySeq, 1);

        gatewayCards = [
            {
                dataset: {},
                querySelector(selector) {
                    if (selector === '[data-field="id"]') return { value: 'home' };
                    return null;
                },
            },
        ];
        await refreshDependencies();
        assert.equal(state.dependencySeq, 2);
    } finally {
        gatewayCards = [];
        state.status = previousStatus;
        state.step = previousStep;
        state.dependencySeq = previousSequence;
    }
});
