import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { mdns } from '@kit.NetworkKit';

export interface RemoteDevice {
  id: string;
  name: string;
  address: string;
}

export async function discover(context: common.UIAbilityContext): Promise<RemoteDevice[]> {
  const discovery = mdns.createDiscoveryService(context, '_hghub-remote._tcp');
  const found = new Map<string, RemoteDevice>();
  const names = new Set<string>();
  const decoder = util.TextDecoder.create('utf-8');
  let active = true;
  discovery.on('serviceLost', (info: mdns.LocalServiceInfo) => {
    names.delete(info.serviceName);
    found.delete(info.serviceName);
  });
  discovery.on('serviceFound', (info: mdns.LocalServiceInfo) => {
    if (names.size >= 32 || names.has(info.serviceName)) return;
    names.add(info.serviceName);
    mdns.resolveLocalService(context, info).then((resolved: mdns.LocalServiceInfo) => {
      if (!active || !names.has(info.serviceName) || !resolved.host || !resolved.port) return;
      const id = resolved.serviceAttribute?.find(value => value.key === 'id');
      if (!id) return;
      const name = resolved.serviceAttribute?.find(value => value.key === 'name');
      const host = resolved.host.address;
      found.set(info.serviceName, {
        id: decoder.decodeToString(Uint8Array.from(id.value)),
        name: name ? decoder.decodeToString(Uint8Array.from(name.value)) : resolved.serviceName,
        address: host.includes(':') ? `[${host}]:${resolved.port}` : `${host}:${resolved.port}`,
      });
    }).catch(() => { names.delete(info.serviceName); });
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(resolve, 2400);
      discovery.on('discoveryStart', (event: mdns.DiscoveryEventInfo) => {
        if (event.errorCode !== undefined) {
          clearTimeout(timeout);
          reject(new Error(`局域网发现无法启动（${event.errorCode}）。`));
        }
      });
      discovery.startSearchingMDNS();
    });
    return Array.from(found.values());
  } finally {
    active = false;
    discovery.off('discoveryStart');
    discovery.off('serviceFound');
    discovery.off('serviceLost');
    discovery.stopSearchingMDNS();
  }
}
