import { existsSync, mkdirSync, copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

// Reapply HGhub's Android sources and resources after android init.
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const main = join(root, "src-tauri/gen/android/app/src/main");
const manifest = join(main, "AndroidManifest.xml");
if (existsSync(manifest)) {
  const java = join(main, "java/com/hghub/player");
  mkdirSync(java, { recursive: true });
  copyFileSync(join(root, "src-tauri/android/OrientationPlugin.kt"), join(java, "OrientationPlugin.kt"));
  copyFileSync(join(root, "src-tauri/android/LoginWebViewProfile.kt"), join(java, "LoginWebViewProfile.kt"));
  for (const name of ["MainActivity.kt", "LoginWebViewPlugin.kt", "LoginWebViewActivity.kt", "PluginDocumentsPlugin.kt", "PluginDocumentPaths.kt"]) {
    copyFileSync(join(root, "src-tauri/android", name), join(java, name));
  }
  const test = join(main, "../androidTest");
  const testJava = join(test, "java/com/hghub/player");
  mkdirSync(testJava, { recursive: true });
  copyFileSync(join(root, "src-tauri/android/tests/LoginProfileIsolationTest.kt"), join(testJava, "LoginProfileIsolationTest.kt"));
  copyFileSync(join(root, "src-tauri/android/tests/AndroidManifest.xml"), join(test, "AndroidManifest.xml"));
  copyFileSync(join(root, "src-tauri/android/tests/ProcessLoginIsolationTest.kt"), join(testJava, "ProcessLoginIsolationTest.kt"));
  const unit = join(main, "../test/java/com/hghub/player");
  mkdirSync(unit, { recursive: true });
  copyFileSync(join(root, "src-tauri/android/tests/PluginDocumentPathsTest.kt"), join(unit, "PluginDocumentPathsTest.kt"));
  const debug = join(main, "../debug");
  const debugJava = join(debug, "java/com/hghub/player");
  mkdirSync(debugJava, { recursive: true });
  copyFileSync(join(root, "src-tauri/android/tests/process/ProcessIsolationFixture.kt"), join(debugJava, "ProcessIsolationFixture.kt"));
  copyFileSync(join(root, "src-tauri/android/tests/process/AndroidManifest.xml"), join(debug, "AndroidManifest.xml"));
  mkdirSync(join(main, "res/xml"), { recursive: true });
  copyFileSync(join(root, "src-tauri/android/network_security_config.xml"), join(main, "res/xml/network_security_config.xml"));
  mkdirSync(join(main, "res/drawable-xhdpi"), { recursive: true });
  copyFileSync(join(root, "src-tauri/android/tv_banner.png"), join(main, "res/drawable-xhdpi/tv_banner.png"));
  let xml = readFileSync(manifest, "utf8");
  if (/android:networkSecurityConfig=/.test(xml)) xml = xml.replace(/android:networkSecurityConfig="[^"]*"/, 'android:networkSecurityConfig="@xml/network_security_config"');
  else xml = xml.replace(/<application\b/, '<application android:networkSecurityConfig="@xml/network_security_config"');
  if (!xml.includes('android:name="android.hardware.touchscreen"')) {
    xml = xml.replace(/^([ \t]*)<application\b/m, '$1<uses-feature android:name="android.hardware.touchscreen" android:required="false" />\n\n$1<application');
  }
  if (!xml.includes('android:banner=')) {
    xml = xml.replace(/<application\b/, '<application android:banner="@drawable/tv_banner"');
  }
  const tvCategory = '<category android:name="android.intent.category.LEANBACK_LAUNCHER" />';
  xml = xml.replace(/<intent-filter>[\s\S]*?<\/intent-filter>/g, filter =>
    filter.includes('android.intent.category.LAUNCHER')
      ? filter.replace(/^[ \t]*(?:<!-- AndroidTV support -->\r?\n[ \t]*)?<category android:name="android.intent.category.LEANBACK_LAUNCHER" \/>\r?\n/m, "")
      : filter);
  if (!xml.includes(tvCategory)) {
    xml = xml.replace('</intent-filter>', `</intent-filter>
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                ${tvCategory}
            </intent-filter>`);
  }
  if (!xml.includes('android:name=".LoginWebViewActivity"')) {
    xml = xml.replace("</application>", '    <activity android:name=".LoginWebViewActivity" android:exported="false" android:process=":hpp_login" android:configChanges="orientation|keyboardHidden|keyboard|screenSize|screenLayout|smallestScreenSize|uiMode" android:theme="@android:style/Theme.Material.Light.NoActionBar" />\n    </application>');
  }
  writeFileSync(manifest, xml);
  console.log("[android] 已同步 HGhub 原生源码、电视启动资源和媒体回环网络配置");
}
