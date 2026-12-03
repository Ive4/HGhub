use super::{response, Tokens};
use crate::{
    network::Network,
    network_policy,
    store::{now, Store},
    wire::Transfer,
    PluginError, Result,
};
use rquickjs::{
    loader::{ImportAttributes, Loader, Resolver},
    module::Declared,
    Ctx, Exception, Function, IntoJs, Module, Object,
};
use serde_json::json;
use std::{
    cell::RefCell,
    collections::HashMap,
    rc::Rc,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc,
    },
    time::{Duration, Instant},
};
use tokio_util::sync::CancellationToken;
use url::Url;

const CHEERIO: &str = "assets://js/lib/cheerio.min.js";
const CRYPTO: &str = "assets://js/lib/crypto-js.js";
const CAT: &str = "assets://js/lib/cat.js";
const MODULE_BYTES: usize = 2 * 1024 * 1024;

pub(super) struct Services {
    pub store: Arc<Store>,
    pub network: Arc<Network>,
    pub scheduler: tokio::runtime::Handle,
    pub tokens: Tokens,
}

pub(super) struct Host {
    services: Services,
    shutdown: Arc<AtomicBool>,
    slice: Rc<RefCell<Instant>>,
    loading: RefCell<Option<Load>>,
    modules: RefCell<Modules>,
}

struct Request {
    cancel: CancellationToken,
    deadline: Instant,
}

struct Load {
    request: Request,
    error: RefCell<Option<PluginError>>,
}

#[derive(Default)]
struct Modules {
    sizes: HashMap<String, usize>,
    bytes: usize,
    redirected: HashMap<String, String>,
}

impl Host {
    pub(super) fn new(
        services: Services,
        shutdown: Arc<AtomicBool>,
        slice: Rc<RefCell<Instant>>,
    ) -> Rc<Self> {
        Rc::new(Self {
            services,
            shutdown,
            slice,
            loading: RefCell::new(None),
            modules: RefCell::new(Modules::default()),
        })
    }

    fn request(&self, scope: &str, deadline: u64) -> Result<Request> {
        let cancel = self
            .services
            .tokens
            .lock()
            .unwrap()
            .get(scope)
            .cloned()
            .ok_or_else(PluginError::cancelled)?;
        Ok(Request {
            cancel,
            deadline: Instant::now() + Duration::from_millis(deadline.saturating_sub(now())),
        })
    }

    fn check(&self, request: &Request) -> Result<()> {
        if self.shutdown.load(Ordering::Relaxed) || request.cancel.is_cancelled() {
            return Err(PluginError::cancelled());
        }
        if Instant::now() >= request.deadline {
            return Err(PluginError::timeout());
        }
        Ok(())
    }

    fn fetch(&self, request: &Request, params: Transfer) -> Result<Transfer> {
        self.check(request)?;
        let (send, receive) = mpsc::sync_channel(1);
        let cancel = request.cancel.child_token();
        let _cancel_on_exit = cancel.clone().drop_guard();
        let net = self.services.network.clone();
        self.services.scheduler.spawn(async move {
            let _ = send.send(net.fetch(params, cancel, crate::network::HttpCacheMode::Revalidate).await);
        });
        let started = Instant::now();
        // QuickJS runs on its worker thread. The application scheduler drives I/O
        // while legacy req() or the module loader waits within this call's deadline.
        let result = loop {
            if let Err(error) = self.check(request) {
                break Err(error);
            }
            let wait = request
                .deadline
                .saturating_duration_since(Instant::now())
                .min(Duration::from_millis(10));
            match receive.recv_timeout(wait) {
                Ok(result) => break result,
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(mpsc::RecvTimeoutError::Disconnected) => break Err(PluginError::cancelled()),
            }
        };
        *self.slice.borrow_mut() += started.elapsed();
        result
    }

