import type { SmartAction } from "./intent";
import type { TvAction } from "./tvActions";

type RemoteRequest = { id: number; action: TvAction };

export interface AppRemotePage {
  name: string;
  smartCommands: boolean;
  speechEnabled: boolean;
  request(path: string, body?: RemoteRequest): Promise<unknown>;
  parseIntent(input: string): SmartAction | null;
  voice(): Promise<string | null>;
  openVoiceSettings(): void;
  readDraft(): string;
  writeDraft(value: string): void;
  onClose(message: string): void;
}

export function mountRemote(root: ParentNode, app?: AppRemotePage): {
  dispose(): void;
  setCapabilities(smartCommands: boolean, speechEnabled: boolean): void;
};
