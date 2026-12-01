use super::{IndexEntry, PluginManager};
use crate::{store, PluginError, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{path::Path, time::Duration};

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum State {
    Available,
    Review,
    Unavailable,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceCheck {
    state: State,
    checked_at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceCheckUpdate {
    revision: String,
    check: SourceCheck,
}

#[derive(Deserialize, Serialize)]
struct Record {
    fingerprint: String,
    check: SourceCheck,
}

const FILE: &str = "source-check.json";

pub(super) struct SavedCheck {
    code_hash: [u8; 32],
    record: Option<Record>,
}

impl SavedCheck {
    pub(super) fn open(dir: &Path, code: &str) -> Self {
        Self {
            code_hash: Sha256::digest(code.as_bytes()).into(),
            record: std::fs::read(dir.join(FILE))
                .ok()
                .and_then(|bytes| serde_json::from_slice(&bytes).ok()),
        }
    }

    fn fingerprint(&self, entry: &IndexEntry) -> String {
        let config = json!([entry.settings, entry.endpoint]).to_string();
        format!(
            "{:x}",
            Sha256::new()
                .chain_update(self.code_hash)
                .chain_update(config)
                .finalize()
        )
    }

    pub(super) fn current(&self, entry: &IndexEntry) -> Option<SourceCheck> {
        self.record
            .as_ref()
            .filter(|record| record.fingerprint == self.fingerprint(entry))
            .map(|record| record.check.clone())
    }

    fn save(&mut self, dir: &Path, fingerprint: String, check: SourceCheck) -> Result<()> {
        let record = Record { fingerprint, check };
        let bytes = serde_json::to_vec(&record)
            .map_err(|_| PluginError::internal("无法保存来源检测结果"))?;
        store::atomic_write(&dir.join(FILE), &bytes)?;
        self.record = Some(record);
        Ok(())
    }
}

fn has_items(page: &Value) -> bool {
    page["items"]
        .as_array()
        .is_some_and(|items| !items.is_empty())
}

fn definitive(error: &PluginError) -> bool {
    error.code == "UPSTREAM_CHANGED"
        || (error.code == "UPSTREAM_ERROR"
            && error
                .details
                .as_ref()
                .and_then(|details| details["status"].as_u64())
                == Some(410))
}

fn evaluate(samples: Vec<Result<bool>>) -> Result<SourceCheck> {
    let (state, reason) = if samples.iter().any(|sample| matches!(sample, Ok(true))) {
        (State::Available, None)
    } else if let Some(error) = samples
        .iter()
        .filter_map(|sample| sample.as_ref().err())
        .find(|error| error.code == "CANCELLED")
    {
        return Err(error.clone());
    } else if let Some(error) = samples
        .iter()
        .filter_map(|sample| sample.as_ref().err())
        .find(|error| !definitive(error))
    {
        (State::Review, Some(error.message.clone()))
    } else if samples.is_empty() || samples.iter().any(|sample| matches!(sample, Ok(false))) {
        (
            State::Review,
            Some(
                if samples.is_empty() {
                    "来源未提供可抽样的内容列表"
                } else {
                    "抽样未返回内容"
                }
                .into(),
            ),
        )
    } else {
        (
            State::Unavailable,
            samples
                .into_iter()
                .find_map(|sample| sample.err().map(|error| error.message)),
        )
    };
    Ok(SourceCheck {
        state,
        checked_at: store::now(),
        reason: reason.map(|message| message.chars().take(240).collect()),
    })
}

impl PluginManager {
    pub async fn check_source(&self, id: &str, request_id: &str) -> Result<SourceCheckUpdate> {
        let operation = self.distribution.begin(request_id)?;
        let plugin = self.get(id).await?;
        let (revision, methods, load_error) = {
            let p = plugin.lock().await;
            if !p.entry.effective_enabled() || p.entry.meta.kind == "resolver" {
                return Err(PluginError::invalid("只能检测已启用的内容源"));
            }
            let info = Self::info(&p);
            (info.revision, info.methods, info.error)
        };
        let sampling = async {
            if let Some(error) = load_error {
                vec![Err(error)]
            } else {
                self.sample_source(id, request_id, &methods).await
            }
        };
        let samples = tokio::select! {
            biased;
            _ = operation.cancel.cancelled() => return Err(PluginError::cancelled()),
            result = tokio::time::timeout(Duration::from_secs(12), sampling) => {
                result.unwrap_or_else(|_| vec![Err(PluginError::timeout())])
            }
        };
        let check = evaluate(samples)?;
        let _mutation = self.mutation.lock().await;
        let mut p = self.get(id).await?.lock_owned().await;
        if p.revision != revision || !p.entry.effective_enabled() || operation.cancel.is_cancelled()
        {
            return Err(PluginError::cancelled());
        }
        let fingerprint = p.source_health.fingerprint(&p.entry);
        p.source_health
            .save(&self.root.join(id), fingerprint, check.clone())?;
        Ok(SourceCheckUpdate { revision, check })
    }

    async fn sample_source(
        &self,
        id: &str,
        request_id: &str,
        methods: &[String],
    ) -> Vec<Result<bool>> {
        let call = |method, args| self.call(id, method, args, request_id.to_owned());
        let has = |method| methods.iter().any(|name| name == method);
        let mut samples = Vec::new();
        if has("catalog.getCategories") {
            match call("catalog.getCategories", json!({})).await {
                Ok(tree) => {
                    let sample_categories = tree
                        .as_array()
                        .unwrap()
                        .iter()
                        .flat_map(|category| {
                            category["children"]
                                .as_array()
                                .filter(|children| !children.is_empty())
                                .map(Vec::as_slice)
                                .unwrap_or_else(|| std::slice::from_ref(category))
                        })
                        .take(2);
                    for category in sample_categories {
                        let sample = call(
                            "catalog.list",
                            json!({"categoryId":category["id"],"limit":1}),
                        )
                        .await
                        .map(|page| has_items(&page));
                        if matches!(&sample, Ok(true)) {
                            return vec![sample];
                        }
                        samples.push(sample);
                    }
                    if samples.is_empty() {
                        samples.push(Ok(false));
                    }
                }
                Err(error) => samples.push(Err(error)),
            }
        }
        for method in [
            "home.getSections",
            "feed.list",
            "live.listChannels",
            "articles.list",
        ]
        .into_iter()
        .filter(|method| has(*method))
        {
            let sample = call(method, json!({"limit":1})).await.map(|page| {
                if method == "home.getSections" {
                    page["items"].as_array().unwrap().iter().any(has_items)
                } else {
                    has_items(&page)
                }
            });
            if matches!(&sample, Ok(true)) {
                return vec![sample];
            }
            samples.push(sample);
        }
        samples
    }
}
