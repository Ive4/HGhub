import AVFoundation
import RemoteAsr
import Tauri
import UIKit

final class RemoteSpeech {
    private final class Recording {
        let sampleRate: Int32
        private let limit: Int
        private let lock = NSLock()
        private var samples: [Float] = []
        private var consumed = 0
        var stream: OpaquePointer?

        init(sampleRate: Int32) {
            self.sampleRate = sampleRate
            limit = Int(sampleRate) * 15
            samples.reserveCapacity(limit)
        }

        func append(_ buffer: AVAudioPCMBuffer) {
            guard let channel = buffer.floatChannelData?[0] else { return }
            lock.lock()
            defer { lock.unlock() }
            let count = min(Int(buffer.frameLength), limit - samples.count)
            if buffer.stride == 1 {
                samples.append(contentsOf: UnsafeBufferPointer(start: channel, count: count))
            } else {
                for frame in 0..<count { samples.append(channel[frame * buffer.stride]) }
            }
        }

        func read() -> [Float] {
            lock.lock()
            defer { lock.unlock() }
            let next = Array(samples[consumed...])
            consumed = samples.count
            return next
        }

        deinit { if let stream = stream { hghub_asr_close_stream(stream) } }
    }

    private final class Recognizer {
        let path: String
        let handle: OpaquePointer

        init?(path: String) {
            guard let handle = path.withCString({ hghub_asr_create($0, nil) }) else { return nil }
            self.path = path
            self.handle = handle
        }

        deinit { hghub_asr_destroy(handle) }
    }

    private let bundledModel = Bundle.main.bundleURL.appendingPathComponent("assets/remote-speech-streaming", isDirectory: true)
    private let worker = DispatchQueue(label: "hghub.remote-speech", qos: .userInitiated)
    private var request: Invoke?
    private var recording: Recording?
    private var recognizer: Recognizer?
    private var text = ""
    private var endpoint = false
    private var previewPending = false
    private var engine: AVAudioEngine?
    private var previousAudio: (AVAudioSession.Category, AVAudioSession.Mode, AVAudioSession.CategoryOptions)?
    private var timeout: DispatchWorkItem?
    private var observers: [NSObjectProtocol] = []

