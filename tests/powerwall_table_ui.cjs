// The Console's Powerwall table shows each Powerwall's power in kW in every connection mode.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const consoleSource = fs.readFileSync(path.join(__dirname, '../app/static/index.html'), 'utf8');

function consoleFunction(name) {
    const start = consoleSource.search(new RegExp(`        (?:async )?function ${name}\\(`));
    assert.ok(start >= 0, `Console function ${name} exists`);
    const end = consoleSource.indexOf('\n        }', start);
    assert.ok(end >= 0);
    return consoleSource.slice(start, end + '\n        }'.length);
}

// Load the table from the given API responses and return its power cells.
async function powerCells({ pod = {}, gateways, meta = {} }) {
    const container = { innerHTML: '' };
    const responses = { '/pod': pod, '/api/gateways/': gateways, '/vitals': {} };
    const context = vm.createContext({
        console,
        window: {},
        gatewayMeta: meta,
        document: { getElementById: () => container },
        pwModel: () => 'Powerwall',
        arrangePowerwallRows: list => list.map(item => ({ item, isExpansion: false })),
        powerwallTempsBySerial: () => ({}),
        anyPowerwallTemps: () => false,
        powerwallFansBySerial: () => ({}),
        anyPowerwallFans: () => false,
        fetch: async url => ({ ok: responses[url] !== undefined, json: async () => responses[url] }),
    });
    const names = ['escapeHtml', 'powerwallPowerKw', 'defaultGatewayTedapiMode', 'powerwallRowHtml', 'loadPowerwalls'];
    vm.runInContext(names.map(consoleFunction).join('\n'), context);
    await context.loadPowerwalls();
    const rows = container.innerHTML.match(/<tr><td class="powerwall-name">.*?<\/tr>/g) || [];
    return rows.map(row => [...row.matchAll(/<td[^>]*>(.*?)<\/td>/g)][4][1].replace(/<[^>]+>/g, ''));
}

const gateway = (tedapi_mode, ...p_outs) => ({
    online: true,
    gateway: { type: 'powerwall' },
    data: { tedapi_mode, system_status: { battery_blocks: p_outs.map(p_out => ({ p_out })) } },
});

for (const [mode, discharging, charging] of [
    ['full', 0.93, -2],
    ['v1r', 0.93, -2],
    ['hybrid', 930, -2000],
    ['off', 930, -2000],
    [null, 930, -2000],
]) {
    const expected = ['0.93 kW ↓', '2.00 kW ↑'];

    test(`one gateway in ${mode} mode`, async () => {
        const pod = { PW1_p_out: discharging, PW2_p_out: charging };
        assert.deepEqual(await powerCells({ pod, gateways: { default: gateway(mode) } }), expected);
    });

    test(`several gateways, one in ${mode} mode`, async () => {
        const gateways = { other: gateway(mode === 'v1r' ? 'off' : 'v1r', 1), home: gateway(mode, discharging, charging) };
        const cells = await powerCells({ gateways, meta: { other: {}, home: {} } });
        assert.deepEqual(cells.slice(1), expected);
    });
}

test('/pod power uses the mode of the gateway /pod reads', async () => {
    const pod = { PW1_p_out: 930 };
    assert.deepEqual(await powerCells({ pod, gateways: { a: gateway('v1r'), default: gateway('off') } }), ['0.93 kW ↓']);
    assert.deepEqual(await powerCells({ pod, gateways: { a: gateway('off'), b: gateway('v1r') } }), ['0.93 kW ↓']);
});

test('no reading or no known mode shows a placeholder', async () => {
    const pod = { PW1_p_out: 0, PW2_p_out: null };
    assert.deepEqual(await powerCells({ pod, gateways: { default: gateway('v1r') } }), ['-- kW', '-- kW']);
    assert.deepEqual(await powerCells({ pod: { PW1_p_out: 930 }, gateways: undefined }), ['-- kW']);
    assert.deepEqual(await powerCells({ pod: { PW1_p_out: 930 }, gateways: { default: { data: null } } }), ['-- kW']);
});
