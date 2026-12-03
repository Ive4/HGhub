use crate::{model, network_policy, PluginError, Result};
use base64::{prelude::BASE64_STANDARD_NO_PAD, Engine};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use url::Url;

pub(crate) const KIND: &str = "kazumi";
pub(crate) const LABEL: &str = "Kazumi 规则";
pub(crate) const PASTED: &str = "粘贴的 Kazumi 规则";

pub(crate) fn is_paste(location: &str) -> bool {
    let location = location
        .trim_start()
        .trim_start_matches('\u{feff}')
        .trim_start();
    location.starts_with(['{', '['])
        || location
            .split_once(':')
            .is_some_and(|(scheme, _)| scheme.eq_ignore_ascii_case(KIND))
}

pub(crate) fn entries(text: &str) -> Result<Vec<Value>> {
    let text = text.trim().trim_start_matches('\u{feff}').trim_start();
    let decoded;
    let json_text = if let Some((_, payload)) = text
        .split_once(':')
        .filter(|(scheme, _)| scheme.eq_ignore_ascii_case(KIND))
    {
        let payload = payload.strip_prefix("//").unwrap_or(payload);
        let encoded = format!("rule={}", payload.replace('+', "%2B"));
        let mut params = url::form_urlencoded::parse(encoded.as_bytes());
        let payload = params.next().unwrap().1;
        if params.next().is_some() {
            return Err(PluginError::invalid("Kazumi 分享链接格式无效"));
        }
        let payload: String = payload
            .chars()
            .filter(|c| !c.is_whitespace())
            .map(|c| match c {
                '-' => '+',
                '_' => '/',
                c => c,
            })
            .collect();
        let bytes = BASE64_STANDARD_NO_PAD
            .decode(payload.trim_end_matches('='))
            .map_err(|_| PluginError::invalid("Kazumi 分享链接不是有效的 Base64"))?;
        decoded = String::from_utf8(bytes)
            .map_err(|_| PluginError::invalid("Kazumi 分享链接必须包含 UTF-8 JSON"))?;
        decoded.as_str()
    } else {
        text
    };
    let value: Value = serde_json::from_str(json_text)
        .map_err(|e| PluginError::invalid(format!("Kazumi 规则 JSON 无效：{e}")))?;
    match value {
        Value::Array(entries) => Ok(entries),
        Value::Object(_) => Ok(vec![value]),
        _ => Err(PluginError::invalid("Kazumi 规则需要 JSON 对象或数组")),
    }
}

pub(crate) fn source_id(location: &str, name: &str) -> String {
    let url = url::Url::parse(location).ok().and_then(|mut url| {
        if matches!(url.scheme(), "http" | "https") {
            url.set_fragment(None);
            Some(url)
        } else {
            None
        }
    });
    let address = url.as_ref().map_or(location, url::Url::as_str);
    let hash = Sha256::digest(format!("{address}\0{}", name.to_lowercase()));
    format!("kazumi.{hash:x}")[..64].to_owned()
}

pub(crate) fn identity(entry: &Value) -> Result<(&str, String)> {
    let name = entry["name"]
        .as_str()
        .map(str::trim)
        .filter(|name| {
            !name.is_empty() && name.chars().count() <= 60 && !name.chars().any(char::is_control)
        })
        .ok_or_else(|| PluginError::invalid("Kazumi 规则缺少有效的 name"))?;
    let mut version = match &entry["version"] {
        Value::String(version) => version.to_owned(),
        Value::Number(version) => version.to_string(),
        _ => return Err(PluginError::invalid("Kazumi 规则缺少有效的 version")),
    };
    for _ in version.split('.').count()..3 {
        version.push_str(".0");
    }
    model::version(&version)?;
    Ok((name, version))
}

pub(crate) fn index_file(name: &str) -> Result<String> {
    if name.starts_with('.')
        || name
            .chars()
            .any(|c| c.is_whitespace() || "/\\%?#:*\"<>|".contains(c))
    {
        return Err(PluginError::invalid(
            "Kazumi 索引条目名称不能用作规则文件名",
        ));
    }
    Ok(format!("./{name}.json"))
}

