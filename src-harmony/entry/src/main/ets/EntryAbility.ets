import { UIAbility } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { remoteSpeech } from './Speech';

export default class EntryAbility extends UIAbility {
  onBackground(): void {
    remoteSpeech.cancel();
  }

  onWindowStageCreate(stage: window.WindowStage): void {
    const main = stage.getMainWindowSync();
    main.setWindowLayoutFullScreen(true)
      .catch((error: Error) => console.error(`无法启用沉浸布局：${error.message}`))
      .then(() => stage.loadContent('pages/Remote'));
  }
}
