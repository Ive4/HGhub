use hghub_hpp::{manager::ImportKind, PluginManager};
use serde_json::{json, Value};
use std::{path::Path, sync::Arc, time::Duration};

const SOURCE: &str = include_str!("fixtures/synthetic.js");

fn fixture_code(id: &str, version: &str) -> String {
    SOURCE
        .replace("fixture.source", id)
        .replace("1.0.0", version)
}

fn write_manifest(path: &Path, members: &[(&str, &str, String)]) {
    let directory = path.parent().unwrap();
    let plugins: Vec<_> = members
        .iter()
        .map(|(id, version, code)| {
            let filename = format!("{id}.js");
            std::fs::write(directory.join(&filename), code).unwrap();
            json!({"id":id,"name":id,"version":version,"url":filename})
        })
        .collect();
    std::fs::write(
        path,
        json!({"name":"虚构来源列表","plugins":plugins}).to_string(),
    )
    .unwrap();
}

async fn import_manifest(manager: &PluginManager, path: &Path, selected_ids: &[&str]) {
    let preview = manager
        .preview_import(
            ImportKind::Hpp,
            vec![path.to_str().unwrap().into()],
            "preview",
        )
        .await
        .unwrap();
    let selected = preview
        .items
        .iter()
        .filter(|item| selected_ids.contains(&item.id.as_str()))
        .map(|item| item.key.clone())
        .collect();
    let report = manager
        .apply_import(&preview.token, selected, false, false, "apply")
        .await
        .unwrap();
    assert_eq!(report.items.len(), selected_ids.len());
    for item in report.items {
        assert!(item.plugin.is_some(), "{}: {:?}", item.id, item.error);
    }
}

#[tokio::test]
async fn saved_group_pause_gates_runtime_and_legacy_entries_stay_enabled() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("installed");
    let manifest = dir.path().join("manifest.json");
    write_manifest(
        &manifest,
        &[(
            "fixture.paused",
            "1.0.0",
            fixture_code("fixture.paused", "1.0.0"),
        )],
    );
    let manager = PluginManager::open(root.clone()).unwrap();
    import_manifest(&manager, &manifest, &["fixture.paused"]).await;
    manager
        .import_code(fixture_code("fixture.legacy", "1.0.0"), None, false)
        .await
        .unwrap();
    drop(manager);

    let index = root.join("index.json");
    let mut entries: Vec<Value> = serde_json::from_slice(&std::fs::read(&index).unwrap()).unwrap();
    for entry in &mut entries {
        let legacy = entry["meta"]["id"] == "fixture.legacy";
        if legacy {
            entry.as_object_mut().unwrap().remove("groupDisabled");
        } else {
            entry["groupDisabled"] = json!(true);
        }
    }
    std::fs::write(index, serde_json::to_vec(&entries).unwrap()).unwrap();

    let manager = Arc::new(PluginManager::open(root).unwrap());
    let plugins = manager.list().await;
    let legacy = plugins
        .iter()
        .find(|plugin| plugin.meta.id == "fixture.legacy")
        .unwrap();
    let paused = plugins
        .iter()
        .find(|plugin| plugin.meta.id == "fixture.paused")
        .unwrap();
    assert!(legacy.enabled);
    assert!(
        !paused.enabled,
        "a persisted group pause must override individual enablement"
    );
    assert!(paused.methods.is_empty());
    assert_eq!(paused.status, "disabled");
    let paused = serde_json::to_value(paused).unwrap();
    assert_eq!(paused["configuredEnabled"], true);
    assert_eq!(paused["groupEnabled"], false);
    assert_eq!(
        manager
            .call(
                "fixture.paused",
                "media.getDetail",
                json!({"id":"film"}),
                "paused".into()
            )
            .await
            .unwrap_err()
            .code,
        "UNSUPPORTED"
    );
    assert_eq!(
        manager
            .check_source("fixture.paused", "check", None, std::time::Duration::from_secs(3))
            .await
            .err()
            .unwrap()
            .code,
        "INVALID_ARGUMENT"
    );
}

