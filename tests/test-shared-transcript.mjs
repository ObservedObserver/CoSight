import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as transcript from 'cosight/transcript';
import * as cli from '../scripts/lib/transcript.mjs';
import { captionsOf, speaking, srt } from '../scripts/lib/cut-render.mjs';
import { applyOps, newCut, resolveCut, validate } from 'cosight/cut';
import { captionHtml, textHtml } from 'cosight/cut-art';

test('the CLI and the public transcript entry use the same word algorithms', () => {
    for (const name of ['differences', 'fixed', 'join', 'retime', 'sentences', 'tidy', 'tokens', 'whole', 'wordsOf']) {
        assert.equal(typeof transcript[name], 'function', name);
        assert.equal(cli[name], transcript[name], name);
    }
    assert.equal(speaking, transcript.speaking);
    assert.equal(captionsOf, transcript.captionsOf);
    assert.equal(srt, transcript.srt);
    const words = transcript.subtitleWords('面积。\n你好', 1, 6);
    assert.deepEqual(cli.parseTranscript('1\n00:00:01,000 --> 00:00:06,000\n面积。\n你好', 'zh').words, words);
    assert.deepEqual(words.map(w => [w.text, w.a, w.b]), [['面', 1, 2], ['积。', 2, 4], ['你', 4, 5], ['好', 5, 6]]);
    assert.deepEqual(transcript.sentences(words), [[0, 1], [2, 3]]);
});

test('automatic captions match the recording, requested language and track before using source corrections', () => {
    const m = { kind: 'video', file: 'take.mp4', frames: 180, mark: 'recording', track: 2, lang: 'en-GB' };
    const t = { engine: 'user', lang: 'en', mark: m.mark, track: 2, asked: m.lang, words: [] };
    assert.ok(transcript.fitsTranscript(t, m));
    for (const incorrect of [null, { ...t, track: 1 }, { ...t, mark: 'different' }, { ...t, asked: 'fr-FR' }, { ...t, words: null }]) {
        assert.equal(transcript.fitsTranscript(incorrect, m), false);
    }
    assert.ok(transcript.fitsTranscript({ ...t, track: 1, asked: 'en-US' }, { ...m, track: undefined, lang: undefined }));
});

test('placed words follow speed, leading and trailing audio, voiceovers and edits in the same frames as the CLI', () => {
    const doc = newCut(30, 320, 180);
    doc.media.take = { kind: 'video', file: 'take.mp4', frames: 180, track: 2, fix: { wrong: 'right' } };
    doc.media.vo = { kind: 'audio', file: 'voice.aac', frames: 72 };
    doc.tracks[0].clips = [
        { id: 'start', text: 'Start', frames: 30 },
        { id: 'clip', media: 'take', in: 30, out: 150, speed: 2, lead: 6, tail: 6 },
        { id: 'end', text: 'End', frames: 30 },
    ];
    doc.tracks[1].clips = [{ id: 'cutaway', media: 'take', in: 0, out: 60, at: 0 }];
    doc.tracks[3].clips = [
        { id: 'voice', media: 'vo', in: 0, out: 30, at: 70 },
        { id: 'bed', media: 'vo', in: 0, out: 72, at: 0, loop: true, duck: -10 },
        { id: 'off', media: 'vo', in: 0, out: 72, at: 1, mute: true },
    ];
    const sources = {
        take: { engine: 'user', lang: 'en', track: 2, words: [
            { a: 0.1, b: 0.2, text: 'omitted.' }, { a: 0.6, b: 0.8, text: 'lead.' },
            { a: 2.2, b: 2.6, text: 'wrong.' }, { a: 5.2, b: 5.4, text: 'tail.' }, { a: 5.6, b: 5.8, text: 'omitted.' },
        ] },
        vo: { engine: 'user', lang: 'en', words: [{ a: 0, b: 0.2, text: 'voice.' }] },
    };
    const film = resolveCut(validate(doc)), words = transcript.cutWords(doc, sources);
    assert.deepEqual(speaking({ doc, film, words }).map(c => c.ref), ['main/clip', 'sound/voice']);
    const captions = transcript.cutCaptions(doc, sources);
    assert.deepEqual(captions, captionsOf({ doc, film, words }));
    assert.deepEqual(captions, [
        { start: 24, end: 48, text: 'Lead.' }, { start: 48, end: 70, text: 'Right.' },
        { start: 70, end: 93, text: 'Voice.' }, { start: 93, end: 96, text: 'Tail.' },
    ]);
    assert.match(srt(captions, doc.fps), /00:00:01,600 --> 00:00:02,333\nRight\./);
    assert.equal(sources.take.words[2].text, 'wrong.');
    const updated = applyOps(doc, { op: 'cutout', clip: 'clip', from: 60, to: 90 }).doc;
    assert.deepEqual(transcript.cutCaptions(updated, sources).map(c => c.text), ['Lead.', 'Voice.', 'Tail.']);
    assert.deepEqual(transcript.cutCaptions(doc, { take: { ...sources.take, track: 1 } }), []);
});

test('automatic captions escape text and share positioning with standard text overlays', () => {
    const html = captionHtml('A <b> & B', 40, 1920, 1080, true);
    assert.match(html, /A &lt;b&gt; &amp; B/);
    assert.match(html, /top:58px/);
    assert.match(html, /500 40px/);
    const label = { text: '<title>', kind: 'graphic' };
    assert.match(textHtml(label, 1920, 1080, true), /padding:84px 96px 168px/);
    assert.match(textHtml(label, 1920, 1080, false), /padding:84px 96px 84px/);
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
