// Calls getUserMedia in the app's WebView (over the DevTools socket debug builds expose), taps
// "While using the app" on Android's mic dialog, and fails unless the page gets an audio track.
import { execSync } from 'node:child_process';

const pkg = process.argv[2];
const adb = (args) => execSync(`adb ${args}`, { encoding: 'utf8' }).trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const pid = adb(`shell pidof ${pkg}`);
adb(`forward tcp:9222 localabstract:webview_devtools_remote_${pid}`);
const pages = await (await fetch('http://127.0.0.1:9222/json')).json();
const page = pages.find((p) => p.type === 'page');
if (!page) throw new Error('no WebView page: ' + JSON.stringify(pages));
console.log('page:', page.url);

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let id = 0;
const waiting = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); waiting.get(m.id)?.(m); };
const evaluate = (expression) => new Promise((resolve) => {
  waiting.set(++id, (m) => resolve(m.result?.result?.value ?? JSON.stringify(m)));
  ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true } }));
});

const result = evaluate(`navigator.mediaDevices.getUserMedia({ audio: true })
  .then((s) => 'ok: ' + s.getAudioTracks().length + ' audio track(s)', (e) => 'error: ' + e.name + ' ' + e.message)`);

// Answer Android's permission dialog like a person would
let tapped = false;
for (let i = 0; i < 15 && !tapped; i++) {
  await sleep(1000);
  adb('shell uiautomator dump /sdcard/ui.xml');
  const ui = adb('shell cat /sdcard/ui.xml');
  const m = ui.match(/text="(While using the app|Only this time|Allow)"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
  if (m) {
    const [x, y] = [(+m[2] + +m[4]) >> 1, (+m[3] + +m[5]) >> 1];
    console.log(`tapping "${m[1]}" at ${x},${y}`);
    adb(`shell input tap ${x} ${y}`);
    tapped = true;
  }
}
if (!tapped) console.log('no permission dialog seen (already granted?)');

const value = await Promise.race([result, sleep(20000).then(() => 'timeout')]);
console.log('getUserMedia:', value);
ws.close();
if (!String(value).startsWith('ok')) process.exit(1);