pub(crate) fn validate(rule: &mut Value) -> Result<()> {
    let level = match &rule["api"] {
        Value::Null => Some(1),
        Value::Number(level) => level.as_u64(),
        Value::String(level) => level.parse().ok(),
        _ => None,
    }
    .filter(|level| *level > 0)
    .ok_or_else(|| PluginError::invalid("Kazumi 规则 api 版本无效"))?;
    if level > 9 {
        return Err(PluginError::new(
            "UNSUPPORTED",
            format!("当前版本不支持 Kazumi API {level}"),
        ));
    }
    let base =
        network_policy::parse_target_with_mode(rule["baseURL"].as_str().unwrap_or_default(), false)
            .map_err(|_| PluginError::invalid("Kazumi 规则需要有效的 HTTP(S) baseURL"))?;
    for (mode_key, config_key, required) in [
        (
            "searchMode",
            "searchApiConfig",
            &["searchURL", "searchList", "searchName", "searchResult"][..],
        ),
        ("chapterMode", "chapterApiConfig", &["chapterResult"][..]),
    ] {
        match &rule[mode_key] {
            Value::Null => rule[mode_key] = json!("xpath"),
            Value::String(mode) if matches!(mode.as_str(), "xpath" | "api") => {}
            _ => return Err(PluginError::invalid(format!("Kazumi {mode_key} 无效"))),
        }
        if rule[mode_key] == "api" {
            if !rule[config_key]["request"]["url"]
                .as_str()
                .is_some_and(|url| !url.trim().is_empty())
            {
                return Err(PluginError::invalid(format!(
                    "Kazumi {config_key} 缺少请求地址"
                )));
            }
        } else if let Some(field) = required.iter().find(|field| {
            !rule[**field]
                .as_str()
                .is_some_and(|value| !value.trim().is_empty())
        }) {
            return Err(PluginError::invalid(format!(
                "Kazumi XPath 规则缺少 {field}"
            )));
        }
    }
    if let Some(catalog) = rule.get("hghubCatalog") {
        validate_catalog(catalog, &base)?;
    }
    Ok(())
}

fn validate_catalog(catalog: &Value, base: &Url) -> Result<()> {
    let api = match catalog["mode"].as_str() {
        Some("xpath") => false,
        Some("api") => true,
        _ => {
            return Err(PluginError::invalid(
                "Kazumi hghubCatalog.mode 必须是 xpath 或 api",
            ))
        }
    };
    let nonempty = |value: &Value| value.as_str().is_some_and(|value| !value.trim().is_empty());
    for field in ["listPath", "namePath", "sourcePath"] {
        if !nonempty(&catalog[field]) {
            return Err(PluginError::invalid(format!(
                "Kazumi hghubCatalog 缺少 {field}"
            )));
        }
    }
    let optional = if api {
        &["coverPath", "totalPath"][..]
    } else {
        &["coverPath", "coverAttribute", "nextPath"][..]
    };
    for field in optional {
        if catalog.get(*field).is_some_and(|value| !nonempty(value)) {
            return Err(PluginError::invalid(format!(
                "Kazumi hghubCatalog.{field} 必须为非空文本"
            )));
        }
    }
    let categories = catalog["categories"]
        .as_array()
        .filter(|items| (1..=100).contains(&items.len()))
        .ok_or_else(|| PluginError::invalid("Kazumi hghubCatalog 需要 1–100 个分类"))?;
    let paged_api = api && catalog.get("totalPath").is_some();
    let mut ids = HashSet::new();
    for category in categories {
        let id = category["id"]
            .as_str()
            .filter(|id| {
                !id.trim().is_empty() && id.len() <= 256 && !id.chars().any(char::is_control)
            })
            .ok_or_else(|| PluginError::invalid("Kazumi 目录分类需要有效的 id"))?;
        if !ids.insert(id) {
            return Err(PluginError::invalid("Kazumi 目录分类的 id 不能重复"));
        }
        if !nonempty(&category["label"]) {
            return Err(PluginError::invalid(format!(
                "Kazumi 目录分类 {id} 缺少 label"
            )));
        }
        let target = category["url"]
            .as_str()
            .map(str::trim)
            .filter(|url| !url.is_empty() && !url.chars().any(char::is_control))
            .ok_or_else(|| PluginError::invalid(format!("Kazumi 目录分类 {id} 缺少有效的 url")))?;
        let address = base.join(target).ok().filter(|url| {
            url.as_str().len() <= 8192
                && network_policy::parse_target_with_mode(url.as_str(), false).is_ok()
        });
        if address.is_none() {
            return Err(PluginError::invalid(format!(
                "Kazumi 目录分类 {id} 需要 HTTP(S) 地址"
            )));
        }
        if paged_api && !(target.contains("@offset") && target.contains("@limit")) {
            return Err(PluginError::invalid(format!(
                "Kazumi 目录分类 {id} 的分页地址需要 @offset 和 @limit"
            )));
        }
    }
    Ok(())
}

pub(crate) fn code(rule: &Value, id: &str, name: &str, version: &str) -> String {
    let meta = json!({
        "id": id, "name": name, "version": version, "protocol": 1,
        "description": LABEL, "author": rule["author"].as_str().unwrap_or_default(),
        "allowInsecureHttp": true,
    });
    let config = json!(rule.to_string());
    format!(
        "export const meta = {meta};\nconst rule = JSON.parse({config});\n{}\n{}\n{}",
        include_str!("xpath.js"),
        include_str!("kazumi.js"),
        include_str!("kazumi_media.js")
    )
}

pub(crate) fn from_code(code: &str) -> Result<Value> {
    code.lines()
        .nth(1)
        .and_then(|line| line.strip_prefix("const rule = JSON.parse("))
        .and_then(|line| line.strip_suffix(");"))
        .and_then(|line| serde_json::from_str::<String>(line).ok())
        .and_then(|value| serde_json::from_str(&value).ok())
        .ok_or_else(|| PluginError::invalid("本地 Kazumi 规则损坏，请重新导入"))
}
