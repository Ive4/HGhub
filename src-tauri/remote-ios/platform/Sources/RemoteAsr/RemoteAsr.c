#include "RemoteAsr.h"
#include "sherpa-onnx/c-api/c-api.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

const HGhubRecognizer *hghub_asr_create(const char *model_dir, void *resource_manager) {
    enum { PATH_SIZE = 4096 };
    char encoder[PATH_SIZE], decoder[PATH_SIZE], joiner[PATH_SIZE], tokens[PATH_SIZE];
    if (snprintf(encoder, PATH_SIZE, "%s/encoder.onnx", model_dir) >= PATH_SIZE ||
        snprintf(decoder, PATH_SIZE, "%s/decoder.onnx", model_dir) >= PATH_SIZE ||
        snprintf(joiner, PATH_SIZE, "%s/joiner.onnx", model_dir) >= PATH_SIZE ||
        snprintf(tokens, PATH_SIZE, "%s/tokens.txt", model_dir) >= PATH_SIZE) {
        return NULL;
    }

    SherpaOnnxOnlineRecognizerConfig config = {0};
    config.feat_config.sample_rate = 16000;
    config.feat_config.feature_dim = 80;
    config.model_config.transducer.encoder = encoder;
    config.model_config.transducer.decoder = decoder;
    config.model_config.transducer.joiner = joiner;
    config.model_config.tokens = tokens;
    config.model_config.num_threads = 2;
    config.model_config.provider = "cpu";
    config.decoding_method = "greedy_search";
    config.enable_endpoint = 1;
    config.rule1_min_trailing_silence = 60;
    config.rule2_min_trailing_silence = 1.2f;
    config.rule3_min_utterance_length = 60;

#ifdef __OHOS__
    if (resource_manager) return SherpaOnnxCreateOnlineRecognizerOHOS(&config, resource_manager);
#else
    (void)resource_manager;
#endif
    return SherpaOnnxCreateOnlineRecognizer(&config);
}

void hghub_asr_destroy(const HGhubRecognizer *recognizer) {
    SherpaOnnxDestroyOnlineRecognizer(recognizer);
}

const HGhubSpeechStream *hghub_asr_stream(const HGhubRecognizer *recognizer) {
    return SherpaOnnxCreateOnlineStream(recognizer);
}

void hghub_asr_close_stream(const HGhubSpeechStream *stream) {
    SherpaOnnxDestroyOnlineStream(stream);
}

char *hghub_asr_decode(const HGhubRecognizer *recognizer, const HGhubSpeechStream *stream,
                       const float *samples, int32_t count, int32_t sample_rate,
                       int32_t finished, int32_t *endpoint) {
    if (count > 0) SherpaOnnxOnlineStreamAcceptWaveform(stream, sample_rate, samples, count);
    if (finished) {
        static const float silence[8000] = {0};
        for (int32_t remaining = sample_rate / 2; remaining > 0;) {
            int32_t size = remaining > 8000 ? 8000 : remaining;
            SherpaOnnxOnlineStreamAcceptWaveform(stream, sample_rate, silence, size);
            remaining -= size;
        }
        SherpaOnnxOnlineStreamInputFinished(stream);
    }
    while (SherpaOnnxIsOnlineStreamReady(recognizer, stream)) {
        SherpaOnnxDecodeOnlineStream(recognizer, stream);
    }
    *endpoint = SherpaOnnxOnlineStreamIsEndpoint(recognizer, stream);
    const SherpaOnnxOnlineRecognizerResult *result = SherpaOnnxGetOnlineStreamResult(recognizer, stream);
    if (!result) return NULL;
    char *text = strdup(result->text);
    SherpaOnnxDestroyOnlineRecognizerResult(result);
    return text;
}
