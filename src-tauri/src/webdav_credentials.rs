use hghub_hpp::{PluginError, Result};
use keyring_core::{api::CredentialStoreApi, Entry, Error};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[cfg(target_os = "android")]
use android_native_keyring_store::Store;
#[cfg(target_os = "macos")]
use apple_native_keyring_store::keychain::Store;
#[cfg(target_os = "ios")]
use apple_native_keyring_store::protected::Store;
#[cfg(target_os = "windows")]
use windows_native_keyring_store::Store;
#[cfg(target_os = "linux")]
use zbus_secret_service_keyring_store::Store;

const SERVICE: &str = "com.freelove.player";
const ACCOUNT: &str = "webdav";

#[derive(Deserialize, Serialize)]
struct Connection {
    url: String,
    #[serde(default)]
    username: String,
    #[serde(default)]
    password: String,
}

fn entry(account: &str) -> keyring_core::Result<Entry> {
    #[cfg(target_os = "windows")]
    let modifiers = std::collections::HashMap::from([("persistence", "local")]);
    #[cfg(target_os = "windows")]
    let modifiers = Some(&modifiers);
    #[cfg(not(target_os = "windows"))]
    let modifiers = None;
    Store::new()?.build(SERVICE, account, modifiers)
}

fn storage_error() -> PluginError {
    PluginError::new("WEBDAV_CREDENTIALS", "无法访问系统保存的 WebDAV 连接")
}

fn read(account: &str) -> Result<Value> {
    match entry(account).and_then(|entry| entry.get_password()) {
        Ok(record) => {
            let connection: Connection =
                serde_json::from_str(&record).map_err(|_| storage_error())?;
            Ok(json!(connection))
        }
        Err(Error::NoEntry) => Ok(Value::Null),
        Err(_) => Err(storage_error()),
    }
}

fn write(account: &str, params: Value) -> Result<()> {
    let mut connection: Connection = serde_json::from_value(params).map_err(|_| storage_error())?;
    connection.url = connection.url.trim().to_owned();
    let record = serde_json::to_string(&connection).map_err(|_| storage_error())?;
    entry(account)
        .and_then(|entry| entry.set_password(&record))
        .map_err(|_| storage_error())
}

pub(crate) fn load() -> Result<Value> {
    read(ACCOUNT)
}

pub(crate) fn save(params: Value) -> Result<()> {
    write(ACCOUNT, params)
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::*;

    #[test]
    fn restores_the_saved_webdav_connection_from_windows_credentials() {
        let account = format!("webdav-test-{}", uuid::Uuid::new_v4());
        assert_eq!(read(&account).unwrap(), Value::Null);
        let connection = json!({
            "url": "https://example.test/dav/",
            "username": "test-account",
            "password": "test-only"
        });
        write(&account, connection.clone()).unwrap();
        let restored = read(&account);
        entry(&account).unwrap().delete_credential().unwrap();
        assert_eq!(restored.unwrap(), connection);
    }
}
