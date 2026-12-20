// Adds what `cap add` doesn't: the koop:// link scheme (pairing links and QR codes)
// on Android and iOS, plus iOS local-network permissions for LAN relays.
// Run after `npx cap add android|ios`; safe to run more than once.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const version = process.argv[2];

const manifest = path.join(root, 'android/app/src/main/AndroidManifest.xml');
if (fs.existsSync(manifest)) {
  let xml = fs.readFileSync(manifest, 'utf8');
  if (!xml.includes('android:scheme="koop"')) {
    const filter = `
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="koop" />
            </intent-filter>
`;
    // first </activity> is Capacitor's MainActivity
    const i = xml.indexOf('</activity>');
    if (i < 0) throw new Error('MainActivity not found in AndroidManifest.xml');
    xml = xml.slice(0, i) + filter.trimStart().replace(/^/, '    ') + '        ' + xml.slice(i);
    fs.writeFileSync(manifest, xml);
  }
  const gradle = path.join(root, 'android/app/build.gradle');
  if (version && fs.existsSync(gradle)) fs.writeFileSync(gradle, fs.readFileSync(gradle, 'utf8').replace(/versionName "[^"]+"/, `versionName "${version}"`));
  console.log('android: koop:// scheme registered');
}

const plist = path.join(root, 'ios/App/App/Info.plist');
if (fs.existsSync(plist)) {
  let xml = fs.readFileSync(plist, 'utf8');
  const add = (key, value) => {
    if (xml.includes(`<key>${key}</key>`)) return;
    const i = xml.lastIndexOf('</dict>');
    xml = `${xml.slice(0, i)}\t<key>${key}</key>\n\t${value}\n${xml.slice(i)}`;
  };
  add('CFBundleURLTypes', '<array><dict><key>CFBundleURLName</key><string>app.koop.notes</string><key>CFBundleURLSchemes</key><array><string>koop</string></array></dict></array>');
  add('NSLocalNetworkUsageDescription', '<string>Koop syncs your notes with your devices on this network.</string>');
  add('NSBonjourServices', '<array><string>_koop._tcp</string></array>');
  if (version) xml = xml.replace(/(<key>CFBundleShortVersionString<\/key>\s*<string>)[^<]*(<\/string>)/, `$1${version}$2`);
  fs.writeFileSync(plist, xml);
  console.log('ios: koop:// scheme and local network keys added');
}
