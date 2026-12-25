// On-device speech to text for vk cut. Usage: vk-transcribe <audio file> <locale> <out.json> [times]
// The speech model writes better text, the dictation model knows far better when each word is said. With "times" both run
// and the caller lines them up.
// Compiled once by src/scripts/lib/transcript.mts. It never asks for permission, never downloads a model and never
// sends sound anywhere. Exit 3: this Mac has no model for the language.
import AVFoundation
import Foundation
import Speech

struct Word: Codable { let a: Double; let b: Double; let text: String; let conf: Double? }
struct Result: Codable { let engine: String; let lang: String; let words: [Word]; let times: [Word]? }

func say(_ s: String) { FileHandle.standardError.write((s + "\n").data(using: .utf8)!) }
func words(_ s: AttributedString) -> [Word] {
    s.runs.compactMap { r in
        guard let t = r.audioTimeRange else { return nil }
        return Word(a: t.start.seconds.isFinite ? t.start.seconds : -1, b: t.end.seconds.isFinite ? t.end.seconds : -1, text: String(s[r.range].characters), conf: r.transcriptionConfidence)
    }
}
/// The recognizer leaves out the time of a word now and then. Such a word goes right after the one before it.
func timed(_ list: [Word]) -> [Word] {
    var last = 0.0
    return list.map { w in
        let a = w.a < 0 ? last : w.a, b = max(a, w.b < 0 ? a : w.b)
        last = b
        return Word(a: a, b: b, text: w.text, conf: w.conf)
    }
}
func has(_ list: [Locale], _ l: Locale) -> Bool { list.contains { $0.identifier(.bcp47) == l.identifier(.bcp47) } }

func speak(_ l: Locale, _ url: URL) async throws -> [Word] {
    let t = SpeechTranscriber(locale: l, transcriptionOptions: [], reportingOptions: [], attributeOptions: [.audioTimeRange, .transcriptionConfidence])
    let analyzer = SpeechAnalyzer(modules: [t]), file = try AVAudioFile(forReading: url)
    let task = Task { () -> [Word] in var o: [Word] = []; for try await r in t.results { o += words(r.text) }; return o }
    if let last = try await analyzer.analyzeSequence(from: file) { try await analyzer.finalizeAndFinish(through: last) } else { await analyzer.cancelAndFinishNow() }
    return timed(try await task.value)
}
func dictate(_ l: Locale, _ url: URL) async throws -> [Word] {
    let t = DictationTranscriber(locale: l, contentHints: [], transcriptionOptions: [.punctuation], reportingOptions: [], attributeOptions: [.audioTimeRange, .transcriptionConfidence])
    let analyzer = SpeechAnalyzer(modules: [t]), file = try AVAudioFile(forReading: url)
    let task = Task { () -> [Word] in var o: [Word] = []; for try await r in t.results { o += words(r.text) }; return o }
    if let last = try await analyzer.analyzeSequence(from: file) { try await analyzer.finalizeAndFinish(through: last) } else { await analyzer.cancelAndFinishNow() }
    return timed(try await task.value)
}

@main struct Main {
    static func main() async throws {
        let args = CommandLine.arguments
        guard args.count >= 4 else { say("usage: vk-transcribe audio locale out.json [times]"); exit(2) }
        let want = Locale(identifier: args[2]), url = URL(fileURLWithPath: args[1])
        var speech = await SpeechTranscriber.supportedLocale(equivalentTo: want), dictation = await DictationTranscriber.supportedLocale(equivalentTo: want)
        if let l = speech, !has(await SpeechTranscriber.installedLocales, l) { speech = nil }
        if let l = dictation, !has(await DictationTranscriber.installedLocales, l) { dictation = nil }
        let result: Result
        if let l = speech {
            if args.count > 4, let d = dictation {
                async let text = speak(l, url)
                // without the second pass there are still words, only with rougher times
                async let times = try? dictate(d, url)
                result = Result(engine: "apple-speech", lang: l.identifier(.bcp47), words: try await text, times: await times)
            } else { result = Result(engine: "apple-speech", lang: l.identifier(.bcp47), words: try await speak(l, url), times: nil) }
        } else if let l = dictation {
            result = Result(engine: "apple-dictation", lang: l.identifier(.bcp47), words: try await dictate(l, url), times: nil)
        } else {
            say("no speech model for \(args[2]) on this Mac. Installed: " + (await SpeechTranscriber.installedLocales + DictationTranscriber.installedLocales).map { $0.identifier(.bcp47) }.sorted().joined(separator: ", "))
            exit(3)
        }
        try JSONEncoder().encode(result).write(to: URL(fileURLWithPath: args[3]))
    }
}
