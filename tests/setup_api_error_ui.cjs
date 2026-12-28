// Exercise the setup page's real apiErrorText formatter.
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
    'globalThis.__PWSetupTest = { apiErrorText };\n})();\n'
);
assert.notEqual(exposed, setupSource, 'test hook inserted into setup.js');

const context = {
    window: {},
    document: {
        addEventListener() {},
        getElementById() { return null; },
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

const { apiErrorText } = context.__PWSetupTest;

test('plain API error strings are preserved', () => {
    assert.equal(apiErrorText('Auth path is required.'), 'Auth path is required.');
});

test('FastAPI validation arrays become readable lines', () => {
    const detail = [
        {
            loc: ['body', 'gateways', 0, 'id'],
            msg: 'Value error, Gateway ID is required',
            type: 'value_error',
        },
        {
            loc: ['body', 'gateways', 0, 'port'],
            msg: 'Value error, Port is invalid',
            type: 'value_error',
        },
    ];
    assert.equal(
        apiErrorText(detail),
        'Gateway ID is required\nPort is invalid'
    );
});

test('FastAPI detail objects use their message', () => {
    assert.equal(
        apiErrorText({ msg: 'Value error, Gateway ID is required' }),
        'Gateway ID is required'
    );
    assert.equal(apiErrorText({ detail: 'Host is required.' }), 'Host is required.');
});

test('empty validation detail has a fallback', () => {
    assert.equal(apiErrorText([]), 'The request was rejected.');
});
