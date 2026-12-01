use hghub_hpp::{ipc::dispatch, PluginManager};
use serde_json::{json, Value};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};

fn source(id: &str, listing: &str) -> String {
    format!(
        r#"export const meta = {{ id: "fixture.{id}", name: "虚构来源", version: "1.0.0", protocol: 1 }};
export default hg => ({{
    catalog: {{
        getCategories() {{ return [{{id:"one", label:"电影"}}, {{id:"two", label:"剧集"}}]; }},
        list({{categoryId}}) {{ {listing} }},
    }},
    media: {{
        getDetail({{id}}) {{ return {{id, title:"影片", playlists:[]}}; }},
        resolvePlayback() {{ return {{streams:[{{url:"https://media.example/item.mp4",format:"progressive"}}]}}; }},
    }},
}});"#
    )
}

async fn check(manager: &Arc<PluginManager>, id: &str) -> Value {
    dispatch(
        manager,
        "source.check".into(),
        json!({"id":format!("fixture.{id}"),"requestId":format!("probe-{id}")}),
    )
    .await
    .unwrap()
}

#[tokio::test]
async fn checks_require_real_content_and_retain_only_current_results_across_restart() {
    let directory = tempfile::tempdir().unwrap();
    let manager = Arc::new(PluginManager::open(directory.path().into()).unwrap());
    let changed = r#"throw new hg.PluginError("UPSTREAM_CHANGED", "内容接口已变更");"#;
    let movie = r#"return {items:[{id:"one", title:"影片", type:"movie"}]};"#;
    let cases = [
        ("gone", changed, "unavailable"),
        ("empty", "return {items:[]};", "review"),
        (
            "timeout",
            r#"throw new hg.PluginError("TIMEOUT", "接口超时");"#,
            "review",
        ),
        (
            "login",
            r#"throw new hg.PluginError("AUTH_REQUIRED", "需要登录");"#,
            "review",
        ),
    ];
    for (id, listing, state) in cases {
        manager
            .import_code(source(id, listing), None, false)
            .await
            .unwrap();
        assert_eq!(check(&manager, id).await["check"]["state"], state);
    }
    manager
        .import_code(
            source(
                "partial",
                &format!(r#"if (categoryId === "one") {{ {changed} }} {movie}"#),
            ),
            None,
            false,
        )
        .await
        .unwrap();
    assert_eq!(
        check(&manager, "partial").await["check"]["state"],
        "available"
    );
    drop(manager);

    let reopened = Arc::new(PluginManager::open(directory.path().into()).unwrap());
    let info = dispatch(&reopened, "list".into(), json!({})).await.unwrap();
    let gone = info
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["meta"]["id"] == "fixture.gone")
        .unwrap();
    assert_eq!(gone["sourceCheck"]["state"], "unavailable");
    reopened
        .import_code(source("gone", movie), None, false)
        .await
        .unwrap();
    let info = dispatch(&reopened, "list".into(), json!({})).await.unwrap();
    let gone = info
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["meta"]["id"] == "fixture.gone")
        .unwrap();
    assert!(gone.get("sourceCheck").is_none());
    assert_eq!(
        check(&reopened, "gone").await["check"]["state"],
        "available"
    );
}

#[tokio::test]
async fn tvbox_probe_marks_http_gone_and_recovers_the_same_source() {
    use axum::{http::StatusCode, response::IntoResponse, routing::get, Json, Router};
    let gone = Arc::new(AtomicBool::new(true));
    let router = Router::new()
        .route(
            "/feed",
            get(|| async {
                Json(json!({"sites":[{
                    "key":"demo","name":"虚构站点","type":1,"api":"./vod"
                }]}))
            }),
        )
        .route(
            "/vod",
            get({
                let gone = gone.clone();
                move || {
                    let gone = gone.clone();
                    async move {
                        if gone.load(Ordering::Relaxed) {
                            return StatusCode::GONE.into_response();
                        }
                        Json(json!({
                            "class":[{"type_id":"1","type_name":"电影"}],
                            "list":[{"vod_id":"a","vod_name":"山间来信"}],
                            "page":1,"pagecount":1
                        }))
                        .into_response()
                    }
                }
            }),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let config = format!("http://{}/feed", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let directory = tempfile::tempdir().unwrap();
    let manager = Arc::new(PluginManager::with_mode(directory.path().into(), Some(false)).unwrap());
    let preview = dispatch(
        &manager,
        "distribution.preview".into(),
        json!({"kind":"tvbox","locations":[config],"requestId":"read"}),
    )
    .await
    .unwrap();
    let id = preview["items"][0]["id"].as_str().unwrap();
    let report = dispatch(&manager, "distribution.apply".into(),
        json!({"token":preview["token"],"selected":[preview["items"][0]["key"]],"requestId":"apply"})).await.unwrap();
    assert!(report["items"][0]["plugin"].is_object());
    let probe = |request_id| {
        dispatch(
            &manager,
            "source.check".into(),
            json!({"id":id,"requestId":request_id}),
        )
    };
    let failed = probe("first").await.unwrap();
    assert_eq!(failed["check"]["state"], "unavailable");
    gone.store(false, Ordering::Relaxed);
    let passed = probe("second").await.unwrap();
    assert_eq!(passed["check"]["state"], "available");
    assert_eq!(failed["revision"], passed["revision"]);
    server.abort();
}
