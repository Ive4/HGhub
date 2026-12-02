use crate::error::{PluginError, Result};
use reqwest::header::{
    HeaderValue, ACCEPT_ENCODING, CACHE_CONTROL, CONTENT_TYPE, ETAG, IF_MATCH, IF_NONE_MATCH,
};
use reqwest::{Client, Method, RequestBuilder, StatusCode};
use serde::Deserialize;
use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr};
use std::time::Duration;
use url::{Host, Url};

const FILE_NAME: &str = "hghub-plugin-config.json";
pub(crate) const MAX_BUNDLE_BYTES: usize = 4 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Connection {
    pub(crate) url: String,
    #[serde(default)]
    pub(crate) username: String,
    #[serde(default)]
    pub(crate) password: String,
}

pub(crate) struct WebDav {
    client: Client,
    directory: Url,
    file: Url,
    username: String,
    password: String,
}

pub(crate) struct RemoteFile {
    pub(crate) body: Vec<u8>,
    pub(crate) etag: Option<HeaderValue>,
}

impl WebDav {
    pub(crate) fn new(connection: Connection) -> Result<Self> {
        let Connection {
            url,
            username,
            password,
        } = connection;
        let address = url.trim();
        let mut directory = Url::parse(address)
            .map_err(|_| PluginError::invalid("请填写有效的 WebDAV 目录地址"))?;
        if address.chars().any(char::is_control)
            || !directory.username().is_empty()
            || directory.password().is_some()
            || directory.query().is_some()
            || directory.fragment().is_some()
        {
            return Err(PluginError::invalid(
                "WebDAV 目录地址不能包含控制字符、账号密码、查询参数或片段",
            ));
        }
        if username.contains(':')
            || username.chars().any(char::is_control)
            || password.chars().any(char::is_control)
        {
            return Err(PluginError::invalid("WebDAV 账号或密码格式无效"));
        }

        let mut builder = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(20));
        if directory.scheme() != "https" {
            let is_loopback = match directory.host() {
                Some(Host::Ipv4(address)) => address.is_loopback(),
                Some(Host::Ipv6(address)) => address.is_loopback(),
                Some(Host::Domain("localhost")) => true,
                _ => false,
            };
            if directory.scheme() != "http" || !is_loopback {
                return Err(PluginError::invalid(
                    "WebDAV 需要 HTTPS 地址，本机回环地址可使用 HTTP",
                ));
            }
            builder = builder.no_proxy().resolve_to_addrs(
                "localhost",
                &[
                    SocketAddr::from((Ipv4Addr::LOCALHOST, 0)),
                    SocketAddr::from((Ipv6Addr::LOCALHOST, 0)),
                ],
            );
        }
        directory
            .path_segments_mut()
            .expect("HTTP URL has path segments")
            .pop_if_empty()
            .push("");
        let mut file = directory.clone();
        file.path_segments_mut()
            .expect("HTTP URL has path segments")
            .pop_if_empty()
            .push(FILE_NAME);