#[tokio::test]
async fn reopening_a_group_restores_configured_members_even_after_restart() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("installed");
    let manifest = dir.path().join("manifest.json");
    let other_manifest = dir.path().join("other.json");
    write_manifest(
        &manifest,
        &[
            (
                "fixture.active",
                "1.0.0",
                fixture_code("fixture.active", "1.0.0").replace(
                    "allowInsecureHttp: true,",
                    "mature: true, allowInsecureHttp: true,",
                ),
            ),
            (
                "fixture.inactive",
                "1.0.0",
                fixture_code("fixture.inactive", "1.0.0"),
            ),
        ],
    );
    write_manifest(
        &other_manifest,
        &[(
            "fixture.other",
            "1.0.0",
            fixture_code("fixture.other", "1.0.0"),
        )],
    );

    let manager = PluginManager::open(root.clone()).unwrap();
    import_manifest(&manager, &manifest, &["fixture.active", "fixture.inactive"]).await;
    import_manifest(&manager, &other_manifest, &["fixture.other"]).await;
    manager
        .set_enabled("fixture.inactive", false)
        .await
        .unwrap();
    manager
        .set_group_enabled("fixture.inactive", false)
        .await
        .unwrap();

    let plugins = manager.list().await;
    assert!(
        plugins
            .iter()
            .find(|p| p.meta.id == "fixture.other")
            .unwrap()
            .enabled
    );
    let active = plugins
        .iter()
        .find(|p| p.meta.id == "fixture.active")
        .unwrap();
    assert!(!active.enabled);
    assert!(active.configured_enabled);
    assert!(!active.group_enabled);
    let individually_paused = plugins
        .iter()
        .find(|p| p.meta.id == "fixture.inactive")
        .unwrap();
    assert!(!individually_paused.configured_enabled);
    assert!(!individually_paused.group_enabled);

    let toggled = manager.set_enabled("fixture.inactive", true).await.unwrap();
    assert!(toggled.configured_enabled);
    assert!(!toggled.enabled);
    assert_eq!(toggled.revision, individually_paused.revision);
    manager
        .set_enabled("fixture.inactive", false)
        .await
        .unwrap();
    drop(manager);

    let manager = PluginManager::open(root).unwrap();
    let plugins = manager.list().await;
    assert!(
        !plugins
            .iter()
            .find(|p| p.meta.id == "fixture.active")
            .unwrap()
            .enabled
    );
    manager
        .set_group_enabled("fixture.active", true)
        .await
        .unwrap();
    let plugins = manager.list().await;
    let active = plugins
        .iter()
        .find(|p| p.meta.id == "fixture.active")
        .unwrap();
    assert!(active.enabled);
    assert!(active.methods.contains(&"media.getDetail".into()));
    let inactive = plugins
        .iter()
        .find(|p| p.meta.id == "fixture.inactive")
        .unwrap();
    assert!(!inactive.enabled);
    assert!(inactive.group_enabled);
}

