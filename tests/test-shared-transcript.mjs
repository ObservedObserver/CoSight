import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as transcript from 'cosight/transcript';
import * as cli from '../scripts/lib/transcript.mjs';
import { captionsOf, srt } from '../scripts/lib/cut-render.mjs';
import { newCut, resolveCut } from 'cosight/cut';

test('the CLI and the public transcript entry use the same word algorithms', () => {
    for (const name of ['differences', 'fixed', 'join', 'retime', 'sentences', 'tidy', 'tokens', 'whole']) {
        assert.equal(typeof transcript[name], 'function', name);
        assert.equal(cli[name], transcript[name], name);
    }
    const words = transcript.subtitleWords('面积。\n你好', 1, 6);
    assert.deepEqual(cli.parseTranscript('1\n00:00:01,000 --> 00:00:06,000\n面积。\n你好', 'zh').words, words);
    assert.deepEqual(words.map(w => [w.text, w.a, w.b]), [['面', 1, 2], ['积。', 2, 4], ['你', 4, 5], ['好', 5, 6]]);
    assert.deepEqual(transcript.sentences(words), [[0, 1], [2, 3]]);
});

test('WebVTT metadata never becomes speech, even when a NOTE quotes a complete cue', () => {
    const text = [
        '\ufeffWEBVTT', '', 'NOTE example only', '00:00.000 --> 00:00.090', 'do not say this', '',
        'STYLE', '::cue { color: pink }', '', 'REGION', 'id:bottom', '',
        'line1', '00:00.125 --> 00:02.010 align:start position:5%', '<v Jane>你好，', '世界！', '',
        '00:02.010 --> 00:04.000', '结束。', '',
    ].join('\r\n');
    const cues = transcript.parseSubtitleCues(text);
    assert.deepEqual(cues, [
        { start: 0.125, end: 2.01, text: '你好，\n世界！' },
        { start: 2.01, end: 4, text: '结束。' },
    ]);
    const { words } = cli.parseTranscript(text, 'zh');
    assert.deepEqual(words.map(w => w.text), ['你', '好，', '世', '界！', '结', '束。']);
    assert.equal(words[0].a, 0.125);
    assert.equal(words.at(-1).b, 4);
});

test('strict subtitle imports reject damaged blocks while the CLI keeps its historical input formats', () => {
    const valid = '1\n00:00:01,000 --> 00:00:02,000\n{one} <i>two</i>';
    const partial = valid + '\n\n2\nno timestamp\nthree';
    assert.equal(transcript.parseSubtitleCues(valid)[0].text, '{one} two');
    assert.throws(() => transcript.parseSubtitleCues(partial), /Invalid subtitle/);
    assert.deepEqual(cli.parseTranscript(partial, 'en').words, [{ a: 1, b: 2, text: 'two', conf: null }]);
    const extended = '00:01:02.1234 --> 00:01:04.4321\ntext';
    assert.throws(() => transcript.parseSubtitleCues(extended), /timestamp/);
    assert.deepEqual(cli.parseTranscript(extended, 'en').words, [{ a: 60 + 2.1234, b: 60 + 4.4321, text: 'text', conf: null }]);
    assert.throws(() => cli.parseTranscript('NOTE x\n00:00.000 --> 00:02.000\nignored', 'en'), /no words found/);
});

test('the CLI retains inline SRT cue numbers and WebVTT cues immediately after the header', () => {
    const srt = '1 00:00:00,000 --> 00:00:01,000\n开场\n\n2\n00:00:01,000 --> 00:00:02,000\n结束';
    const vtt = 'WEBVTT\n00:00.000 --> 00:01.000\n开场\n\n00:01.000 --> 00:02.000\n结束';
    for (const source of [srt, srt.replace(/^1 /, 'intro '), vtt]) {
        const { words } = cli.parseTranscript(source, 'zh');
        assert.deepEqual(words.map(w => [w.text, w.a, w.b]), [['开', 0, 0.5], ['场', 0.5, 1], ['结', 1, 1.5], ['束', 1.5, 2]]);
    }
    for (const tag of ['NOTE example', 'STYLE', 'REGION']) {
        const metadata = 'WEBVTT\n' + tag + '\n00:00.000 --> 00:01.000\nignored';
        assert.deepEqual(transcript.parseSubtitleCues(metadata, 'cli'), []);
    }
});

test('subtitle lines agree on source seconds and film frames without losing the clip boundary', () => {
    const words = [
        { text: 'first.', a: 0, b: 0.25 },
        { text: 'second', a: 1, b: 1.25 },
        { text: 'line', a: 1.25, b: 1.5 },
    ];
    const seconds = transcript.captionLines(words.map(w => ({ start: w.a, end: w.b, text: w.text })));
    assert.deepEqual(seconds.map(line => [line.start, line.last.end, line.text]), [[0, 0.25, 'First.'], [1, 1.5, 'Second line']]);
    const doc = newCut(24, 640, 360);
    doc.media.talk = { file: 'talk.mp4', frames: 240, kind: 'video' };
    doc.tracks[0].clips.push({ id: 'clip', media: 'talk', in: 0, out: 36 });
    const frames = captionsOf({ doc, film: resolveCut(doc), words: new Map([['talk', words]]) });
    assert.deepEqual(frames.map(line => [line.start / doc.fps, line.text]), seconds.map(line => [line.start, line.text]));
    assert.equal(frames.at(-1).end, 36);
    assert.ok(srt(frames, doc.fps).includes(`00:00:01,000 --> ${transcript.srtTime(1500)}\nSecond line`));
});