        let client = builder
            .build()
            .map_err(|_| PluginError::internal("无法创建 WebDAV 客户端"))?;
        Ok(Self {
            client,
            directory,
            file,
            username,
            password,
        })
    }

    pub(crate) async fn test(&self, create_directory: bool) -> Result<()> {
        let mut status = self.directory_status().await?;
        if status == StatusCode::NOT_FOUND && create_directory {
            let mkcol = Method::from_bytes(b"MKCOL").expect("MKCOL is a valid HTTP method");
            let response = self
                .request(mkcol, &self.directory)
                .send()
                .await
                .map_err(network_error)?;
            match response.status() {
                StatusCode::CREATED => return Ok(()),
                StatusCode::METHOD_NOT_ALLOWED => status = self.directory_status().await?,
                status => return Err(status_error("创建同步目录", status)),
            }
        }
        if status == StatusCode::MULTI_STATUS {
            return Ok(());
        }
        Err(status_error("目录检查", status))
    }

    async fn directory_status(&self) -> Result<StatusCode> {
        let propfind = Method::from_bytes(b"PROPFIND").expect("PROPFIND is a valid HTTP method");
        let response = self
            .request(propfind, &self.directory)
            .header("Depth", "0")
            .header(CONTENT_TYPE, "application/xml; charset=utf-8")
            .body(r#"<D:propfind xmlns:D="DAV:"><D:prop><D:resourcetype/></D:prop></D:propfind>"#)
            .send()
            .await
            .map_err(network_error)?;
        Ok(response.status())
    }

    pub(crate) async fn read(&self) -> Result<Option<RemoteFile>> {
        let mut response = self
            .request(Method::GET, &self.file)
            .header(CACHE_CONTROL, "no-cache")
            .send()
            .await
            .map_err(network_error)?;
        match response.status() {
            StatusCode::NOT_FOUND => return Ok(None),
            StatusCode::OK => (),
            status => return Err(status_error("读取配置", status)),
        }
        if response
            .content_length()
            .is_some_and(|length| length > MAX_BUNDLE_BYTES as u64)
        {
            return Err(size_error());
        }
        let mut etags = response.headers().get_all(ETAG).into_iter();
        let etag = etags
            .next()
            .filter(|etag| is_strong_etag(etag) && etags.next().is_none())
            .cloned();
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(network_error)? {
            if chunk.len() > MAX_BUNDLE_BYTES - body.len() {
                return Err(size_error());
            }
            body.extend_from_slice(&chunk);
        }
        Ok(Some(RemoteFile { body, etag }))
    }

    pub(crate) async fn write(&self, body: Vec<u8>, etag: Option<&HeaderValue>) -> Result<()> {
        if body.len() > MAX_BUNDLE_BYTES {
            return Err(size_error());
        }
        let request = self
            .request(Method::PUT, &self.file)
            .header(CONTENT_TYPE, "application/json");
        let request = match etag {
            Some(etag) if is_strong_etag(etag) => request.header(IF_MATCH, etag.clone()),
            Some(_) => {
                return Err(PluginError::new(
                    "WEBDAV_ETAG",
                    "WebDAV 服务器未提供可用于覆盖的文件版本",
                ));
            }
            None => request.header(IF_NONE_MATCH, "*"),
        };
        let response = request.body(body).send().await.map_err(network_error)?;
        match response.status() {
            StatusCode::CREATED | StatusCode::OK | StatusCode::NO_CONTENT => Ok(()),
            StatusCode::PRECONDITION_FAILED => Err(PluginError::new(
                "WEBDAV_CONFLICT",
                "远端配置已变化，请重新预览后上传",
            )),
            status => Err(status_error("上传配置", status)),
        }
    }

    fn request(&self, method: Method, url: &Url) -> RequestBuilder {
        let request = self
            .client
            .request(method, url.clone())
            .header(ACCEPT_ENCODING, "identity");
        if self.username.is_empty() && self.password.is_empty() {
            request
        } else {
            request.basic_auth(&self.username, Some(&self.password))
        }
    }
}

fn is_strong_etag(value: &HeaderValue) -> bool {
    match value.as_bytes() {
        [b'"', bytes @ .., b'"'] => bytes
            .iter()
            .all(|&byte| matches!(byte, b'!' | b'#'..=b'~' | 0x80..=0xff)),
        _ => false,
    }
}

fn status_error(action: &str, status: StatusCode) -> PluginError {
    let code = status.as_u16();
    match status {
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => PluginError::new(
            "WEBDAV_AUTH",
            format!("WebDAV 认证失败或当前账号没有权限（HTTP {code}）"),
        ),
        status if status.is_redirection() => PluginError::new(
            "WEBDAV_HTTP",
            format!("WebDAV 地址返回重定向（HTTP {code}），请填写目标目录地址"),
        ),
        _ => PluginError::new("WEBDAV_HTTP", format!("WebDAV {action}失败（HTTP {code}）")),
    }
}

