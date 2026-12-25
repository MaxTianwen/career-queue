import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { monthNumber } from '../src/internship-options.mjs';
import { placementOptions } from '../src/placement-options.mjs';
import { startTerms } from '../src/start-terms.mjs';
import { transaction } from '../src/v2/transaction.mjs';

test('month names are read whole or shortened, and an April start is Summer everywhere', () => {
  assert.deepEqual(['January', 'sept', 'Dec', 'ma', 'marketing'].map(monthNumber), [1, 9, 12, 0, 0]);
  const jd = '4 month internship (starts April 2027)';
  assert.deepEqual(placementOptions({ jd }).terms, ['Summer 2027']);
  assert.deepEqual(startTerms({ jd: 'Start date: April 2027' }), [{ season: 'summer', year: '2027' }]);
});

test('a transaction keeps all of its changes or none, and a failed inner step leaves the outer one open', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE t(n)');
  const add = n => db.prepare('INSERT INTO t VALUES (?)').run(n),
    failing = n => () => {
      add(n);
      throw new Error('stop');
    };
  assert.throws(() => transaction(db, failing(1)), /stop/);
  const result = transaction(db, () => {
    add(2);
    assert.throws(() => transaction(db, failing(3), 'inner'), /stop/);
    transaction(db, () => add(4), 'inner');
    return 'saved';
  });
  assert.equal(result, 'saved');
  assert.deepEqual(
    db
      .prepare('SELECT n FROM t')
      .all()
      .map(row => row.n),
    [2, 4]
  );
  db.close();
});
