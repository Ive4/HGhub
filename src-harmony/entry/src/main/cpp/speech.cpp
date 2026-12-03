#include <napi/native_api.h>
#include <rawfile/raw_file_manager.h>

#include "RemoteAsr.h"

#include <cstdlib>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

namespace {
constexpr int32_t kSampleRate = 16000;

struct Model {
    std::unique_ptr<NativeResourceManager, decltype(&OH_ResourceManager_ReleaseNativeResourceManager)>
        resources{nullptr, OH_ResourceManager_ReleaseNativeResourceManager};
    std::string path{"remote-speech-streaming"};
    std::unique_ptr<const HGhubRecognizer, decltype(&hghub_asr_destroy)>
        recognizer{nullptr, hghub_asr_destroy};
    std::mutex mutex;
};

struct Stream {
    std::unique_ptr<const HGhubSpeechStream, decltype(&hghub_asr_close_stream)>
        handle{nullptr, hghub_asr_close_stream};
};

struct Transcription {
    napi_async_work work{};
    napi_deferred reply{};
    std::shared_ptr<Model> model;
    std::shared_ptr<Stream> stream;
    std::vector<float> samples;
    bool finished = false;
    int32_t endpoint = 0;
    bool ok = false;
    std::unique_ptr<char, decltype(&std::free)> text{nullptr, std::free};
};

template<class T>
napi_value Wrap(napi_env env, std::shared_ptr<T> data) {
    auto pointer = std::make_unique<std::shared_ptr<T>>(std::move(data));
    napi_value value;
    if (napi_create_object(env, &value) != napi_ok ||
        napi_wrap(env, value, pointer.get(), [](napi_env, void *raw, void *) {
            delete static_cast<std::shared_ptr<T> *>(raw);
        }, nullptr, nullptr) != napi_ok) {
        napi_throw_error(env, nullptr, "无法创建语音会话。");
        return nullptr;
    }
    pointer.release();
    return value;
}

template<class T>
std::shared_ptr<T> Unwrap(napi_env env, napi_value value) {
    void *data = nullptr;
    if (napi_unwrap(env, value, &data) != napi_ok || !data) return {};
    return *static_cast<std::shared_ptr<T> *>(data);
}

void Decode(napi_env, void *data) {
    auto &request = *static_cast<Transcription *>(data);
    auto &model = *request.model;
    const std::lock_guard<std::mutex> lock(model.mutex);
    if (!model.recognizer) {
        model.recognizer.reset(hghub_asr_create(model.path.c_str(), model.resources.get()));
    }
    if (!model.recognizer) return;
    if (request.stream) {
        auto &handle = request.stream->handle;
        if (!handle) handle.reset(hghub_asr_stream(model.recognizer.get()));
        if (!handle) return;
        request.text.reset(hghub_asr_decode(model.recognizer.get(), handle.get(),
            request.samples.data(), static_cast<int32_t>(request.samples.size()), kSampleRate,
            request.finished, &request.endpoint));
        if (request.finished) handle.reset();
    }
    request.ok = !request.stream || static_cast<bool>(request.text);
}

void Complete(napi_env env, napi_status status, void *data) {
    std::unique_ptr<Transcription> request(static_cast<Transcription *>(data));
    napi_value value;
    if (status == napi_ok && request->ok) {
        napi_value text, endpoint;
        napi_create_object(env, &value);
        napi_create_string_utf8(env, request->text ? request->text.get() : "", NAPI_AUTO_LENGTH, &text);
        napi_get_boolean(env, request->endpoint != 0, &endpoint);
        napi_set_named_property(env, value, "text", text);
        napi_set_named_property(env, value, "endpoint", endpoint);
        napi_resolve_deferred(env, request->reply, value);
    } else {
        napi_create_string_utf8(env, "离线语音模型加载失败。", NAPI_AUTO_LENGTH, &value);
        napi_reject_deferred(env, request->reply, value);
    }
    napi_delete_async_work(env, request->work);
}
}

napi_value OpenSpeechModel(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value args[2];
    char model_path[4096];
    size_t path_length = 0;
    if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc != 2 ||
        napi_get_value_string_utf8(env, args[1], model_path, sizeof(model_path), &path_length) != napi_ok ||
        path_length == sizeof(model_path) - 1) {
        napi_throw_type_error(env, nullptr, "离线语音模型路径无效。");
        return nullptr;
    }
    auto model = std::make_shared<Model>();
    if (path_length > 0) {
        model->path.assign(model_path, path_length);
    } else {
        model->resources.reset(OH_ResourceManager_InitNativeResourceManager(env, args[0]));
        if (!model->resources) {
            napi_throw_error(env, nullptr, "无法打开离线语音资源。");
            return nullptr;
        }
    }
    return Wrap(env, std::move(model));
}

napi_value OpenSpeechStream(napi_env env, napi_callback_info) {
    return Wrap(env, std::make_shared<Stream>());
}

napi_value Transcribe(napi_env env, napi_callback_info info) {
    size_t argc = 4;
    napi_value args[4];
    void *buffer = nullptr;
    size_t size = 0;
    napi_valuetype stream_type;
    auto request = std::make_unique<Transcription>();
    if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc != 4 ||
        !(request->model = Unwrap<Model>(env, args[0])) ||
        napi_typeof(env, args[1], &stream_type) != napi_ok ||
        (stream_type != napi_undefined && !(request->stream = Unwrap<Stream>(env, args[1]))) ||
        napi_get_arraybuffer_info(env, args[2], &buffer, &size) != napi_ok ||
        size % 2 != 0 || size > kSampleRate * 15 * 2 ||
        napi_get_value_bool(env, args[3], &request->finished) != napi_ok) {
        napi_throw_type_error(env, nullptr, "录音格式无效。");
        return nullptr;
    }

    const auto *pcm = static_cast<const uint8_t *>(buffer);
    request->samples.resize(size / 2);
    for (size_t i = 0; i < request->samples.size(); ++i) {
        const int16_t sample = static_cast<int16_t>(pcm[2 * i] | (pcm[2 * i + 1] << 8));
        request->samples[i] = sample / 32768.0f;
    }

    napi_value promise;
    napi_value name;
    napi_create_promise(env, &request->reply, &promise);
    napi_create_string_utf8(env, "HGhubSpeech", NAPI_AUTO_LENGTH, &name);
    if (napi_create_async_work(env, nullptr, name, Decode, Complete, request.get(), &request->work) != napi_ok ||
        napi_queue_async_work(env, request->work) != napi_ok) {
        if (request->work) napi_delete_async_work(env, request->work);
        napi_throw_error(env, nullptr, "无法启动离线语音识别。");
        return nullptr;
    }
    request.release();
    return promise;
}
