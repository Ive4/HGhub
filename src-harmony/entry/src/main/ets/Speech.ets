import { abilityAccessCtrl, common } from '@kit.AbilityKit';
import { audio } from '@kit.AudioKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { fileIo } from '@kit.CoreFileKit';
import remote, { SpeechProgress } from 'libhghub_remote.so';

interface VoiceStatus {
  status: string;
}

const modelDirectory = 'remote-speech-streaming';
const options: audio.AudioCapturerOptions = {
  streamInfo: {
    samplingRate: audio.AudioSamplingRate.SAMPLE_RATE_16000,
    channels: audio.AudioChannel.CHANNEL_1,
    sampleFormat: audio.AudioSampleFormat.SAMPLE_FORMAT_S16LE,
    encodingType: audio.AudioEncodingType.ENCODING_TYPE_RAW,
  },
  capturerInfo: { source: audio.SourceType.SOURCE_TYPE_MIC, capturerFlags: 0 },
};
const modelFiles = ['encoder.onnx', 'decoder.onnx', 'joiner.onnx', 'tokens.txt'];

class Recording {
  readonly stream: Object = remote.openSpeechStream();
  readonly samples: Uint8Array = new Uint8Array(16000 * 15 * 2);
  length: number = 0;
  consumed: number = 0;
  progress: SpeechProgress = { text: '', endpoint: false };
  pending?: Promise<void>;
  finish?: (decode: boolean, error?: string) => void;

  async decode(model: Promise<Object>, finished: boolean): Promise<void> {
    const transcriber = await model;
    const audio = this.samples.buffer.slice(this.consumed, this.length);
    this.consumed = this.length;
    this.progress = await remote.transcribe(transcriber, this.stream, audio, finished);
  }
}

class Speech {
  private generation: number = 0;
  private starting: boolean = false;
  private listening?: Recording;
  private prepared?: Promise<Object>;

  private downloadedModel(context: common.UIAbilityContext): string {
    const directory = `${context.filesDir}/${modelDirectory}`;
    try {
      return modelFiles.every(file => fileIo.accessSync(`${directory}/${file}`)) ? directory : '';
    } catch (cause) {
      const error = cause as BusinessError;
      if (error.code !== 13900002) throw new Error(error.message);
      return '';
    }
  }

  status(context: common.UIAbilityContext): VoiceStatus {
    try {
      if (this.downloadedModel(context)) return { status: 'ready' };
      const resources = context.resourceManager;
      const files = resources.getRawFileListSync(modelDirectory);
      const ready = modelFiles.every(file => files.includes(file));
      return { status: ready ? 'ready' : 'unavailable' };
    } catch {
      return { status: 'unavailable' };
    }
  }

  private async initialize(context: common.UIAbilityContext): Promise<Object> {
    if (this.status(context).status !== 'ready') throw new Error('应用缺少离线语音模型。');
    const model = remote.openSpeechModel(context.resourceManager, this.downloadedModel(context));
    await remote.transcribe(model, undefined, new ArrayBuffer(0), false);
    return model;
  }

  prepare(context: common.UIAbilityContext): Promise<Object> {
    if (this.prepared) return this.prepared;
    const prepared = this.initialize(context);
    this.prepared = prepared;
    void prepared.catch((): void => {
      if (this.prepared === prepared) this.prepared = undefined;
    });
    return prepared;
  }

  progress(context: common.UIAbilityContext): SpeechProgress {
    const recording = this.listening;
    if (!recording) return { text: '', endpoint: false };
    if (!recording.pending && recording.length > recording.consumed) {
      recording.pending = recording.decode(this.prepare(context), false).catch((cause: Error | string): void => {
        recording.finish?.(false, typeof cause === 'string' ? cause : cause.message);
      }).finally((): void => { recording.pending = undefined; });
    }
    return recording.progress;
  }

  async listen(context: common.UIAbilityContext): Promise<string> {
    if (this.starting) throw new Error('正在录音或识别。');
    if (this.status(context).status !== 'ready') throw new Error('应用缺少离线语音模型。');
    this.starting = true;
    const generation = ++this.generation;
    try {
      const manager = abilityAccessCtrl.createAtManager();
      const permission = await manager.requestPermissionsFromUser(context, ['ohos.permission.MICROPHONE']);
      if (generation !== this.generation) return '';
      if (permission.authResults[0] !== abilityAccessCtrl.GrantStatus.PERMISSION_GRANTED) {
        throw new Error('麦克风未授权，可在系统设置中开启。');
      }
      const capturer = await audio.createAudioCapturer(options);
      const recording = new Recording();
      try {
        if (generation !== this.generation) return '';
        capturer.on('readData', (buffer: ArrayBuffer): void => {
          const bytes = Math.min(buffer.byteLength, recording.samples.length - recording.length);
          recording.samples.set(new Uint8Array(buffer, 0, bytes), recording.length);
          recording.length += bytes;
        });
        await capturer.start();
        if (generation !== this.generation) return '';

        const decode = await new Promise<boolean>((resolve, reject) => {
          const finish = (shouldDecode: boolean, error?: string): void => {
            clearTimeout(timer);
            this.listening = undefined;
            recording.finish = undefined;
            if (error) reject(new Error(error));
            else resolve(shouldDecode);
          };
          const timer = setTimeout((): void => finish(false, '录音已超过 15 秒，请重试。'), 15000);
          recording.finish = finish;
          this.listening = recording;
        });
        await capturer.stop();
        if (!decode || generation !== this.generation) return '';
      } finally {
        await capturer.release();
      }
      if (generation !== this.generation) return '';
      if (recording.length === 0) throw new Error('没有听清楚，请重试。');
      try {
        await recording.pending;
        if (generation !== this.generation) return '';
        await recording.decode(this.prepare(context), true);
      } catch (cause) {
        throw new Error(typeof cause === 'string' ? cause : '离线语音识别失败。');
      }
      if (generation !== this.generation) return '';
      const transcript = recording.progress.text.trim();
      if (!transcript.trim()) throw new Error('没有听清楚，请重试。');
      return transcript.trim();
    } finally {
      this.starting = false;
    }
  }

  stop(): void {
    if (this.listening) this.listening.finish?.(true);
    else ++this.generation;
  }

  cancel(): void {
    ++this.generation;
    this.listening?.finish?.(false);
  }

  close(): void {
    this.cancel();
    this.prepared = undefined;
  }

  async settings(context: common.UIAbilityContext): Promise<void> {
    await abilityAccessCtrl.createAtManager().requestPermissionOnSetting(context, ['ohos.permission.MICROPHONE']);
  }
}

export const remoteSpeech = new Speech();
