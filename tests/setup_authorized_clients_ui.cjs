// Exercise the authorized-key rendering without a browser DOM.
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
    'globalThis.__PWSetupTest = { renderAuthorizedClients };\n})();\n'
);
assert.notEqual(exposed, setupSource, 'test hook inserted into setup.js');

const context = {
    window: {},
    document: {
        addEventListener() {},
        getElementById() { return null; },
    },
    localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
    sessionStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
    fetch: async () => { throw new Error('unexpected fetch'); },
    console,
};
vm.createContext(context);
vm.runInContext(exposed, context, { filename: 'setup.js' });

const { renderAuthorizedClients } = context.__PWSetupTest;

function makeCard(mode = 'tedapi_v1r') {
    const elements = {
        '[data-field="mode"]': { value: mode },
        '[data-authorized-clients-phase]': { className: '', textContent: '' },
        '.authorized-clients-status': { className: '', textContent: '' },
        '.authorized-clients-list': { innerHTML: '' },
        '[data-authorized-clients-warning]': { hidden: true, textContent: '' },
    };
    return {
        elements,
        querySelector(selector) {
            return elements[selector] || null;
        },
    };
}

const current = 'a'.repeat(64);
const stale = 'b'.repeat(64);

test('current key is protected and stale key has a remove action', () => {
    const card = makeCard();
    renderAuthorizedClients(card, {
        details: false,
        enable_line_switch_off: false,
        clients: [
            { fingerprint: current, current_key: true, state: 'VERIFIED' },
            { fingerprint: stale, current_key: false, state: 'VERIFIED' },
        ],
    });
    assert.match(card.elements['.authorized-clients-list'].innerHTML, /Current key/);
    assert.match(card.elements['.authorized-clients-list'].innerHTML, /authorized-client-remove/);
    assert.match(card.elements['.authorized-clients-list'].innerHTML, new RegExp(stale));
    assert.doesNotMatch(
        card.elements['.authorized-clients-list'].innerHTML,
        new RegExp('data-fingerprint="' + current + '"')
    );
    assert.equal(card.elements['[data-authorized-clients-phase]'].textContent, '2 keys');
    assert.equal(card.elements['[data-authorized-clients-phase]'].className, 'status-pill ok');
});

test('private metadata is shown only when details are enabled', () => {
    const payload = {
        details: false,
        clients: [
            {
                fingerprint: stale,
                current_key: true,
                description: 'private description',
                public_key: 'private-key',
            },
        ],
    };
    const hidden = makeCard();
    renderAuthorizedClients(hidden, payload);
    assert.doesNotMatch(hidden.elements['.authorized-clients-list'].innerHTML, /private description/);
    assert.doesNotMatch(hidden.elements['.authorized-clients-list'].innerHTML, /private-key/);
    assert.match(hidden.elements['.authorized-clients-list'].innerHTML, new RegExp(stale.slice(0, 24)));
    assert.doesNotMatch(hidden.elements['.authorized-clients-list'].innerHTML, new RegExp(stale));

    const shown = makeCard();
    renderAuthorizedClients(shown, Object.assign({}, payload, { details: true }));
    assert.match(shown.elements['.authorized-clients-list'].innerHTML, /private description/);
    assert.match(shown.elements['.authorized-clients-list'].innerHTML, /private-key/);
    assert.match(shown.elements['.authorized-clients-list'].innerHTML, new RegExp(stale));
});

test('non-v1r modes are list-only', () => {
    const card = makeCard('tedapi');
    renderAuthorizedClients(card, {
        details: false,
        clients: [{ fingerprint: stale, current_key: null, state: 'VERIFIED' }],
    });
    assert.doesNotMatch(card.elements['.authorized-clients-list'].innerHTML, /authorized-client-remove/);
    assert.match(card.elements['.authorized-clients-list'].innerHTML, /List only/);
});

test('client metadata and added time are humanized', () => {
    const card = makeCard();
    renderAuthorizedClients(card, {
        details: false,
        clients: [
            {
                fingerprint: stale,
                current_key: null,
                type: 'VEHICLE',
                roles: 'VEHICLE',
                state: 'VERIFIED',
                verification: 'SIGNED',
                added_time: '2024-05-07T21:30:48+00:00',
            },
        ],
    });
    const html = card.elements['.authorized-clients-list'].innerHTML;
    assert.match(html, /Vehicle/);
    assert.doesNotMatch(html, /VEHICLE/);
    assert.match(html, /Verified/);
    assert.match(html, /Signed/);
    assert.match(html, /Added: /);
    assert.doesNotMatch(html, /2024-05-07T21:30:48/);
});

test('empty list and details hint use key terminology', () => {
    const hidden = makeCard();
    renderAuthorizedClients(hidden, { details: false, clients: [] });
    assert.match(hidden.elements['.authorized-clients-list'].innerHTML, /No authorized keys/);
    assert.match(hidden.elements['.authorized-clients-status'].textContent, /Showing shortened fingerprints and status only/);

    const shown = makeCard();
    renderAuthorizedClients(shown, { details: true, clients: [] });
    assert.match(shown.elements['.authorized-clients-status'].textContent, /Descriptions and public keys are private metadata/);
});
