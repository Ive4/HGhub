import { pluginCommand } from "./client";
import type { MediaDetail, Episode, Page } from "./protocol";
import type { usePluginRequests } from "./usePluginRequests";

export function trackingPlaylist(detail: MediaDetail, preferredId?: string) {
  return detail.playlists.find(list => list.id === preferredId && list.kind !== "extra")
    ?? detail.playlists.find(list => !list.kind || list.kind === "main")
    ?? detail.playlists.find(list => list.kind !== "extra");
}

export async function syncTracking(request: ReturnType<typeof usePluginRequests>, {
  pluginId, detail, preferredId, updatedAt, enable = false,
}: { pluginId: string; detail: MediaDetail; preferredId?: string; updatedAt?: number; enable?: boolean }) {
  const playlist = trackingPlaylist(detail, preferredId);
  const episodes = [...(playlist?.episodes ?? [])];
  const cursors = new Set<string>();
  for (let cursor = playlist?.next; playlist && cursor; ) {
    if (cursors.has(cursor)) throw new Error("片源重复返回分集游标");
    cursors.add(cursor);
    const page = await request<Page<Episode>>("call", {
      id: pluginId, method: "media.listEpisodes", args: { mediaId: detail.id, playlistId: playlist.id, cursor, limit: 100 },
    });
    episodes.push(...page.items);
    cursor = page.next;
  }
  const now = Date.now();
  return pluginCommand<number>("library.tracking.sync", {
    pluginId, item: detail, playlistId: playlist?.id, enable,
    episodes: episodes.filter(episode => !episode.locked && (episode.airDate === undefined || episode.airDate <= now)).map(episode => ({
      id: episode.id,
      index: episode.index,
      label: episode.label || `${episode.season === undefined ? "" : `第 ${episode.season} 季 `}第 ${episode.episodeNumber ?? episode.index} 集`,
      at: episode.airDate ?? updatedAt,
    })),
  });
}