#[tokio::test]
async fn http_group_addresses_are_normalized_within_their_import_type() {
    let dir = tempfile::tempdir().unwrap();
    let cases = [
        (
            "fixture.tvbox",
            "tvbox",
            "HTTPS://LISTS.example:443/nested/../feed#one",
            false,
        ),
        (
            "fixture.spider",
            "tvbox-js",
            "https://lists.example/feed#two",
            false,
        ),
        (
            "fixture.hpp",
            "manifest",
            "https://lists.example/feed",
            true,
        ),
        (
            "fixture.kazumi",
            "kazumi",
            "https://lists.example/feed",
            true,
        ),
        (
            "fixture.query",
            "tvbox",
            "https://lists.example/feed?other=1",
            true,
        ),
    ];
    let manager = PluginManager::open(dir.path().into()).unwrap();
    for (id, _, _, _) in cases {
        manager
            .import_code_mode(fixture_code(id, "1.0.0"), None, false, true)
            .await
            .unwrap();
    }
    drop(manager);
    let index = dir.path().join("index.json");
    let mut entries: Vec<Value> = serde_json::from_slice(&std::fs::read(&index).unwrap()).unwrap();
    for entry in &mut entries {
        let (_, kind, address, _) = cases
            .iter()
            .find(|(id, _, _, _)| entry["meta"]["id"] == *id)
            .unwrap();
        entry["origin"] = json!({"kind":kind,"location":address,"manifest":address});
    }
    std::fs::write(index, serde_json::to_vec(&entries).unwrap()).unwrap();

    let manager = PluginManager::open(dir.path().into()).unwrap();
    manager
        .set_group_enabled("fixture.tvbox", false)
        .await
        .unwrap();
    let plugins = manager.list().await;
    for (id, _, _, expected) in cases {
        let plugin = plugins.iter().find(|plugin| plugin.meta.id == id).unwrap();
        assert_eq!(plugin.group_enabled, expected, "{id}");
    }
}

#[tokio::test]
async fn a_single_resolver_group_revokes_sessions_and_its_playback_route() {
    let dir = tempfile::tempdir().unwrap();
    let manifest = dir.path().join("manifest.json");
    let resolver = r#"
export const meta = {id:"fixture.resolver",name:"虚构解析器",version:"1.0.0",protocol:1,kind:"resolver",matches:["media.example"]};
export default () => ({resolver:{resolve() {return {streams:[{url:"https://media.example/movie.mp4",format:"progressive"}]};}}});"#;
    write_manifest(&manifest, &[("fixture.resolver", "1.0.0", resolver.into())]);

    let manager = Arc::new(PluginManager::open(dir.path().join("installed")).unwrap());
    import_manifest(&manager, &manifest, &["fixture.resolver"]).await;
    let source = SOURCE.replace(
        r#"url:"https://media.example/movie.mp4",format:"progressive""#,
        r#"url:"https://media.example/play",kind:"page""#,
    );
    manager.import_code(source, None, false).await.unwrap();
    let params = json!({"mediaId":"film","playlistId":"main","episodeId":"ep1"});
    let media = manager
        .prepare_media("fixture.source", params.clone(), 0, None, "first".into())
        .await
        .unwrap();
    assert_eq!(media.provider_id, "fixture.resolver");
    assert!(manager.sessions.has_playback());

    manager
        .set_group_enabled("fixture.resolver", false)
        .await
        .unwrap();
    assert_eq!(
        manager
            .sessions
            .activity(&media.session_id, true, Some(media.version))
            .unwrap_err()
            .code,
        "NOT_FOUND"
    );
    let error = manager
        .prepare_media("fixture.source", params.clone(), 0, None, "paused".into())
        .await
        .err()
        .unwrap();
    assert_eq!(error.code, "INTERACTION_REQUIRED");
    assert_eq!(
        error.playback_choices.unwrap()["resolverRoute"]["resolvers"],
        json!([])
    );

    manager
        .set_group_enabled("fixture.resolver", true)
        .await
        .unwrap();
    let media = manager
        .prepare_media("fixture.source", params, 0, None, "resumed".into())
        .await
        .unwrap();
    assert_eq!(media.provider_id, "fixture.resolver");
}