    pub(super) fn bridge<'js>(self: &Rc<Self>, ctx: &Ctx<'js>) -> rquickjs::Result<Object<'js>> {
        let bridge = Object::new(ctx.clone())?;
        let host = self.clone();
        bridge.set(
            "load",
            Function::new(
                ctx.clone(),
                move |ctx: Ctx<'js>, url: String, scope: String, deadline: u64| {
                    let request = match host.request(&scope, deadline) {
                        Ok(request) => request,
                        Err(error) => return response(Err(error)).into_js(&ctx),
                    };
                    *host.loading.borrow_mut() = Some(Load {
                        request,
                        error: RefCell::new(None),
                    });
                    let result = (|| {
                        let declared = host.declare(&ctx, &url)?;
                        let final_url: String = declared.meta()?.get("url")?;
                        let (module, ready) = declared.eval()?;
                        let result = Object::new(ctx.clone())?;
                        result.set("url", final_url)?;
                        result.set("ready", ready)?;
                        result.set("exports", module.namespace()?)?;
                        Ok(result.into_value())
                    })();
                    let loading = host.loading.borrow_mut().take().unwrap();
                    if let Some(error) = loading.error.into_inner() {
                        if matches!(result, Err(rquickjs::Error::Exception)) {
                            ctx.catch();
                        }
                        response(Err(error)).into_js(&ctx)
                    } else {
                        result
                    }
                },
            )?,
        )?;
        let host = self.clone();
        bridge.set(
            "sync",
            Function::new(
                ctx.clone(),
                move |op: String, raw: String, scope: String, deadline: u64| {
                    let result = (|| {
                        let request = host.request(&scope, deadline)?;
                        host.check(&request)?;
                        let params = serde_json::from_str::<Transfer>(&raw)
                            .map_err(|_| PluginError::invalid("TVBox 桥接参数无效"))?;
                        params.validate(8 * 1024 * 1024)?;
                        if op == "http" {
                            host.fetch(&request, params)
                        } else {
                            host.services.store.operation(&op, &params)
                        }
                    })();
                    response(result)
                },
            )?,
        )?;
        Ok(bridge)
    }

    fn declare<'js>(&self, ctx: &Ctx<'js>, name: &str) -> rquickjs::Result<Module<'js, Declared>> {
        let loading = self.loading.borrow();
        let loading = loading.as_ref().ok_or_else(|| {
            Exception::throw_message(ctx, "TVBox JS Spider 只支持加载入口的静态依赖")
        })?;
        let (source, final_url) = self.source(name, &loading.request).map_err(|error| {
            let exception = Exception::throw_message(ctx, &error.message);
            *loading.error.borrow_mut() = Some(error);
            exception
        })?;
        if name != final_url {
            self.modules
                .borrow_mut()
                .redirected
                .insert(name.into(), final_url.clone());
        }
        let module = Module::declare(ctx.clone(), name, source)?;
        module.meta()?.set("url", final_url)?;
        Ok(module)
    }

    fn source(&self, name: &str, request: &Request) -> Result<(String, String)> {
        let builtin = match name {
            "catvod" => Some(include_str!("../tvbox/catvod.js")),
            CAT => Some(include_str!("../tvbox/cat.js")),
            CHEERIO => Some(include_str!("../tvbox/cheerio.js")),
            CRYPTO => {
                // The upstream CryptoJS distribution is UMD. Give it a module-local
                // CommonJS export while keeping the legacy global available to rules.
                let source = concat!(
                    "const module = {exports:{}}; let exports = module.exports;\n",
                    include_str!("../../../../vendor/crypto-js/crypto-js.js"),
                    "\nglobalThis.CryptoJS = module.exports; export default module.exports;"
                );
                Some(source)
            }
            _ => None,
        };
        if let Some(source) = builtin {
            return Ok((source.into(), name.into()));
        }
        let (remaining, previous) = {
            let modules = self.modules.borrow();
            let previous = modules.sizes.get(name).copied();
            let remaining = 2 * MODULE_BYTES - modules.bytes + previous.unwrap_or_default();
            if (previous.is_none() && modules.sizes.len() >= 32) || remaining == 0 {
                return Err(PluginError::new(
                    "UPSTREAM_CHANGED",
                    "TVBox JS Spider 依赖超出 32 个或 4 MiB",
                ));
            }
            (remaining.min(MODULE_BYTES), previous.unwrap_or_default())
        };
        let response = self.fetch(
            request,
            Transfer::from_json(json!({
                "url": name, "credentials": "omit", "responseType": "bytes", "maxBytes": remaining
            })),
        )?;
        let data = response.json();
        if data["ok"] != true {
            return Err(PluginError::new(
                "UPSTREAM_ERROR",
                format!("TVBox JS Spider 脚本返回 HTTP {}", data["status"]),
            ));
        }
        let Some(Transfer::Bytes(source)) = response.field("data") else {
            return Err(PluginError::internal("TVBox JS Spider 下载未返回脚本字节"));
        };
        let source = std::str::from_utf8(source).map_err(|_| {
            PluginError::new("UPSTREAM_CHANGED", "TVBox JS Spider 脚本需要 UTF-8 编码")
        })?;
        if source
            .trim_start_matches('\u{feff}')
            .trim_start()
            .starts_with('<')
        {
            return Err(PluginError::new(
                "UPSTREAM_CHANGED",
                "TVBox JS Spider 脚本地址返回了 HTML 网页",
            ));
        }
        let mut modules = self.modules.borrow_mut();
        modules.bytes = modules.bytes - previous + source.len();
        modules.sizes.insert(name.into(), source.len());
        Ok((source.into(), data["url"].as_str().unwrap().into()))
    }
}

pub(super) struct ModulesLoader(pub Rc<Host>);

impl Loader for ModulesLoader {
    fn load<'js>(
        &mut self,
        ctx: &Ctx<'js>,
        name: &str,
        _: Option<ImportAttributes<'js>>,
    ) -> rquickjs::Result<Module<'js, Declared>> {
        self.0.declare(ctx, name)
    }
}

impl Resolver for ModulesLoader {
    fn resolve<'js>(
        &mut self,
        _: &Ctx<'js>,
        base: &str,
        name: &str,
        _: Option<ImportAttributes<'js>>,
    ) -> rquickjs::Result<String> {
        if matches!(name, "catvod" | CHEERIO | CRYPTO | CAT) {
            return Ok(name.into());
        }
        let modules = self.0.modules.borrow();
        let base = modules.redirected.get(base).map_or(base, String::as_str);
        let url = if name.starts_with(['.', '/']) {
            Url::parse(base).and_then(|base| base.join(name))
        } else {
            Url::parse(name)
        };
        url.ok()
            .and_then(|url| network_policy::parse_target_with_mode(url.as_str(), false).ok())
            .map(|mut url| {
                url.set_fragment(None);
                url.into()
            })
            .ok_or_else(|| {
                rquickjs::Error::new_resolving_message(
                    base,
                    name,
                    "TVBox JS Spider 依赖仅支持 HTTP(S) 模块与内置兼容模块",
                )
            })
    }
}
