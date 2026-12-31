// The console's Powerwall table shows each Powerwall's power in the unit the API returns.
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

function powerCell(p_out) {
    const context = vm.createContext({ pwModel: () => 'Powerwall 2' });
    vm.runInContext(['escapeHtml', 'powerwallRowHtml'].map(consoleFunction).join('\n'), context);
    const html = context.powerwallRowHtml({ p_out, v_out: 240, f_out: 60 }, 'Powerwall 1', false, false);
    const cells = [...html.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map(m => m[1].replace(/<[^>]+>/g, ''));
    return cells[4];
}

test('p_out is shown in watts', () => {
    assert.equal(powerCell(930), '930 W ↓');
    assert.equal(powerCell(-2000), '2000 W ↑');
    assert.equal(powerCell(549.6), '550 W ↓');
});

test('no power reading shows a placeholder', () => {
    assert.equal(powerCell(0), '-- W');
    assert.equal(powerCell(null), '-- W');
});