#[tokio::test]
async fn new_members_updates_and_restore_keep_an_existing_group_paused() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("installed");
    let manifest = dir.path().join("manifest.json");
    let manager = PluginManager::open(root.clone()).unwrap();
    write_manifest(
        &manifest,
        &[(
            "fixture.first",
            "1.0.0",
            fixture_code("fixture.first", "1.0.0"),
        )],
    );
    import_manifest(&manager, &manifest, &["fixture.first"]).await;
    manager
        .set_group_enabled("fixture.first", false)
        .await
        .unwrap();

    write_manifest(
        &manifest,
        &[
            (
                "fixture.first",
                "2.0.0",
                fixture_code("fixture.first", "2.0.0"),
            ),
            (
                "fixture.second",
                "1.0.0",
                fixture_code("fixture.second", "1.0.0"),
            ),
        ],
    );
    import_manifest(&manager, &manifest, &["fixture.first", "fixture.second"]).await;
    let plugins = manager.list().await;
    assert!(plugins
        .iter()
        .all(|p| !p.enabled && !p.group_enabled && p.configured_enabled));
    assert_eq!(
        plugins
            .iter()
            .find(|p| p.meta.id == "fixture.first")
            .unwrap()
            .meta
            .version,
        "2.0.0"
    );
    drop(manager);

    let manager = PluginManager::open(root).unwrap();
    let restored = manager.restore_previous("fixture.first").await.unwrap();
    assert_eq!(restored.meta.version, "1.0.0");
    assert!(!restored.enabled);
    assert!(!restored.group_enabled);
    manager
        .set_group_enabled("fixture.second", true)
        .await
        .unwrap();
    assert!(manager
        .list()
        .await
        .iter()
        .all(|p| p.enabled && p.status == "ready"));
}

#[tokio::test]
async fn group_pause_leaves_the_live_group_unchanged_when_persistence_fails() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("installed");
    let manifest = dir.path().join("manifest.json");
    write_manifest(
        &manifest,
        &[(
            "fixture.active",
            "1.0.0",
            fixture_code("fixture.active", "1.0.0"),
        )],
    );
    let manager = Arc::new(PluginManager::open(root.clone()).unwrap());
    import_manifest(&manager, &manifest, &["fixture.active"]).await;
    let before = manager.list().await;
    let media = manager
        .prepare_media(
            "fixture.active",
            json!({"mediaId":"film","episodeId":"ep1"}),
            0,
            None,
            "prepared".into(),
        )
        .await
        .unwrap();
    let index = root.join("index.json");
    std::fs::rename(&index, root.join("original.json")).unwrap();
    std::fs::create_dir(index).unwrap();

    assert!(manager
        .set_group_enabled("fixture.active", false)
        .await
        .is_err());
    let after = manager.list().await;
    assert!(after[0].enabled);
    assert_eq!(after[0].revision, before[0].revision);
    assert!(manager
        .sessions
        .activity(&media.session_id, true, Some(media.version))
        .is_ok());
}

#[tokio::test]
async fn group_pause_cancels_an_in_flight_content_call() {
    let dir = tempfile::tempdir().unwrap();
    let manifest = dir.path().join("manifest.json");
    let source = SOURCE.replace(
        r#"if(query==="slow") await new Promise(r=>setTimeout(r,200));"#,
        r#"if(query==="slow") { hg.log.info("search started"); await new Promise(r=>setTimeout(r,60000)); }"#,
    );
    write_manifest(&manifest, &[("fixture.source", "1.0.0", source)]);
    let manager = Arc::new(PluginManager::open(dir.path().join("installed")).unwrap());
    import_manifest(&manager, &manifest, &["fixture.source"]).await;
    let search = tokio::spawn({
        let manager = manager.clone();
        async move {
            manager
                .call(
                    "fixture.source",
                    "search.search",
                    json!({"query":"slow"}),
                    "search".into(),
                )
                .await
        }
    });
    tokio::time::timeout(Duration::from_secs(2), async {
        while !manager
            .logs("fixture.source")
            .await
            .unwrap()
            .iter()
            .any(|log| log["text"] == "search started")
        {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    manager
        .set_group_enabled("fixture.source", false)
        .await
        .unwrap();
    assert_eq!(
        tokio::time::timeout(Duration::from_secs(2), search)
            .await
            .unwrap()
            .unwrap()
            .unwrap_err()
            .code,
        "CANCELLED"
    );
}
