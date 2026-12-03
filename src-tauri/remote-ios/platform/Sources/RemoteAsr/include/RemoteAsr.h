#ifndef HGHUB_REMOTE_ASR_H
#define HGHUB_REMOTE_ASR_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct SherpaOnnxOnlineRecognizer HGhubRecognizer;
typedef struct SherpaOnnxOnlineStream HGhubSpeechStream;

const HGhubRecognizer *hghub_asr_create(const char *model_dir, void *resource_manager);
void hghub_asr_destroy(const HGhubRecognizer *recognizer);
const HGhubSpeechStream *hghub_asr_stream(const HGhubRecognizer *recognizer);
void hghub_asr_close_stream(const HGhubSpeechStream *stream);
char *hghub_asr_decode(const HGhubRecognizer *recognizer, const HGhubSpeechStream *stream,
                       const float *samples, int32_t count, int32_t sample_rate,
                       int32_t finished, int32_t *endpoint);

#ifdef __cplusplus
}
#endif

#endif
