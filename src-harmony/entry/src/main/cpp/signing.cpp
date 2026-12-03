#include <huks/native_huks_api.h>
#include <huks/native_huks_param.h>

#include <cstdint>

namespace {
class Parameters {
public:
    ~Parameters() { OH_Huks_FreeParamSet(&set); }

    int32_t Build(const OH_Huks_Param *values, uint32_t count) {
        auto result = OH_Huks_InitParamSet(&set);
        if (result.errorCode == OH_HUKS_SUCCESS) result = OH_Huks_AddParams(set, values, count);
        if (result.errorCode == OH_HUKS_SUCCESS) result = OH_Huks_BuildParamSet(&set);
        return result.errorCode;
    }

    OH_Huks_ParamSet *set = nullptr;
};

OH_Huks_Param UInt(uint32_t tag, uint32_t value) {
    OH_Huks_Param param{};
    param.tag = tag;
    param.uint32Param = value;
    return param;
}
} // namespace

extern "C" int32_t hghub_huks_sign(const uint8_t *payload, uint32_t payloadSize,
    uint8_t *key, uint32_t *keySize, uint8_t *signature, uint32_t *signatureSize) {
    uint8_t keyName[] = "hghub.remote.installation.p256";
    OH_Huks_Blob alias{sizeof(keyName) - 1, keyName};
    const OH_Huks_Param tags[] = {
        UInt(OH_HUKS_TAG_ALGORITHM, OH_HUKS_ALG_ECC),
        UInt(OH_HUKS_TAG_KEY_SIZE, OH_HUKS_ECC_KEY_SIZE_256),
        UInt(OH_HUKS_TAG_PURPOSE, OH_HUKS_KEY_PURPOSE_SIGN),
        UInt(OH_HUKS_TAG_DIGEST, OH_HUKS_DIGEST_SHA256),
    };
    Parameters params;
    const int32_t status = params.Build(tags, sizeof(tags) / sizeof(tags[0]));
    if (status != OH_HUKS_SUCCESS) return status;
    auto result = OH_Huks_IsKeyItemExist(&alias, params.set);
    if (result.errorCode == OH_HUKS_ERR_CODE_ITEM_NOT_EXIST) {
        result = OH_Huks_GenerateKeyItem(&alias, params.set, nullptr);
    }
    if (result.errorCode != OH_HUKS_SUCCESS) return result.errorCode;

    OH_Huks_Blob publicKey{*keySize, key};
    result = OH_Huks_ExportPublicKeyItem(&alias, params.set, &publicKey);
    if (result.errorCode != OH_HUKS_SUCCESS) return result.errorCode;
    uint8_t handleData[sizeof(uint64_t)]{};
    OH_Huks_Blob handle{sizeof(handleData), handleData};
    result = OH_Huks_InitSession(&alias, params.set, &handle, nullptr);
    if (result.errorCode != OH_HUKS_SUCCESS) return result.errorCode;

    OH_Huks_Blob input{payloadSize, const_cast<uint8_t *>(payload)};
    OH_Huks_Blob output{*signatureSize, signature};
    result = OH_Huks_FinishSession(&handle, params.set, &input, &output);
    if (result.errorCode != OH_HUKS_SUCCESS) {
        OH_Huks_AbortSession(&handle, params.set);
        return result.errorCode;
    }
    *keySize = publicKey.size;
    *signatureSize = output.size;
    return OH_HUKS_SUCCESS;
}
