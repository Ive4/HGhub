package com.freelove.player

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.net.Uri
import android.provider.Settings
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import com.k2fsa.sherpa.onnx.EndpointConfig
import com.k2fsa.sherpa.onnx.EndpointRule
import com.k2fsa.sherpa.onnx.OnlineModelConfig
import com.k2fsa.sherpa.onnx.OnlineRecognizer
import com.k2fsa.sherpa.onnx.OnlineRecognizerConfig
import com.k2fsa.sherpa.onnx.OnlineStream
import com.k2fsa.sherpa.onnx.OnlineTransducerModelConfig
import java.io.File
import java.util.concurrent.Executors

internal class RemoteSpeech(private val activity: Activity) {
  private class Session(val reply: Invoke) {
    @Volatile var stopped = false
    @Volatile var canceled = false
    @Volatile var finishing = false
    val samples = FloatArray(SAMPLE_RATE * 15)
    var size = 0
    var consumed = 0
    var stream: OnlineStream? = null
    var previewPending = false
    var text = ""
    var endpoint = false

    @Synchronized
    fun append(block: ShortArray, count: Int) {
      for (index in 0 until count) samples[size++] = block[index] / 32768f
    }

    @Synchronized
    fun read(): FloatArray {
      val next = samples.copyOfRange(consumed, size)
      consumed = size
      return next
    }
  }

  private val captureWorker = Executors.newSingleThreadExecutor()
  private val decoder = Executors.newSingleThreadExecutor()
  private var recognizer: OnlineRecognizer? = null
  private var recognizerPath: String? = null
  private var session: Session? = null
  private val downloaded = File(activity.noBackupFilesDir, "remote/$MODEL")
  private val files = listOf("encoder.onnx", "decoder.onnx", "joiner.onnx", "tokens.txt")

  private fun model(directory: String) = OnlineRecognizerConfig(
    modelConfig = OnlineModelConfig(
      transducer = OnlineTransducerModelConfig(
        encoder = "$directory/encoder.onnx",
        decoder = "$directory/decoder.onnx",
        joiner = "$directory/joiner.onnx",
      ),
      tokens = "$directory/tokens.txt",
      numThreads = 2,
    ),
    endpointConfig = EndpointConfig(
      rule1 = EndpointRule(false, 60f, 0f),
      rule2 = EndpointRule(true, 1.2f, 0f),
      rule3 = EndpointRule(false, 0f, 60f),
    ),
    enableEndpoint = true,
  )

  private fun downloadedModel() = files.all { File(downloaded, it).length() > 0 }
  private fun available() = downloadedModel() || activity.assets.list(MODEL).orEmpty().toSet().containsAll(files)

  fun status(invoke: Invoke) {
    invoke.resolve(JSObject().put("status", if (available()) "ready" else "unavailable"))
  }

  private fun recognizer(): OnlineRecognizer {
    val path = if (downloadedModel()) downloaded.absolutePath else MODEL
    recognizer?.let { if (recognizerPath == path) return it }
    check(available()) { "应用缺少离线语音模型。" }
    val next = OnlineRecognizer(if (path == MODEL) activity.assets else null, model(path))
    recognizer?.release()
    recognizer = next
    recognizerPath = path
    return next
  }

  fun prepare(invoke: Invoke) {
    decoder.execute {
      runCatching { recognizer() }.fold(
        onSuccess = { invoke.resolve(JSObject()) },
        onFailure = { invoke.reject(it.message ?: "离线语音模型加载失败。") },
      )
    }
  }