fn network_error(error: reqwest::Error) -> PluginError {
    if error.is_timeout() {
        PluginError::new("WEBDAV_TIMEOUT", "WebDAV 请求超时")
    } else {
        PluginError::new("WEBDAV_NETWORK", "无法完成 WebDAV 请求")
    }
}

fn size_error() -> PluginError {
    PluginError::new("WEBDAV_SIZE", "WebDAV 配置文件超过 4 MiB")
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::{to_bytes, Body};
    use axum::extract::Request;
    use axum::response::IntoResponse;
    use axum::Router;
    use reqwest::header::{AUTHORIZATION, LOCATION};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};

    async fn serve(router: Router) -> (String, tokio::task::JoinHandle<()>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let task = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        (url, task)
    }

    #[tokio::test]
    async fn creates_and_overwrites_only_the_previewed_remote_version() {
        let remote = Arc::new(Mutex::new(None::<(&str, Vec<u8>)>));
        let directory_exists = Arc::new(AtomicBool::new(false));
        let (url, server) = serve(Router::new().fallback({
            let remote = remote.clone();
            let directory_exists = directory_exists.clone();
            move |request: Request| {
                let remote = remote.clone();
                let directory_exists = directory_exists.clone();
                async move {
                    let (parts, body) = request.into_parts();
                    assert_eq!(parts.headers[AUTHORIZATION], "Basic YmFja3VwOnNlY3JldA==");
                    if parts.method == "PROPFIND" {
                        assert_eq!(parts.uri.path(), "/dav%20folder/");
                        assert_eq!(parts.headers["depth"], "0");
                        return if directory_exists.load(Ordering::Relaxed) {
                            StatusCode::MULTI_STATUS
                        } else {
                            StatusCode::NOT_FOUND
                        }
                        .into_response();
                    }
                    if parts.method == "MKCOL" {
                        assert_eq!(parts.uri.path(), "/dav%20folder/");
                        assert!(!directory_exists.swap(true, Ordering::Relaxed));
                        return StatusCode::CREATED.into_response();
                    }
                    assert_eq!(parts.uri.path(), "/dav%20folder/hghub-plugin-config.json");
                    let body = to_bytes(body, 1024).await.unwrap();
                    let mut remote = remote.lock().unwrap();
                    match parts.method {
                        Method::GET => {
                            assert_eq!(parts.headers[CACHE_CONTROL], "no-cache");
                            match remote.as_ref() {
                                Some((tag, body)) => ([(ETAG, *tag)], body.clone()).into_response(),
                                None => StatusCode::NOT_FOUND.into_response(),
                            }
                        }
                        Method::PUT => {
                            assert_eq!(parts.headers[CONTENT_TYPE], "application/json");
                            let status = if let Some((tag, _)) = remote.as_ref() {
                                if parts.headers[IF_MATCH] != *tag {
                                    return StatusCode::PRECONDITION_FAILED.into_response();
                                }
                                StatusCode::NO_CONTENT
                            } else {
                                assert_eq!(parts.headers[IF_NONE_MATCH], "*");
                                StatusCode::CREATED
                            };
                            *remote = Some(("\"hghub\"", body.to_vec()));
                            status.into_response()
                        }
                        other => panic!("Unexpected WebDAV method: {other}"),
                    }
                }
            }
        }))
        .await;
        let dav = WebDav::new(Connection {
            url: format!("{url}/dav%20folder"),
            username: "backup".into(),
            password: "secret".into(),
        })
        .unwrap();

        assert_eq!(dav.test(false).await.unwrap_err().code, "WEBDAV_HTTP");
        dav.test(true).await.unwrap();
        dav.test(true).await.unwrap();
        assert!(dav.read().await.unwrap().is_none());
        dav.write(br#"{"title":"initial"}"#.to_vec(), None)
            .await
            .unwrap();
        let preview = dav.read().await.unwrap().unwrap();
        assert_eq!(preview.body, br#"{"title":"initial"}"#);
        assert_eq!(preview.etag.as_ref().unwrap(), "\"hghub\"");

        *remote.lock().unwrap() = Some(("\"other-device\"", br#"{"title":"theirs"}"#.to_vec()));
        let error = dav
            .write(br#"{"title":"mine"}"#.to_vec(), preview.etag.as_ref())
            .await
            .unwrap_err();
        assert_eq!(error.code, "WEBDAV_CONFLICT");
        let latest = dav.read().await.unwrap().unwrap();
        assert_eq!(latest.body, br#"{"title":"theirs"}"#);
        dav.write(br#"{"title":"agreed"}"#.to_vec(), latest.etag.as_ref())
            .await
            .unwrap();
        assert_eq!(
            dav.read().await.unwrap().unwrap().body,
            br#"{"title":"agreed"}"#
        );
        server.abort();
    }

    #[tokio::test]
    async fn leaves_redirect_targets_unvisited_and_omits_remote_details_from_errors() {
        let (url, server) = serve(Router::new().fallback(|request: Request| async move {
            match request.uri().path() {
                "/dav-redirect/" => (
                    StatusCode::TEMPORARY_REDIRECT,
                    [(LOCATION, "/sensitive-redirect/")],
                )
                    .into_response(),
                "/dav-forbidden/hghub-plugin-config.json" => {
                    (StatusCode::FORBIDDEN, "sensitive response body").into_response()
                }
                path => panic!("Unexpected request to {path}"),
            }
        }))
        .await;
        for (path, code, sensitive) in [
            ("dav-redirect", "WEBDAV_HTTP", "sensitive-redirect"),
            ("dav-forbidden", "WEBDAV_AUTH", "sensitive response body"),
        ] {
            let connection = Connection {
                url: format!("{url}/{path}"),
                username: "private-user".into(),
                password: "private-password".into(),
            };
            let dav = WebDav::new(connection).unwrap();
            let error = if path == "dav-redirect" {
                dav.test(false).await.unwrap_err()
            } else {
                dav.read().await.err().unwrap()
            };
            assert_eq!(error.code, code);
            for secret in [url.as_str(), "private-user", "private-password", sensitive] {
                assert!(!error.message.contains(secret));
            }
        }
        server.abort();
    }

    #[tokio::test]
    async fn keeps_weak_tags_for_read_only_and_rejects_oversized_streams() {
        let (url, server) = serve(Router::new().fallback(|request: Request| async move {
            match request.uri().path() {
                "/weak/hghub-plugin-config.json" => ([(ETAG, "W/\"one\"")], "{}").into_response(),
                "/large/hghub-plugin-config.json" => {
                    let chunks =
                        (0..5).map(|_| Ok::<_, std::convert::Infallible>(vec![b' '; 1024 * 1024]));
                    Body::from_stream(futures_util::stream::iter(chunks)).into_response()
                }
                path => panic!("Unexpected request to {path}"),
            }
        }))
        .await;
        let dav = |path: &str| {
            WebDav::new(
                serde_json::from_value(serde_json::json!({"url": format!("{url}/{path}/")}))
                    .unwrap(),
            )
            .unwrap()
        };
        let weak = dav("weak").read().await.unwrap().unwrap();
        assert_eq!(weak.body, b"{}");
        assert!(weak.etag.is_none());
        assert_eq!(dav("large").read().await.err().unwrap().code, "WEBDAV_SIZE");
        server.abort();
    }

    #[test]
    fn rejects_addresses_that_cannot_carry_webdav_credentials() {
        for url in [
            "http://example.test/dav/",
            "ftp://example.test/dav/",
            "https://private-user:private-password@example.test/dav/",
            "https://example.test/dav/?token=private-password",
            "https://example.test/dav/#private-password",
        ] {
            let error = WebDav::new(Connection {
                url: url.into(),
                username: String::new(),
                password: String::new(),
            })
            .err()
            .unwrap();
            assert_eq!(error.code, "INVALID_ARGUMENT");
            assert!(!error.message.contains(url));
            assert!(!error.message.contains("private-password"));
        }
    }
}
