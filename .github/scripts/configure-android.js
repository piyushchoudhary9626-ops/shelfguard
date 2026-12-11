const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

// 1. Generate PNG launcher icons & adaptive foreground from public/icon.svg
const rawSvg = fs.readFileSync('public/icon.svg', 'utf8');
const paddedSvg = rawSvg.replace('viewBox="0 0 512 512"', 'viewBox="-85 -85 682 682"');
fs.writeFileSync('/tmp/icon-fg.svg', paddedSvg, 'utf8');

const densities = [
  ['mdpi', 48, 108],
  ['hdpi', 72, 162],
  ['xhdpi', 96, 216],
  ['xxhdpi', 144, 324],
  ['xxxhdpi', 192, 432],
];

for (const [density, size, fgSize] of densities) {
  const dir = path.join('android', 'app', 'src', 'main', 'res', `mipmap-${density}`);
  if (fs.existsSync(dir)) {
    execSync(`rsvg-convert -w ${size} -h ${size} public/icon.svg -o "${path.join(dir, 'ic_launcher.png')}"`);
    execSync(`rsvg-convert -w ${size} -h ${size} public/icon.svg -o "${path.join(dir, 'ic_launcher_round.png')}"`);
    execSync(`rsvg-convert -w ${fgSize} -h ${fgSize} /tmp/icon-fg.svg -o "${path.join(dir, 'ic_launcher_foreground.png')}"`);
  }
}

// 2. Replace default adaptive icon resources cleanly (avoid duplicate XML errors)
for (const sub of ['drawable', 'drawable-v24']) {
  for (const fname of ['ic_launcher_background.xml', 'ic_launcher_foreground.xml']) {
    const existing = path.join('android', 'app', 'src', 'main', 'res', sub, fname);
    if (fs.existsSync(existing)) fs.unlinkSync(existing);
  }
}

const bgPath = path.join('android', 'app', 'src', 'main', 'res', 'values', 'ic_launcher_background.xml');
fs.mkdirSync(path.dirname(bgPath), { recursive: true });
fs.writeFileSync(
  bgPath,
  '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#0f766e</color>\n</resources>\n',
  'utf8'
);

const anydpiDir = path.join('android', 'app', 'src', 'main', 'res', 'mipmap-anydpi-v26');
fs.mkdirSync(anydpiDir, { recursive: true });
const adaptiveXml = [
  '<?xml version="1.0" encoding="utf-8"?>',
  '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">',
  '    <background android:drawable="@color/ic_launcher_background"/>',
  '    <foreground android:drawable="@mipmap/ic_launcher_foreground"/>',
  '</adaptive-icon>',
  '',
].join('\n');
fs.writeFileSync(path.join(anydpiDir, 'ic_launcher.xml'), adaptiveXml, 'utf8');
fs.writeFileSync(path.join(anydpiDir, 'ic_launcher_round.xml'), adaptiveXml, 'utf8');

// 3. Inject CAMERA, RECORD_AUDIO, and POST_NOTIFICATIONS permissions in AndroidManifest.xml
const manifestPath = path.join('android', 'app', 'src', 'main', 'AndroidManifest.xml');
let manifest = fs.readFileSync(manifestPath, 'utf8');
const neededPerms = [
  '<uses-permission android:name="android.permission.CAMERA" />',
  '<uses-permission android:name="android.permission.RECORD_AUDIO" />',
  '<uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />',
  '<uses-permission android:name="android.permission.POST_NOTIFICATIONS" />',
  '<uses-feature android:name="android.hardware.camera" android:required="false" />',
].filter((p) => !manifest.includes(p));

if (neededPerms.length > 0) {
  manifest = manifest.replace('</manifest>', `    ${neededPerms.join('\n    ')}\n</manifest>`);
  fs.writeFileSync(manifestPath, manifest, 'utf8');
}

// 4. Request runtime CAMERA + RECORD_AUDIO permissions in MainActivity so scanner & voice mic work smoothly
const mainActPath = path.join('android', 'app', 'src', 'main', 'java', 'in', 'shelfguard', 'app', 'MainActivity.java');
fs.writeFileSync(
  mainActPath,
  [
    'package in.shelfguard.app;',
    '',
    'import android.Manifest;',
    'import android.content.pm.PackageManager;',
    'import android.os.Build;',
    'import android.os.Bundle;',
    'import com.getcapacitor.BridgeActivity;',
    'import java.util.ArrayList;',
    'import java.util.List;',
    '',
    'public class MainActivity extends BridgeActivity {',
    '    @Override',
    '    public void onCreate(Bundle savedInstanceState) {',
    '        super.onCreate(savedInstanceState);',
    '        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {',
    '            List<String> req = new ArrayList<>();',
    '            if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {',
    '                req.add(Manifest.permission.CAMERA);',
    '            }',
    '            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {',
    '                req.add(Manifest.permission.RECORD_AUDIO);',
    '            }',
    '            if (!req.isEmpty()) {',
    '                requestPermissions(req.toArray(new String[0]), 1001);',
    '            }',
    '        }',
    '    }',
    '}',
    '',
  ].join('\n'),
  'utf8'
);

console.log('Android Capacitor configuration complete.');