  fun listen(invoke: Invoke) {
    if (session != null) { invoke.reject("正在录音或识别。"); return }
    if (!available()) { invoke.reject("应用缺少离线语音模型。"); return }
    val active = Session(invoke)
    session = active
    captureWorker.execute {
      val recorded = runCatching { capture(active) }
      active.finishing = true
      activity.runOnUiThread {
        if (session !== active) return@runOnUiThread
        decoder.execute {
          if (!active.canceled) {
            val result = recorded.mapCatching { decode(active, finished = true).first }
            active.stream?.release()
            active.stream = null
            activity.runOnUiThread finish@{
              if (session !== active) return@finish
              session = null
              result.fold(
                onSuccess = { text ->
                  if (text.isEmpty()) invoke.reject("没有听清楚，请重试。")
                  else invoke.resolve(JSObject().put("text", text))
                },
                onFailure = { invoke.reject(it.message ?: "离线语音识别失败。") },
              )
            }
          }
        }
      }
    }
  }

  fun progress(invoke: Invoke) {
    val active = session
    val progress = JSObject().put("text", active?.text.orEmpty()).put("endpoint", active?.endpoint == true)
    if (active != null && !active.stopped && !active.finishing) {
      if (!active.previewPending) {
        active.previewPending = true
        decoder.execute {
          val result = if (active.canceled) null else runCatching { decode(active, finished = false) }
          activity.runOnUiThread {
            if (session === active) result?.fold(
              onSuccess = { (text, endpoint) -> active.text = text; active.endpoint = endpoint },
              onFailure = {
                cancel(it.message ?: "离线语音识别失败。")
              },
            )
            active.previewPending = false
          }
        }
      }
    }
    invoke.resolve(progress)
  }

  @SuppressLint("MissingPermission")
  private fun capture(active: Session) {
    val channel = AudioFormat.CHANNEL_IN_MONO
    val encoding = AudioFormat.ENCODING_PCM_16BIT
    val bufferSize = AudioRecord.getMinBufferSize(SAMPLE_RATE, channel, encoding)
    check(bufferSize > 0) { "麦克风不支持当前录音格式。" }
    val recorder = AudioRecord(MediaRecorder.AudioSource.MIC, SAMPLE_RATE, channel, encoding, bufferSize)
    try {
      check(recorder.state == AudioRecord.STATE_INITIALIZED) { "无法初始化麦克风。" }
      val block = ShortArray(320)
      if (!active.stopped) recorder.startRecording()
      while (!active.stopped && active.size < active.samples.size) {
        val read = recorder.read(block, 0, minOf(block.size, active.samples.size - active.size))
        check(read >= 0) { "读取麦克风失败 ($read)。" }
        active.append(block, read)
      }
      check(active.stopped) { "录音已超过 15 秒，请重试。" }
    } finally {
      if (recorder.recordingState == AudioRecord.RECORDSTATE_RECORDING) recorder.stop()
      recorder.release()
    }
  }

  private fun decode(active: Session, finished: Boolean): Pair<String, Boolean> {
    val samples = active.read()
    val recognizer = recognizer()
    val stream = active.stream ?: recognizer.createStream().also { active.stream = it }
    if (samples.isNotEmpty()) stream.acceptWaveform(samples, SAMPLE_RATE)
    if (finished) {
      stream.acceptWaveform(FloatArray(SAMPLE_RATE / 2), SAMPLE_RATE)
      stream.inputFinished()
    }
    while (recognizer.isReady(stream)) recognizer.decode(stream)
    return recognizer.getResult(stream).text.trim() to recognizer.isEndpoint(stream)
  }

  fun stop(invoke: Invoke) {
    session?.stopped = true
    invoke.resolve(JSObject())
  }

  fun cancel(message: String = "已取消录音。") {
    val active = session ?: return
    session = null
    active.canceled = true
    active.stopped = true
    active.reply.reject(message)
    decoder.execute { active.stream?.release(); active.stream = null }
  }

  fun settings(invoke: Invoke) {
    activity.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + activity.packageName)))
    invoke.resolve(JSObject())
  }

  fun destroy() {
    cancel()
    captureWorker.shutdown()
    decoder.execute {
      recognizer?.release()
      recognizer = null
      recognizerPath = null
    }
    decoder.shutdown()
  }

  private companion object {
    const val SAMPLE_RATE = 16000
    const val MODEL = "remote-speech-streaming"
  }
}
