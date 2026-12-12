// 司机交班页弱网与窗口关闭行为：用 jsdom 加载真实页面模块，不启动浏览器。
import { JSDOM } from 'jsdom';
import { randomUUID } from 'node:crypto';

const FRONTEND = '/workspace/frontend';
const dom = new JSDOM(`<!doctype html><body>
  <form id="driver-accept">
    <input id="driver-order" type="file">
    <input id="driver-vehicle">
    <input id="driver-delay" type="number">
    <button type="submit"></button>
  </form>
  <form id="driver-board" hidden>
    <select id="driver-boarding-code"></select>
    <button type="submit" disabled></button>
  </form>
  <ul id="driver-riders"></ul>
  <p id="driver-handoff-state"></p>
  <output id="driver-result"></output>
</body>`, { url: 'http://localhost/shuttle-driver.html?delay=900' });
const { window } = dom;

globalThis.document = window.document;
globalThis.localStorage = window.localStorage;
globalThis.location = window.location;
globalThis.Event = window.Event;
globalThis.Option = window.Option;
globalThis.File = window.File;
globalThis.Blob = window.Blob;
window.Blob.prototype.text = function () {
  return new Promise((resolve, reject) => {
    const reader = new window.FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsText(this);
  });
};
Object.defineProperty(globalThis.navigator, 'locks', { configurable: true, value: { request: (_k, a) => a() } });
const createdUrls = [];
window.URL.createObjectURL = blob => { const url = `blob:mock/${createdUrls.length}`; createdUrls.push(blob); return url; };
window.URL.revokeObjectURL = () => {};
globalThis.URL.createObjectURL = window.URL.createObjectURL;
globalThis.URL.revokeObjectURL = window.URL.revokeObjectURL;

const downloads = [];
window.HTMLAnchorElement.prototype.click = function () { downloads.push(this.download); };

const handoff = await import(`${FRONTEND}/shuttle-driver-handoff.js`);
const driverPage = await import(`${FRONTEND}/shuttle-driver.js`);

let passed = 0;
const check = (name, condition) => {
  if (!condition) throw new Error(`断言失败：${name}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
};
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

const $ = selector => document.querySelector(selector);
const orderInput = $('#driver-order');
const vehicleInput = $('#driver-vehicle');
const acceptForm = $('#driver-accept');
const boardForm = $('#driver-board');
const boardButton = boardForm.querySelector('button');
const boardingSelect = $('#driver-boarding-code');
const result = $('#driver-result');
const state = $('#driver-handoff-state');

// 造一份本站司机交班单（逐人验登，3 席 3 人）
const plan = {
  id: randomUUID(),
  shift: { site: '北岭', activatedAt: new Date().toISOString() },
  vehicle: 'CAR-14', time: '09:30', seats: 3,
  riders: [{ id: randomUUID() }, { id: randomUUID() }, { id: randomUUID() }],
};
const order = handoff.issueDriverOrder(plan, undefined);
const orderFile = new window.File([JSON.stringify(order)], 'driver-handoff.json', { type: 'application/json' });
Object.defineProperty(orderInput, 'files', { configurable: true, value: [orderFile] });
vehicleInput.value = 'CAR-14';

console.log('=== 弱网：交班确认挂起 900ms ===');
acceptForm.dispatchEvent(new window.Event('submit', { cancelable: true, bubbles: true }));
check('提交后立即看到已进入办理的反馈', result.textContent.includes('已进入办理'));
check('挂起期间没有任何下载', downloads.length === 0);
check('办理期间按钮禁用，重复提交不会重入', acceptForm.querySelector('button').disabled);
// 再次提交应被 pending 拦截
acceptForm.dispatchEvent(new window.Event('submit', { cancelable: true, bubbles: true }));
await wait(100);
check('挂起期间仍无下载（只提交了一次有效请求）', downloads.length === 0);
await wait(900);
check('页面恢复后自动下载司机确认', downloads.some(name => name.startsWith('driver-ack-')));
check('无须重选文件：原文件仍在表单中', orderInput.files[0] === orderFile);
check('无须重填车辆：车辆代号保留', vehicleInput.value === 'CAR-14');
check('逐人验登表单显示', !boardForm.hidden);
check('司机页提示原车仍可登车', state.textContent.includes('仍可登车'));
const ackDownloads = downloads.length;

console.log('=== 正常登记第一位实际登车 ===');
boardingSelect.value = plan.riders[0].id;
boardForm.dispatchEvent(new window.Event('submit', { cancelable: true, bubbles: true }));
check('登车请求也立即有进入办理反馈', result.textContent.includes('已进入办理'));
await wait(1050);
check('恢复后下载登车回执', downloads.some(name => name.includes('shuttle-boarding-')) && downloads.length === ackDownloads + 1);

console.log('=== 站点结束等待后，司机页不能凭记忆中的旧输入再发原车凭据 ===');
const closedAt = new Date().toISOString();
handoff.closeBoardingWindow(plan.id, closedAt);
// 用同一份原件、同一车辆重新确认交班（模拟页面恢复/重开）
acceptForm.dispatchEvent(new window.Event('submit', { cancelable: true, bubbles: true }));
await wait(1050);
check('恢复后的司机页明确显示原车登车等待已结束',
  state.textContent.includes('等待已') && state.textContent.includes('结束'));
check('原件与车辆输入仍保留', orderInput.files[0] === orderFile && vehicleInput.value === 'CAR-14');
const beforeRefused = downloads.length;
boardingSelect.value = plan.riders[2].id;
boardForm.dispatchEvent(new window.Event('submit', { cancelable: true, bubbles: true }));
await wait(1050);
check('结束等待后拒绝出具有发车效力的登车回执', result.textContent.includes('不能再下载'));
check('拒绝时没有任何新下载', downloads.length === beforeRefused);
check('登车按钮状态恢复可交互但业务拒绝，页面未卡死', !boardButton.disabled);

console.log('=== 领域层同样拒绝（防绕过页面） ===');
let domainBlocked = false;
try { handoff.createBoardingReceipt(order, 'CAR-14', plan.riders[2].id); } catch { domainBlocked = true; }
check('领域模块直接调用也拒绝窗口结束后的回执', domainBlocked);

// 迟到但发生在关闭时刻之前的回执由发车台收回（窗口结束后页面无法再下载新回执），
// 该路径在 verify-boarding-flow.mjs 的验收二中覆盖。
console.log(`\n司机页全部 ${passed} 项断言通过。`);
