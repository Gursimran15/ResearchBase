import { describe, expect, it } from 'vitest';
import { judge } from '@researchbase/domain/folder/charter';
import { idOf, newRecoveryCode, publicOf, recoveryKey } from './identity';
import { MALFORMED, readPack, readStatement, requestOf } from './wire';
import { openWrap, sealWrap, wrapHeaderOf } from './wrap';
import { device, requestFor, signed, statementFor } from './testing/wireKit';

const GROUP = 'g-0123';
const request = requestFor(GROUP);
const statement = statementFor(GROUP);

describe('the wire forms and what the model is given (contracts 1, 2, 4)', () => {
  const code = newRecoveryCode();
  const rec = recoveryKey(code)!;
  const recPub = publicOf(rec);
  const founder = device();
  const found = statement(founder, { kind: 'found', recovery: recPub, founder: request(founder, { name: 'Ada' }), name: 'Reading group' });

  it('a founding statement: its request becomes the model\u2019s, names and the group\u2019s name kept aside', () => {
    const r = readStatement(found, null)!;
    expect(r.problem).toBeNull();
    expect(r.id).toBe(idOf('statement', found));
    expect(r.statement.body).toEqual({ kind: 'found', recovery: recPub, founder: { device: founder.id } });
    expect(r.names).toEqual({ [founder.id]: 'Ada' });
    expect(r.groupName).toBe('Reading group');
    const c = judge([r.statement], r.id);
    expect(c.valid.has(r.id)).toBe(true);
  });

  it('a request is the same request whatever name it carries (contract 2)', () => {
    const d = device();
    const a = requestOf(request(d, { invitation: 'i1', invite: 'v1', name: 'One' }), GROUP)!;
    const b = requestOf(request(d, { invitation: 'i1', invite: 'v1', name: 'Two' }), GROUP)!;
    expect(a.request).toEqual(b.request);
    expect(a.request).toEqual({ device: d.id, invitation: 'i1', invite: 'v1' });
    expect([a.name, b.name]).toEqual(['One', 'Two']);
  });

  it('an admission whose request fails is malformed for the model, whoever signed the statement (contract 1)', () => {
    const joiner = device();
    const other = device();
    const cases: [string, unknown][] = [
      ['a request signed by another key', { ...request(joiner, { invitation: 'i', invite: 'v' }), keys: other.keys }],
      ['a request for another group', signed(joiner.sign, 'request', { group: 'g-other', name: 'x', keys: joiner.keys, invitation: 'i', invite: 'v' })],
      ['a changed request', { ...request(joiner, { invitation: 'i', invite: 'v' }), invite: 'w' }],
      ['no request', undefined],
    ];
    for (const [what, req] of cases) {
      const s = statement(founder, { kind: 'add-person', role: 'member', invitation: 'i', device: req });
      const r = readStatement(s, recPub)!;
      expect(r.problem, what).toMatch(/request/);
      expect(r.statement.body, what).toEqual(MALFORMED);
      const c = judge([readStatement(found, null)!.statement, r.statement], idOf('statement', found));
      expect(c.malformed.has(r.id), what).toBe(true);
      expect(c.valid.has(r.id), what).toBe(false);
    }
  });

  it('a statement whose own signature fails, or whose keys are not its signer\u2019s, is malformed with its id', () => {
    const s = statement(founder, { kind: 'leave', tips: {} });
    expect(readStatement({ ...s, claimed: 5 }, recPub)!.problem).toMatch(/signature/);
    const other = device();
    const lying = signed(other.sign, 'statement', { v: 1, group: GROUP, signer: founder.id, keys: other.keys, prev: null, under: null, body: { kind: 'leave', tips: {} } });
    const r = readStatement(lying, recPub)!;
    expect(r.problem).toMatch(/keys/);
    expect(r.statement.signer).toBe(founder.id);
    expect(r.statement.body).toEqual(MALFORMED);
  });

  it('the recovery key signs only with the key the founding statement names', () => {
    const body = { kind: 'remove-owner-device', target: founder.id, tips: {} };
    const good = signed(rec, 'statement', { v: 1, group: GROUP, signer: 'recovery', keys: { sign: recPub }, prev: null, under: null, body });
    expect(readStatement(good, recPub)!.problem).toBeNull();
    expect(readStatement(good, null)!.problem).toMatch(/recovery/);
    const other = recoveryKey(newRecoveryCode())!;
    const bad = signed(other, 'statement', { v: 1, group: GROUP, signer: 'recovery', keys: { sign: publicOf(other) }, prev: null, under: null, body });
    expect(readStatement(bad, recPub)!.problem).toMatch(/recovery/);
  });

  it('what is not a statement gets no id and is kept as a stray; nothing throws (contract 4)', () => {
    for (const junk of [null, 0, 'x', [], {}, { v: 2 }, { v: 1, group: GROUP }, { ...found, body: 'x' }, { ...found, keys: 'k' }]) expect(readStatement(junk, recPub)).toBeNull();
  });

  it('a pack: signed by its device, under the scope and epoch its plain header names', () => {
    const d = device();
    const p = signed(d.sign, 'pack', { v: 1, device: d.id, keys: d.keys, scope: 'group', epoch: 'e1', prev: null, seq: 1, under: 'u', ops: [{ record: 'work/1', body: { title: 'A' } }] });
    const r = readPack(p, { scope: 'group', epoch: 'e1' })!;
    expect(r.problem).toBeNull();
    expect(r.pack).toEqual({ id: r.id, device: d.id, scope: 'group', epoch: 'e1', prev: null, under: 'u', ops: [{ record: 'work/1', body: { title: 'A' } }] });
    expect(readPack(p, { scope: 'group', epoch: 'e2' })!.problem).toMatch(/header/);
    expect(readPack({ ...p, seq: 2 }, { scope: 'group', epoch: 'e1' })!.problem).toMatch(/signature/);
    expect(readPack(null, { scope: 'group', epoch: 'e1' })).toBeNull();
  });
});

describe('wrap files (§5.3)', () => {
  it('only the device a wrap is for opens it, and a changed byte or header opens nothing', () => {
    const d = device();
    const o = device();
    const payload = { charter: Buffer.alloc(32, 1).toString('base64url'), epochs: { e1: Buffer.alloc(32, 2).toString('base64url') } };
    const w = sealWrap(d.keys.box, { group: GROUP, device: d.id, scope: 'group' }, payload);
    expect(wrapHeaderOf(w)).toEqual({ group: GROUP, device: d.id, scope: 'group' });
    expect(openWrap(d.box, w)).toEqual({ header: { group: GROUP, device: d.id, scope: 'group' }, payload });
    expect(openWrap(o.box, w)).toBeNull();
    for (let i = 0; i < w.length; i += 7) {
      const c = Buffer.from(w);
      c[i] = c[i]! ^ 1;
      expect(openWrap(d.box, c), `byte ${i}`).toBeNull();
    }
    expect(openWrap(d.box, w.subarray(0, 20))).toBeNull();
    expect(wrapHeaderOf(Buffer.from('junk'))).toBeNull();
    // Two wraps of the same payload differ (fresh keys), and both open.
    const w2 = sealWrap(d.keys.box, { group: GROUP, device: d.id, scope: 'group' }, payload);
    expect(Buffer.from(w2).equals(Buffer.from(w))).toBe(false);
    expect(openWrap(d.box, w2)?.payload).toEqual(payload);
  });
});
