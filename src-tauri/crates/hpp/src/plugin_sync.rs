use super::{distribution::SubscriptionPreview, ImportKind, IndexEntry, PluginManager};
use crate::{
    model,
    webdav::{Connection, WebDav},
    PluginError, Result,
};
use reqwest::header::HeaderValue;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Mutex,
    time::{Duration, Instant},
};

const CONFIG_VERSION: u32 = 1;
const PREVIEW_LIFETIME: Duration = Duration::from_secs(900);

#[derive(Clone, Copy, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum SyncMode {
    #[default]
    Merge,
    Overwrite,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Configuration {
    version: u32,
    plugins: BTreeMap<String, PluginPreference>,
    groups: BTreeMap<String, bool>,
    order: Vec<String>,
    subscriptions: Vec<SubscriptionPreference>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PluginPreference {
    enabled: bool,
    settings: BTreeMap<String, Value>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SubscriptionPreference {
    location: String,
    kind: ImportKind,
}

struct LocalConfiguration {
    configuration: Configuration,
    entries: BTreeMap<String, IndexEntry>,
    group_keys: BTreeMap<String, String>,
}

#[derive(Default)]
struct Changes {
    entries: BTreeMap<String, IndexEntry>,
    enabled: Vec<Value>,
    groups: BTreeMap<String, Value>,
    settings: Vec<Value>,
    subscriptions: Vec<SubscriptionPreview>,
    updated_subscriptions: Vec<String>,
    removed_subscriptions: Vec<String>,
    missing: Vec<String>,
    order: Option<Vec<String>>,
}

enum Operation {
    Upload {
        dav: WebDav,
        body: Vec<u8>,
        etag: Option<HeaderValue>,
    },
    Download {
        remote: Configuration,
        baseline: [u8; 32],
        mode: SyncMode,
    },
}

struct Pending {
    token: String,
    created: Instant,
    operation: Operation,
}

#[derive(Default)]
pub(super) struct PluginSync(Mutex<Option<Pending>>);

fn expired() -> PluginError {
    PluginError::invalid("同步预览已失效，请重新读取")
}

impl PluginSync {
    fn stage(&self, operation: Operation) -> String {
        let token = uuid::Uuid::new_v4().to_string();
        *self.0.lock().unwrap() = Some(Pending {
            token: token.clone(),
            created: Instant::now(),
            operation,
        });
        token
    }

    fn take(&self, token: &str) -> Result<Operation> {
        let mut pending = self.0.lock().unwrap();
        if pending.as_ref().is_none_or(|p| p.token != token) {
            return Err(expired());
        }
        let pending = pending.take().unwrap();
        if pending.created.elapsed() >= PREVIEW_LIFETIME {
            return Err(expired());
        }
        Ok(pending.operation)
    }

    fn discard(&self, token: &str) {
        let mut pending = self.0.lock().unwrap();
        if pending.as_ref().is_some_and(|p| p.token == token) {
            pending.take();
        }
    }
}

fn subscription_url(location: &str) -> Option<url::Url> {
    model::url(location, true, false).ok()?;
    let url = url::Url::parse(location).ok()?;
    (url.query().is_none() && url.fragment().is_none()).then_some(url)
}

fn syncable_type(definition: &Value) -> bool {
    matches!(
        definition["type"].as_str(),
        Some("switch" | "number" | "select")
    )
}

fn syncable_setting(definition: &Value, value: &Value) -> bool {
    syncable_type(definition) && model::validate_setting(definition, value).is_ok()
}

fn merge_order(destination: &[String], source: Vec<String>) -> Vec<String> {
    let source_ids: BTreeSet<_> = source.iter().map(String::as_str).collect();
    let mut prioritized = source.iter();
    let mut order: Vec<_> = destination
        .iter()
        .map(|id| {
            if source_ids.contains(id.as_str()) {
                prioritized.next().unwrap()
            } else {
                id
            }
        })
        .cloned()
        .collect();
    order.extend(prioritized.cloned());
    order
}

impl Configuration {
    fn parse(body: &[u8]) -> Result<Self> {
        let mut config: Self = serde_json::from_slice(body)
            .map_err(|_| PluginError::invalid("WebDAV 上的插件配置格式无效"))?;
        if config.version != CONFIG_VERSION {
            return Err(PluginError::new(
                "UNSUPPORTED",
                "WebDAV 插件配置版本不受支持",
            ));
        }
        if config.plugins.keys().any(|id| {
            id.is_empty()
                || id.len() > 64
                || !id
                    .bytes()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || b"._-".contains(&c))
        }) || config.groups.keys().any(|id| {
            id.len() != 64
                || !id
                    .bytes()
                    .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
        }) {
            return Err(PluginError::invalid("WebDAV 插件配置中的标识无效"));
        }
        let order: BTreeSet<_> = config.order.iter().collect();
        if order.len() != config.plugins.len()
            || order.len() != config.order.len()
            || !config.plugins.keys().all(|id| order.contains(id))
        {
            return Err(PluginError::invalid("WebDAV 插件配置中的顺序无效"));
        }
        let mut locations = BTreeSet::new();
        for subscription in &mut config.subscriptions {
            let url = subscription_url(&subscription.location)
                .ok_or_else(|| PluginError::invalid("WebDAV 插件配置包含不可同步的订阅地址"))?;
            subscription.location = url.to_string();
            if !locations.insert(subscription.location.clone()) {
                return Err(PluginError::invalid("WebDAV 插件配置包含重复的订阅地址"));
            }
        }
        Ok(config)
    }

    fn merge_from(&mut self, source: Configuration, entries: &BTreeMap<String, IndexEntry>) {
        // An installed plugin supplies the schema for settings already in the remote file.
        for (id, plugin) in &mut self.plugins {
            if let Some(entry) = entries.get(id) {
                plugin.settings.retain(|key, value| {
                    entry
                        .meta
                        .settings
                        .iter()
                        .find(|definition| definition["key"] == *key)
                        .is_none_or(|definition| syncable_setting(definition, value))
                });
            }
        }
        for (id, plugin) in source.plugins {
            match self.plugins.entry(id) {
                std::collections::btree_map::Entry::Occupied(mut existing) => {
                    let existing = existing.get_mut();
                    existing.enabled = plugin.enabled;
                    existing.settings.extend(plugin.settings);
                }
                std::collections::btree_map::Entry::Vacant(slot) => {
                    slot.insert(plugin);
                }
            }
        }
        self.groups.extend(source.groups);
        self.order = merge_order(&self.order, source.order);
        let subscriptions: BTreeMap<_, _> = self
            .subscriptions
            .drain(..)
            .chain(source.subscriptions)
            .map(|sub| (sub.location.clone(), sub))
            .collect();
        self.subscriptions = subscriptions.into_values().collect();
    }
}

impl LocalConfiguration {
    async fn capture(manager: &PluginManager, order: &[String]) -> Self {
        let entries = manager.index_entries().await;
        let mut plugins = BTreeMap::new();
        let mut groups = BTreeMap::new();
        let mut group_keys = BTreeMap::new();
        let mut legacy_tvbox_lists = BTreeSet::new();
        for (id, entry) in &entries {
            if let Some((kind, address)) = entry.group_key() {
                // Match the same imported list without serializing its address or local path.
                let key = format!("{:x}", Sha256::digest(format!("{kind}\0{address}")));
                groups.insert(key.clone(), !entry.group_disabled);
                group_keys.insert(id.clone(), key);
                if kind == "tvbox" {
                    legacy_tvbox_lists.insert(address);
                }
            }
            let settings = entry
                .meta
                .settings
                .iter()
                .filter_map(|definition| {
                    let key = definition["key"].as_str().unwrap();
                    let value = entry.settings.get(key)?;
                    syncable_setting(definition, value).then(|| (key.into(), value.clone()))
                })
                .collect();
            plugins.insert(
                id.clone(),
                PluginPreference {
                    enabled: entry.enabled,
                    settings,
                },
            );
        }
        let subscriptions = manager
            .update_state()
            .subscriptions
            .into_iter()
            .filter_map(|subscription| {
                let location = subscription_url(&subscription.location)?.to_string();
                let kind = subscription.kind.unwrap_or_else(|| {
                    if legacy_tvbox_lists.contains(&location) {
                        ImportKind::TvBox
                    } else {
                        ImportKind::Hpp
                    }
                });
                Some(SubscriptionPreference { location, kind })
            })
            .collect();
        // The host's default order is the installed index order, followed only when not customized.
        let mut seen = BTreeSet::new();
        let order = order
            .iter()
            .filter(|id| entries.contains_key(*id))
            .chain(entries.keys())
            .filter(|id| seen.insert(*id))
            .cloned()
            .collect();
        Self {
            configuration: Configuration {
                version: CONFIG_VERSION,
                plugins,
                groups,
                order,
                subscriptions,
            },
            entries,
            group_keys,
        }
    }

    fn fingerprint(&self) -> [u8; 32] {
        // A plugin update can change a setting's options or default without changing stored values.
        let definitions: Vec<_> = self
            .entries
            .values()
            .map(|entry| {
                let group_name = entry
                    .origin
                    .as_ref()
                    .and_then(|origin| origin.manifest_name.as_deref());
                (&entry.meta.name, &entry.meta.settings, group_name)
            })
            .collect();
        let state =
            serde_json::to_vec(&(&self.configuration, &self.group_keys, definitions)).unwrap();
        Sha256::digest(state).into()
    }

    fn changes(&self, remote: &Configuration, stored_order: &[String], mode: SyncMode) -> Changes {
        let mut changes = Changes::default();
        for (id, current) in &self.entries {
            let mut entry = current.clone();
            if let Some((key, enabled)) = self
                .group_keys
                .get(id)
                .and_then(|key| remote.groups.get(key).map(|enabled| (key, *enabled)))
            {
                if enabled == current.group_disabled {
                    entry.group_disabled = !enabled;
                    changes.groups.entry(key.clone()).or_insert_with(|| {
                        let name = current
                            .origin
                            .as_ref()
                            .and_then(|origin| origin.manifest_name.as_deref())
                            .filter(|name| !name.is_empty())
                            .unwrap_or(&current.meta.name);
                        json!({"name": name, "enabled": enabled})
                    });
                }
            }
            if let Some(preference) = remote.plugins.get(id) {
                let name = &current.meta.name;
                if current.enabled != preference.enabled {
                    entry.enabled = preference.enabled;
                    changes
                        .enabled
                        .push(json!({"id": id, "name": name, "enabled": entry.enabled}));
                }
                let mut count = 0;
                for definition in &current.meta.settings {
                    let key = definition["key"].as_str().unwrap();
                    match preference.settings.get(key) {
                        Some(value)
                            if syncable_setting(definition, value)
                                && Some(value) != current.settings.get(key) =>
                        {
                            entry.settings.insert(key.into(), value.clone());
                            count += 1;
                        }
                        None if mode == SyncMode::Overwrite && syncable_type(definition) => {
                            if entry.settings.remove(key).is_some() {
                                count += 1;
                            }
                        }
                        _ => {}
                    }
                }
                if count > 0 {
                    changes
                        .settings
                        .push(json!({"id": id, "name": name, "count": count}));
                }
            }
            if entry.enabled != current.enabled
                || entry.group_disabled != current.group_disabled
                || entry.settings != current.settings
            {
                changes.entries.insert(id.clone(), entry);
            }
        }
        changes.missing = remote
            .plugins
            .keys()
            .filter(|id| !self.entries.contains_key(*id))
            .cloned()
            .collect();
        let existing: BTreeMap<_, _> = self
            .configuration
            .subscriptions
            .iter()
            .map(|sub| (sub.location.as_str(), sub.kind))
            .collect();
        for sub in &remote.subscriptions {
            match existing.get(sub.location.as_str()) {
                Some(kind) if *kind == sub.kind => continue,
                Some(_) => changes.updated_subscriptions.push(sub.location.clone()),
                None => {}
            }
            // Already canonical and checked by Configuration::parse.
            let url = url::Url::parse(&sub.location).unwrap();
            changes.subscriptions.push(SubscriptionPreview {
                location: sub.location.clone(),
                kind: sub.kind,
                name: url.host_str().unwrap().into(),
                description: String::new(),
            });
        }
        if mode == SyncMode::Overwrite {
            let incoming: BTreeSet<_> = remote
                .subscriptions
                .iter()
                .map(|sub| sub.location.as_str())
                .collect();
            changes.removed_subscriptions = existing
                .keys()
                .filter(|location| !incoming.contains(*location))
                .map(|location| (*location).to_owned())
                .collect();
        }

        // Reorder the matching plugins in their current slots. Keep local-only plugins in place.
        let matching = remote
            .order
            .iter()
            .filter(|id| self.entries.contains_key(*id))
            .cloned()
            .collect();
        let mut order = merge_order(&self.configuration.order, matching);
        if order != self.configuration.order {
            order.extend(
                stored_order
                    .iter()
                    .filter(|id| !self.entries.contains_key(*id))
                    .cloned(),
            );
            changes.order = Some(order);
        }
        changes
    }
}

impl PluginManager {
    pub(crate) async fn sync_operation(&self, action: &str, params: &Value) -> Result<Value> {
        let connection = || {
            let connection: Connection = serde_json::from_value(params.clone())
                .map_err(|_| PluginError::invalid("请输入有效的 WebDAV 连接设置"))?;
            WebDav::new(connection)
        };
        let order = || {
            serde_json::from_value::<Vec<String>>(params["order"].clone())
                .map_err(|_| PluginError::invalid("插件顺序无效"))
        };
        let mode = || {
            params
                .get("mode")
                .map(|value| {
                    serde_json::from_value::<SyncMode>(value.clone())
                        .map_err(|_| PluginError::invalid("请选择合并或覆盖"))
                })
                .transpose()
                .map(|mode| mode.unwrap_or_default())
        };
        let token = || params["token"].as_str().ok_or_else(expired);
        match action {
            "test" => {
                connection()?
                    .test(params["createDirectory"].as_bool().unwrap_or(false))
                    .await?
            }
            "upload.prepare" => {
                let dav = connection()?;
                let order = order()?;
                let mode = mode()?;
                let file = dav.read().await?;
                let exists = file.is_some();
                let (etag, remote) = match file {
                    Some(file) => {
                        let etag = file.etag.ok_or_else(|| {
                            PluginError::new("WEBDAV_ETAG", "服务器未提供可用于安全覆盖的文件版本")
                        })?;
                        let remote = if mode == SyncMode::Merge {
                            Some(Configuration::parse(&file.body).map_err(|err| {
                                PluginError::new(
                                    &err.code,
                                    format!("{}。可选择覆盖来替换远端文件", err.message),
                                )
                            })?)
                        } else {
                            None
                        };
                        (Some(etag), remote)
                    }
                    None => (None, None),
                };
                let _mutation = self.mutation.lock().await;
                let local = LocalConfiguration::capture(self, &order).await;
                let (configuration, added_groups, kept_groups) = match remote {
                    Some(mut remote) => {
                        let added = local
                            .configuration
                            .groups
                            .keys()
                            .filter(|key| !remote.groups.contains_key(*key))
                            .count();
                        let kept = remote
                            .groups
                            .keys()
                            .filter(|key| !local.configuration.groups.contains_key(*key))
                            .count();
                        remote.merge_from(local.configuration, &local.entries);
                        (remote, added, kept)
                    }
                    None => (local.configuration, 0, 0),
                };
                let body = serde_json::to_vec_pretty(&configuration)
                    .map_err(|_| PluginError::internal("无法生成插件配置"))?;
                let token = self.sync.stage(Operation::Upload { dav, body, etag });
                return Ok(
                    json!({"token": token, "exists": exists, "addedGroups": added_groups, "keptGroups": kept_groups}),
                );
            }
            "upload" => {
                let Operation::Upload { dav, body, etag } = self.sync.take(token()?)? else {
                    return Err(expired());
                };
                dav.write(body, etag.as_ref()).await?;
            }
            "download" => {
                let dav = connection()?;
                let order = order()?;
                let mode = mode()?;
                let file = dav.read().await?.ok_or_else(|| {
                    PluginError::new("NOT_FOUND", "此 WebDAV 目录还没有 HGhub 插件配置")
                })?;
                let remote = Configuration::parse(&file.body)?;
                let _mutation = self.mutation.lock().await;
                let local = LocalConfiguration::capture(self, &order).await;
                let changes = local.changes(&remote, &order, mode);
                let token = self.sync.stage(Operation::Download {
                    remote,
                    baseline: local.fingerprint(),
                    mode,
                });
                return Ok(json!({
                    "token": token, "enabled": changes.enabled, "groups": changes.groups.into_values().collect::<Vec<_>>(),
                    "settings": changes.settings,
                    "subscriptions": changes.subscriptions.into_iter().filter(|sub| !changes.updated_subscriptions.contains(&sub.location)).map(|sub| sub.location).collect::<Vec<_>>(),
                    "updatedSubscriptions": changes.updated_subscriptions,
                    "removedSubscriptions": changes.removed_subscriptions,
                    "missing": changes.missing, "orderChanged": changes.order.is_some(),
                }));
            }
            "apply" => {
                let order = order()?;
                let Operation::Download {
                    remote,
                    baseline,
                    mode,
                } = self.sync.take(token()?)?
                else {
                    return Err(expired());
                };
                let _playback = self.playback_gate.write().await;
                let _mutation = self.mutation.lock().await;
                let local = LocalConfiguration::capture(self, &order).await;
                if local.fingerprint() != baseline {
                    return Err(PluginError::invalid("本机插件配置已变化，请重新拉取预览"));
                }
                let changes = local.changes(&remote, &order, mode);
                self.commit_entries_with(changes.entries, |entries| {
                    self.updater.commit_sync_subscriptions(
                        changes.subscriptions,
                        &changes.removed_subscriptions,
                        || {
                            if entries.is_empty() {
                                Ok(())
                            } else {
                                self.save_index(entries)
                            }
                        },
                    )
                })
                .await?;
                return Ok(match changes.order {
                    Some(order) => json!({"order": order}),
                    None => json!({}),
                });
            }
            "discard" => self.sync.discard(token()?),
            _ => return Err(PluginError::new("UNSUPPORTED", "未知插件同步操作")),
        }
        Ok(Value::Null)
    }
}
