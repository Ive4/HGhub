use super::*;
use crate::disk_cache::{Entry, Kind, Metadata, Ticket};
use tokio_util::sync::CancellationToken;

fn public_catalog(plugin: &Installed) -> bool {
    plugin.entry.effective_enabled()
        && !plugin.retired
        && plugin.network.public_catalog()
        && plugin.worker.as_ref().is_none_or(|worker| {
            !worker
                .methods
                .iter()
                .any(|method| method.starts_with("auth."))
        })
}

impl PluginManager {
    pub(crate) async fn content_ticket(
        &self,
        id: &str,
        method: &str,
        args: &Value,
    ) -> Option<(Ticket, String, u64)> {
        if !matches!(
            method,
            "media.getDetail"
                | "media.listEpisodes"
                | "catalog.getCategories"
                | "catalog.getFilters"
                | "catalog.list"
                | "home.getSections"
                | "home.listSection"
                | "feed.list"
        ) {
            return None;
        }
        let plugin = self.get(id).await.ok()?;
        let (scope, revision, private_requests) = {
            let plugin = plugin.lock().await;
            if !public_catalog(&plugin) {
                return None;
            }
            (
                json!([
                    plugin.code_digest,
                    plugin.entry.endpoint,
                    plugin.entry.settings,
                    plugin.network.strict(),
                    crate::proxy::get()
                ]),
                plugin.revision.clone(),
                plugin.network.private_requests(),
            )
        };
        let key = json!([scope, method, args]);
        let ticket = self
            .disk_cache
            .start(Kind::Content, id, key, &CancellationToken::new())
            .await
            .ok()??;
        Some((ticket, revision, private_requests))
    }

    pub(crate) async fn content_snapshot(&self, id: &str, method: &str, args: &Value) -> Value {
        let Some((ticket, revision, _)) = self.content_ticket(id, method, args).await else {
            return Value::Null;
        };
        if !self.content_current(id, &revision, None).await {
            return Value::Null;
        }
        ticket
            .entry
            .as_ref()
            .and_then(|entry| serde_json::from_slice(&entry.body).ok())
            .unwrap_or(Value::Null)
    }

    pub(crate) async fn save_content_snapshot(
        &self,
        ticket: Ticket,
        id: &str,
        revision: &str,
        private_requests: u64,
        mut result: Value,
    ) {
        if !self
            .content_current(id, revision, Some(private_requests))
            .await
            || contains_private_reference(&result)
        {
            return;
        }
        sanitize(&mut result);
        if let Ok(body) = serde_json::to_vec(&result) {
            if body.len() <= 512 * 1024 {
                ticket
                    .finish(Some(Entry {
                        meta: Metadata::snapshot(),
                        body,
                    }))
                    .await;
            }
        }
    }

    async fn content_current(
        &self,
        id: &str,
        revision: &str,
        private_requests: Option<u64>,
    ) -> bool {
        let Ok(plugin) = self.get(id).await else {
            return false;
        };
        let plugin = plugin.lock().await;
        plugin.revision == revision
            && public_catalog(&plugin)
            && private_requests.is_none_or(|count| count == plugin.network.private_requests())
    }
}

fn contains_private_reference(value: &Value) -> bool {
    match value {
        Value::Array(items) => items.iter().any(contains_private_reference),
        Value::Object(fields) => fields.iter().any(|(name, value)| {
            (name == "id"
                && value
                    .as_str()
                    .and_then(|id| url::Url::parse(id).ok())
                    .is_some_and(|url| {
                        matches!(url.scheme(), "http" | "https")
                            && (url.query().is_some() || !url.username().is_empty())
                    }))
                || contains_private_reference(value)
        }),
        _ => false,
    }
}

fn sanitize(value: &mut Value) {
    match value {
        Value::Array(items) => items.iter_mut().for_each(sanitize),
        Value::Object(fields) => {
            fields.retain(|name, value| match name.as_str() {
                "interaction" | "trailers" | "headers" | "transform" | "entryEpisodeId" => false,
                "next" => value.as_str().is_none_or(|cursor| !cursor.contains("://")),
                "cover" | "backdrop" | "thumbnail" | "avatar" => value
                    .as_str()
                    .and_then(|raw| url::Url::parse(raw).ok())
                    .is_some_and(|url| {
                        matches!(url.scheme(), "https" | "http")
                            && url.username().is_empty()
                            && url.password().is_none()
                            && crate::network::public_artwork_query(&url)
                    }),
                _ => true,
            });
            fields.values_mut().for_each(sanitize);
        }
        _ => {}
    }
}
