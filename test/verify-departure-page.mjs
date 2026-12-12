// 发车台页面接线验证：用 jsdom 加载真实 site-shuttle-departure.js，
// 通过真实按钮与表单完成两次验收场景，不直接调用页面背后的动作函数。
import { JSDOM } from 'jsdom';

const FRONTEND = '/workspace/frontend';
const dom = new JSDOM(`<!doctype html><body>
  <a id="departure-back"></a>
  <p id="departure-shift"></p>
  <article id="departure-notice"></article>
  <form id="shuttle-meeting-form">
    <select id="departure-meeting-point"></select>
    <button id="publish-shuttle-meeting"></button>
  </form>
  <p id="departure-meeting-current"></p>
  <output id="departure-meeting-result"></output>
  <button id="download-meeting-display"></button>
  <form id="receive-meeting-display-end"><input id="meeting-display-end-file" type="file"></form>
  <output id="meeting-display-end-result"></output>
  <form id="departure-form"><textarea id="departure-reservations"></textarea>
    <button id="confirm-departure"></button></form>
  <output id="departure-result"></output>
  <form id="ride-prepare">
    <input id="ride-vehicle"><input id="ride-time" type="time">
    <input id="ride-seats" type="number"><button id="ride-prepare-button"></button>
  </form>
  <select id="ride-plans"></select>
  <form id="ride-confirm"><input id="ride-reservation"><button id="ride-confirm-button"></button></form>
  <button id="ride-depart"></button>
  <button id="ride-stop-waiting"></button>
  <form id="ride-connecting">
    <select id="ride-connecting-plan"></select>
    <input id="ride-connecting-code">
    <button id="ride-connecting-button" type="submit"></button>
    <button id="ride-connecting-withdraw" type="button"></button>
  </form>
  <output id="ride-connecting-result"></output>
  <output id="ride-result"></output>
  <p id="ride-code" hidden><code></code></p>
  <button id="ride-driver-issue"></button>
  <form id="ride-driver-import"><input id="ride-driver-receipt" type="file"></form>
  <output id="ride-driver-status"></output>
  <form id="ride-boarding-import"><input id="ride-boarding-receipt" type="file"></form>
  <output id="ride-boarding-status"></output>
  <ul id="departure-records"></ul>
</body>`, { url: 'http://localhost/site-shuttle-departure.html?site=' + encodeURIComponent('北岭') });
const { window } = dom;
globalThis.window = window;
for (const name of ['document', 'localStorage', 'location', 'Event', 'Option', 'File', 'Blob',
  'Node', 'CustomEvent', 'HTMLElement']) {
  globalThis[name] = window[name];
}
// 让所有模块共用同一个 localStorage（jsdom 窗口实例），避免双份存储
globalThis.localStorage = window.localStorage;
Object.defineProperty(globalThis.navigator, 'locks', { configurable: true, value: { request: (_k, a) => a() } });
window.Blob.prototype.text = function () {
  return new Promise((resolve, reject) => {
    const reader = new window.FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsText(this);
  });
};
window.URL.createObjectURL = () => 'blob:mock';
window.URL.revokeObjectURL = () => {};
globalThis.URL.createObjectURL = window.URL.createObjectURL;
globalThis.URL.revokeObjectURL = window.URL.revokeObjectURL;
const downloads = [];
window.HTMLAnchorElement.prototype.click = function () { downloads.push(this.download); };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

const noticeStore = await import(`${FRONTEND}/site-notice-store.js`);
const shuttleStore = await import(`${FRONTEND}/shuttle-store.js`);
const handoff = await import(`${FRONTEND}/shuttle-driver-handoff.js`);
const departureStore = await import(`${FRONTEND}/shuttle-departure-store.js`);
// 页面模块导入时即读取现行值守，需先启用本站指引
const SITE = '北岭';
noticeStore.setSiteNotice({
  site: SITE, version: '3.2.0', buildId: 'b'.repeat(64),
  publishedAt: '2026-12-12T08:00:00.000Z', receivedAt: '2026-12-12T08:10:00.000Z', markup: '',
});
const shift = noticeStore.siteNotice(SITE);
await import(`${FRONTEND}/site-shuttle-departure.js`);
await wait(10);