    init() {
        let center = NotificationCenter.default
        observers = [
            center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) {
                [weak self] _ in
                guard let self = self else { return }
                self.cancel()
                self.worker.async { self.recognizer = nil }
            },
            center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) {
                [weak self] note in
                if note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt == AVAudioSession.InterruptionType.began.rawValue {
                    self?.fail("录音被中断，请重试。")
                }
            },
        ]
    }

    deinit { observers.forEach { NotificationCenter.default.removeObserver($0) } }

    private func available(_ directory: URL) -> Bool {
        ["encoder.onnx", "decoder.onnx", "joiner.onnx", "tokens.txt"].allSatisfy {
            FileManager.default.fileExists(atPath: directory.appendingPathComponent($0).path)
        }
    }

    private var model: URL? {
        if let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first {
            let downloaded = support.appendingPathComponent("remote/remote-speech-streaming", isDirectory: true)
            if available(downloaded) { return downloaded }
        }
        return available(bundledModel) ? bundledModel : nil
    }

    func status(_ invoke: Invoke) {
        invoke.resolve(["status": model != nil ? "ready" : "unavailable"])
    }

    private func loadModel(_ path: String) -> Recognizer? {
        if recognizer?.path != path { recognizer = Recognizer(path: path) }
        return recognizer
    }

    func prepare(_ invoke: Invoke) {
        guard let path = model?.path else { invoke.reject("应用缺少离线语音模型。"); return }
        worker.async {
            if self.loadModel(path) != nil { invoke.resolve() }
            else { invoke.reject("离线语音模型加载失败。") }
        }
    }

    func listen(_ invoke: Invoke) {
        guard request == nil else { invoke.reject("正在录音或识别。"); return }
        guard model != nil else { invoke.reject("应用缺少离线语音模型。"); return }
        request = invoke
        AVAudioSession.sharedInstance().requestRecordPermission { [weak self] allowed in
            DispatchQueue.main.async {
                guard let self = self, self.request === invoke else { return }
                guard allowed else { self.fail("麦克风未授权，可在系统设置中开启。"); return }
                self.start()
            }
        }
    }

    private func start() {
        let session = AVAudioSession.sharedInstance()
        let engine = AVAudioEngine()
        do {
            previousAudio = (session.category, session.mode, session.categoryOptions)
            try session.setCategory(.record, mode: .measurement)
            try session.setActive(true)
            let input = engine.inputNode
            let format = input.outputFormat(forBus: 0)
            guard format.channelCount > 0, format.sampleRate > 0, format.commonFormat == .pcmFormatFloat32 else {
                fail("麦克风暂不可用。")
                return
            }
            let recording = Recording(sampleRate: Int32(format.sampleRate))
            input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in recording.append(buffer) }
            self.engine = engine
            self.recording = recording
            text = ""
            endpoint = false
            previewPending = false
            engine.prepare()
            try engine.start()
            let timeout = DispatchWorkItem { [weak self] in self?.fail("录音已超过 15 秒，请重试。") }
            self.timeout = timeout
            DispatchQueue.main.asyncAfter(deadline: .now() + 15, execute: timeout)
        } catch {
            fail("无法开始录音。" + error.localizedDescription)
        }
    }

    func progress(_ invoke: Invoke) {
        guard let recording = recording else {
            invoke.resolve(["text": "", "endpoint": false])
            return
        }
        invoke.resolve(["text": text, "endpoint": endpoint])
        guard !previewPending, let path = model?.path else { return }
        previewPending = true
        worker.async { [weak self] in
            let result = self?.decode(recording, path: path, finished: false)
            DispatchQueue.main.async {
                guard let self = self, self.recording === recording else { return }
                if let (text, endpoint) = result {
                    self.text = text
                    self.endpoint = endpoint
                }
                self.previewPending = false
            }
        }
    }

    private func decode(_ recording: Recording, path: String, finished: Bool) -> (String, Bool)? {
        guard let recognizer = loadModel(path) else { return nil }
        if recording.stream == nil { recording.stream = hghub_asr_stream(recognizer.handle) }
        guard let stream = recording.stream else { return nil }
        let samples = recording.read()
        var endpoint: Int32 = 0
        let value = samples.withUnsafeBufferPointer { audio in
            hghub_asr_decode(recognizer.handle, stream, audio.baseAddress, Int32(audio.count),
                             recording.sampleRate, finished ? 1 : 0, &endpoint)
        }
        guard let value = value else { return nil }
        defer { free(value) }
        return (String(cString: value).trimmingCharacters(in: .whitespacesAndNewlines), endpoint != 0)
    }

    func stop() {
        guard let invoke = request else { return }
        guard let recording = recording else { fail("尚未录到语音，请重试。"); return }
        stopCapture()
        guard let path = model?.path else { fail("应用缺少离线语音模型。"); return }
        worker.async { [weak self] in
            let result = self?.decode(recording, path: path, finished: true)
            DispatchQueue.main.async {
                guard let self = self, self.request === invoke else { return }
                guard let (text, _) = result else { self.fail("离线语音模型加载失败。"); return }
                guard !text.isEmpty else { self.fail("没有听清楚，请重试。"); return }
                self.request = nil
                invoke.resolve(["text": text])
            }
        }
    }

    func cancel() { fail("已取消录音。") }

    private func fail(_ message: String) {
        guard let request = request else { return }
        self.request = nil
        stopCapture()
        request.reject(message)
    }

    private func stopCapture() {
        timeout?.cancel()
        timeout = nil
        if let engine = engine {
            engine.stop()
            engine.inputNode.removeTap(onBus: 0)
        }
        engine = nil
        recording = nil
        if let (category, mode, options) = previousAudio {
            previousAudio = nil
            let session = AVAudioSession.sharedInstance()
            try? session.setActive(false, options: .notifyOthersOnDeactivation)
            try? session.setCategory(category, mode: mode, options: options)
        }
    }
}
