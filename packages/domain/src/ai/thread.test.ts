import { earlierText, threadsOf } from './thread';

const a = (id: string, meta: Record<string, string>, text = `said ${id}`) => ({ id, text, meta });

describe('conversations about a paper (REQ-AI-07)', () => {
  it('keeps the answers of one request together, and the requests that follow on one another', () => {
    const list = [
      a('1', { question: 'Why?', turn: 't1', thread: 't1' }), a('2', { question: 'Why?', turn: 't1', thread: 't1' }),
      a('3', { question: 'Other?', turn: 't2', thread: 't2' }), a('4', { question: 'And then?', turn: 't3', thread: 't1' }),
    ];
    expect(threadsOf(list).map((t) => [t.key, t.turns.map((x) => [x.question, x.answers.map((f) => f.id)])])).toEqual([
      ['t1', [['Why?', ['1', '2']], ['And then?', ['4']]]], ['t2', [['Other?', ['3']]]],
    ]);
  });

  it('the same question asked twice is two conversations, but answers from before are kept together by it', () => {
    expect(threadsOf([a('1', { question: 'Why?', turn: 't1', thread: 't1' }), a('2', { question: 'Why?', turn: 't2', thread: 't2' })])).toHaveLength(2);
    const old = threadsOf([a('1', { question: 'Why?' }), a('2', { question: 'Why?' }), a('3', { question: 'And then?', turn: 't9', thread: 'q:Why?' })]);
    expect(old.map((t) => t.turns.map((x) => x.answers.length))).toEqual([[2, 1]]);
  });

  it('takes the latest turns that fit, whole, in the order they were said', () => {
    const turns = threadsOf([a('1', { question: 'One?', turn: '1', thread: '1' }, 'x'.repeat(50)), a('2', { question: 'Two?', turn: '2', thread: '1' }, 'two'), a('3', { question: 'Three?', turn: '3', thread: '1' }, 'three')])[0]!.turns;
    const some = earlierText(turns, 80);
    expect(some).toMatchObject({ text: 'Question: Two?\nAnswer: two\n\nQuestion: Three?\nAnswer: three', left: 1 });
    expect(some.used.map((f) => f.id)).toEqual(['3', '2']);
    expect(earlierText(turns, 1_000)).toMatchObject({ left: 0 });
    expect(earlierText(turns, 10)).toEqual({ text: '', used: [], left: 3 });
    // One that does not fit ends it: what came before it would read as if it were what the next question is about.
    expect(earlierText([turns[1]!, turns[0]!, turns[2]!], 80)).toMatchObject({ text: 'Question: Three?\nAnswer: three', left: 2 });
  });
});