let passed = 0;
const check = (name, condition) => {
  if (!condition) throw new Error(`断言失败：${name}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
};
const $ = id => document.getElementById(id);
const submit = async form => {
  form.dispatchEvent(new window.Event('submit', { cancelable: true, bubbles: true }));
  await wait(10);
};
const click = async button => {
  button.dispatchEvent(new window.Event('click', { cancelable: true, bubbles: true }));
  await wait(10);
};
const setFile = (input, data, name = 'f.json') =>
  Object.defineProperty(input, 'files', { configurable: true, value: [new window.File([JSON.stringify(data)], name)] });
const iso = offsetMs => new Date(Date.now() + offsetMs).toISOString();

function makeReservation() {
  const record = shuttleStore.reserveShuttle(SITE, shift);
  shuttleStore.checkInReservation(SITE, record.id);
  shuttleStore.settleReservation(SITE, record.id, 'fulfilled');
  return record;
}
const reservations = [makeReservation(), makeReservation(), makeReservation()];

async function preparePlan(vehicle, time, seats) {
  $('ride-vehicle').value = vehicle;
  $('ride-time').value = time;
  $('ride-seats').value = String(seats);
  await submit($('ride-prepare'));
  const plans = departureStore.stationRidePlans(SITE);
  return plans.find(plan => plan.vehicle === vehicle && plan.time === time);
}
const original = await preparePlan('CAR-14', '09:30', 3);
const next = await preparePlan('CAR-21', '10:15', 3);

async function confirmRide(plan, reservation) {
  $('ride-plans').value = plan.id;
  $('ride-plans').dispatchEvent(new window.Event('change', { bubbles: true }));
  $('ride-reservation').value = reservation.id;
  await submit($('ride-confirm'));
  const rider = departureStore.stationRidePlans(SITE).find(item => item.id === plan.id).riders
    .find(item => item.reservationId === reservation.id);
  check(`搭乘确认签发给 ${reservation.id.slice(0, 8)}`, Boolean(rider) && $('ride-result').textContent.includes('已签发'));
  return rider;
}
$('ride-plans').value = original.id;
const confirmed = [];
for (const reservation of reservations) {
  confirmed.push(await confirmRide(original, reservation));
}
const [r1, r2, r3] = confirmed;

console.log('=== 页面守卫：无回执时结束等待按钮不可用 ===');
check('发班前结束等待按钮禁用', $('ride-stop-waiting').disabled);

console.log('=== 交班单与司机确认（经真实文件表单收回）===');
$('ride-plans').value = original.id;
$('ride-plans').dispatchEvent(new window.Event('change', { bubbles: true }));
await click($('ride-driver-issue'));
check('页面下载司机交班单', downloads.some(name => name.startsWith('driver-handoff-')));
const order = handoff.driverHandoff(original.id).order;
const ack = handoff.acceptDriverOrder(order, 'CAR-14');
setFile($('ride-driver-receipt'), ack);
await submit($('ride-driver-import'));
check('页面收回司机确认', $('ride-driver-status').textContent.includes('已收回'));

async function receiveBoarding(rider, boardedAt) {
  const receipt = { ...handoff.createBoardingReceipt(order, 'CAR-14', rider.id), boardedAt };
  setFile($('ride-boarding-receipt'), receipt);
  await submit($('ride-boarding-import'));
}
await receiveBoarding(r1, iso(-60000));
check('页面记录第一位登车回执', $('ride-boarding-status').textContent.includes('已记录'));

console.log('=== 原确认发车仍要求全员回执 ===');
await click($('ride-depart'));
check('回执未齐时页面给出明确错误', $('ride-result').textContent.includes('每名乘客'));

console.log('=== 页面上结束等待并按实际名单发车 ===');
check('至少一份回执后结束等待按钮可用', !$('ride-stop-waiting').disabled);
// 第二位在司机设备已实际登车并下载回执（此时窗口尚未结束），文件暂留司机手中
const lateSecondReceipt = { ...handoff.createBoardingReceipt(order, 'CAR-14', r2.id),
  boardedAt: iso(-10000) };
await click($('ride-stop-waiting'));
check('页面反馈实际登车与继续等待名单',
  $('ride-result').textContent.includes('已结束等待') && $('ride-result').textContent.includes(r1.id)
  && $('ride-result').textContent.includes(r2.id));
const originalDeparture = departureStore.stationDepartures(SITE).find(record => record.planId === original.id);
check('原车实际发车名单只有第一位',
  JSON.stringify(originalDeparture.reservations) === JSON.stringify([reservations[0].id]));
check('行程下拉标注等待已结束', $('ride-plans').selectedOptions[0].textContent.includes('等待已结束'));
check('已发车后结束等待按钮禁用', $('ride-stop-waiting').disabled);

console.log('=== 接续车入口的页面行为 ===');
check('窗口结束后接续办理按钮才启用', !$('ride-connecting-button').disabled);
const optionValues = [...$('ride-connecting-plan').options].map(option => option.value).filter(Boolean);
check('接续车下拉只列确有空位的其他逐人验登车',
  JSON.stringify(optionValues) === JSON.stringify([next.id]));
$('ride-connecting-plan').value = next.id;
$('ride-connecting-code').value = r2.id;
await submit($('ride-connecting'));
check('页面确认第二位用原号在接续车办妥', $('ride-connecting-result').textContent.includes('已在接续车办妥'));
check('柜台模块按原号查到接续车',
  departureStore.findRideConfirmation(SITE, r2.id).plan.vehicle === 'CAR-21');

console.log('=== 第二位迟到原车回执：先撤回接续，再经页面收回并并入原车 ===');
await click($('ride-connecting-withdraw'));
check('页面反馈接续办理已撤回', $('ride-connecting-result').textContent.includes('已撤回'));
setFile($('ride-boarding-receipt'), lateSecondReceipt);
await submit($('ride-boarding-import'));
check('页面收回迟到回执并记录', $('ride-boarding-status').textContent.includes('已记录'));
check('第二位并入原车实际发车名单',
  JSON.stringify(departureStore.stationDepartures(SITE).find(record => record.planId === original.id)
    .reservations.sort()) === JSON.stringify([reservations[0].id, reservations[1].id].sort()));

console.log('=== 第三位：窗口结束后的旧交班单回执在两个入口都被拒 ===');
$('ride-connecting-code').value = r3.id;
await submit($('ride-connecting'));
check('第三位接续办理成功', $('ride-connecting-result').textContent.includes('已在接续车办妥'));
// 模拟司机手里一份关闭后才生成的旧交班单回执：
const forgedR3 = { ...order, type: 'shuttle-boarding-receipt', boardingId: r3.id,
  boardedAt: iso(60000) };
setFile($('ride-boarding-receipt'), forgedR3);
await submit($('ride-boarding-import'));
check('接续在办时页面拒绝迟到原车回执，旅客不会被核销到另一辆车',
  $('ride-boarding-status').textContent.includes('接续车'));
check('第三位未被计入原车发车名单',
  !departureStore.stationDepartures(SITE).find(record => record.planId === original.id)
    .reservations.includes(reservations[2].id));
// 撤回接续后，关闭窗口本身仍然拒绝关闭后的旧回执
await click($('ride-connecting-withdraw'));
setFile($('ride-boarding-receipt'), forgedR3);
await submit($('ride-boarding-import'));
check('撤回接续后页面仍以等待已结束拒绝旧回执',
  $('ride-boarding-status').textContent.includes('等待已结束'));

console.log('=== 接续车完整办理并核对两辆车 ===');
// 第三位重新在接续车办妥（撤回仅用于验证关闭窗口的拒绝不依赖接续在办状态）
$('ride-connecting-code').value = r3.id;
await submit($('ride-connecting'));
check('第三位重新在接续车办妥', $('ride-connecting-result').textContent.includes('已在接续车办妥'));
$('ride-plans').value = next.id;
$('ride-plans').dispatchEvent(new window.Event('change', { bubbles: true }));
await click($('ride-driver-issue'));
const nextOrder = handoff.driverHandoff(next.id).order;
setFile($('ride-driver-receipt'), handoff.acceptDriverOrder(nextOrder, 'CAR-21'));
await submit($('ride-driver-import'));
const nextRider = departureStore.stationRidePlans(SITE).find(plan => plan.id === next.id).riders[0];
const nextReceipt = handoff.createBoardingReceipt(nextOrder, 'CAR-21', nextRider.id);
setFile($('ride-boarding-receipt'), nextReceipt);
await submit($('ride-boarding-import'));
await click($('ride-depart'));
const nextDeparture = departureStore.stationDepartures(SITE).find(record => record.planId === next.id);
check('接续车实际发车名单只有第三位',
  JSON.stringify(nextDeparture.reservations) === JSON.stringify([reservations[2].id]));
for (const [rider, vehicle] of [[r1, 'CAR-14'], [r2, 'CAR-14'], [r3, 'CAR-21']]) {
  const counter = departureStore.findRideConfirmation(SITE, rider.id);
  check(`柜台原号 ${rider.id.slice(0, 8)} 查到 ${vehicle} 且与发车台一致`,
    counter.plan.vehicle === vehicle && Boolean(counter.departure));
}
check('页面已发车次列表含两辆车',
  [...$('departure-records').querySelectorAll('li')].length === 2);

await wait(10);
console.log(`\n发车台页面全部 ${passed} 项断言通过。`);
