// 逐人验登结束等待与接续车办理的领域流程序言化验证。
// 仅模拟浏览器 localStorage / navigator.locks / crypto，不加载任何页面 DOM。
const store = new Map();
globalThis.localStorage = {
  getItem: key => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => store.set(key, String(value)),
  removeItem: key => store.delete(key),
  clear: () => store.clear(),
};
Object.defineProperty(globalThis.navigator, 'locks', {
  configurable: true,
  value: { request: (_key, action) => action() },
});

const FRONTEND = '/workspace/frontend';
const storeModule = await import(`${FRONTEND}/shuttle-store.js`);
const departure = await import(`${FRONTEND}/shuttle-departure-store.js`);
const handoff = await import(`${FRONTEND}/shuttle-driver-handoff.js`);
const notice = await import(`${FRONTEND}/site-notice-store.js`);

const SITE = '北岭';
const shift = {
  site: SITE, version: '3.2.0', buildId: 'a'.repeat(64),
  publishedAt: '2026-12-12T08:00:00.000Z', receivedAt: '2026-12-12T08:10:00.000Z',
  activatedAt: '2026-12-12T08:20:00.000Z',
};
function resetWorld() {
  store.clear();
  notice.setSiteNotice({ ...shift, markup: '' });
  return notice.siteNotice(SITE);
}

let expectedShift = resetWorld();
let passed = 0;
function check(name, condition, detail = '') {
  if (!condition) throw new Error(`断言失败：${name}${detail ? `（${detail}）` : ''}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
}

function makeReservation() {
  const record = storeModule.reserveShuttle(SITE, expectedShift);
  storeModule.checkInReservation(SITE, record.id);
  storeModule.settleReservation(SITE, record.id, 'fulfilled');
  return record;
}

function setupPlans() {
  const reservations = [makeReservation(), makeReservation(), makeReservation()];
  const original = departure.prepareRidePlan(SITE, expectedShift, 'CAR-14', '09:30', 3);
  const next = departure.prepareRidePlan(SITE, expectedShift, 'CAR-21', '10:15', 3);
  const riders = reservations.map(reservation =>
    departure.confirmRide(SITE, expectedShift, original.id, reservation.id));
  return { reservations, original, next, riders };
}

function issueAndAcknowledge(plan) {
  const order = departure.prepareDriverHandoff(SITE, expectedShift, plan.id);
  const ack = handoff.acceptDriverOrder(order, plan.vehicle);
  departure.receiveDriverHandoff(SITE, ack);
  return order;
}

function boardingReceiptAt(order, rider, boardedAt, vehicle = order.vehicle) {
  const receipt = handoff.createBoardingReceipt(order, vehicle, rider.id);
  return { ...receipt, boardedAt };
}

function actualDepartureIds(planId) {
  const record = departure.stationDepartures(SITE).find(item => item.planId === planId);
  return record ? record.reservations : [];
}

async function runOne(scenario, secondActuallyBoarded) {
  console.log(`\n=== 验收${scenario}：第二位${secondActuallyBoarded ? '已在司机设备实际登车（回执迟到）' : '确实没有登车'} ===`);
  const { reservations, original, next, riders } = setupPlans();
  const order = issueAndAcknowledge(original);
  const [r1, r2, r3] = riders;

  // 站点只收到第一位的实际登车回执
  departure.receiveBoardingReceipt(SITE, boardingReceiptAt(order, r1, '2026-12-12T09:20:00.000Z'));

  if (secondActuallyBoarded) {
    // 司机设备上第二位已实际登车并生成回执，但文件还在司机手里
    var lateSecondReceipt = boardingReceiptAt(order, r2, '2026-12-12T09:24:00.000Z');
    check('司机端仍可在结束等待前为名单内第二位生成登车回执', Boolean(lateSecondReceipt.boardingId));
  }

  // 全员回执未齐，原确认发车动作必须拒绝
  let blocked = false;
  try { departure.departPlannedRide(SITE, expectedShift, original.id); }
  catch { blocked = true; }
  check('回执未收齐时原确认发车被拒绝', blocked);

  // 值班员按下结束等待
  const closedAt = '2026-12-12T09:25:00.000Z';
  const outcome = departure.stopWaitingAndDepart(SITE, expectedShift, original.id, closedAt);
  check('结束等待按实际名单发车，只含已收回执的第一位',
    JSON.stringify(actualDepartureIds(original.id)) === JSON.stringify([reservations[0].id]));
  check('结束等待返回继续持原号办理的名单',
    outcome.waitingRiders.map(r => r.id).sort().join() === [r2.id, r3.id].sort().join());

  // 结束等待后旧交班单不能再为任何人开具有发车效力的登车回执（司机端规则）
  check('司机端记录原车登车窗口已关闭', handoff.boardingWindowClosedAt(original.id) === closedAt);
  let driverBlocked = false;
  try { handoff.createBoardingReceipt(order, order.vehicle, r3.id); }
  catch { driverBlocked = true; }
  check('结束等待后司机端拒绝用旧交班单继续出具登车回执', driverBlocked);

  if (secondActuallyBoarded) {
    // 回执还在司机手里时，发车台无法预知第二位已登车；安全红线在收回迟到回执时兜底：
    // 一旦误办接续，迟到的原车回执必须被明确拒绝，绝不能让第二位落到另一辆车。
    departure.confirmConnectingRide(SITE, expectedShift, next.id, r2.id);
    let safetyBlocked = false;
    try { departure.receiveBoardingReceipt(SITE, lateSecondReceipt); }
    catch { safetyBlocked = true; }
    check('只凭回执没到误办接续时，迟到原车回执被明确拒绝，旅客不会被核销到另一辆车', safetyBlocked);
    const counterWrong = departure.findRideConfirmation(SITE, r2.id);
    check('误办后柜台可查到接续办理痕迹，原车实际发车名单仍未错误纳入第二位',
      counterWrong.movedFromPlanId === original.id &&
      !actualDepartureIds(original.id).includes(reservations[1].id) &&
      actualDepartureIds(next.id).length === 0);

    // 正确路径：撤回接续办理后收回迟到回执，第二位并入原车（接续车尚未发车，可撤回）
    departure.withdrawConnectingRide(SITE, expectedShift, next.id, r2.id);
    departure.receiveBoardingReceipt(SITE, lateSecondReceipt);
    check('迟到回执收回后第二位并入原车实际发车名单',
      JSON.stringify(actualDepartureIds(original.id).sort()) ===
      JSON.stringify([reservations[0].id, reservations[1].id].sort()));
  }

  // 第一位：柜台与发车台一致，从 CAR-14 出发
  const counter1 = departure.findRideConfirmation(SITE, r1.id);
  check('第一位柜台查到 CAR-14 且已实际发车',
    counter1.plan.vehicle === 'CAR-14' && Boolean(counter1.departure) && counter1.boardedAt);

  // 第二位最终结果
  const counter2 = departure.findRideConfirmation(SITE, r2.id);
  if (secondActuallyBoarded) {
    check('第二位柜台查到 CAR-14 实际发车（回执迟到不改变车辆）',
      counter2.plan.vehicle === 'CAR-14' && Boolean(counter2.departure) && counter2.boardedAt);
    check('原车实际发车名单含前两位',
      JSON.stringify(actualDepartureIds(original.id).sort()) ===
      JSON.stringify([reservations[0].id, reservations[1].id].sort()));
  } else {
    check('第二位尚未登车，柜台提示原车等待已结束、应到接续车',
      counter2.plan.vehicle === 'CAR-14' && !counter2.departure && Boolean(counter2.closedAt) && !counter2.boardedAt);
  }

  // 原车仍可登车时不能提前把第三位交给接续车：结束等待前尝试（重建窗口前状态由流程保证）。
  // 这里验证结束等待后、未转接续前，第三位原车不再能登车，但接续办理前不会出现在接续车名单里。
  check('第三位尚未出现在任何车辆的实际发车名单',
    !actualDepartureIds(original.id).includes(reservations[2].id) &&
    !actualDepartureIds(next.id).includes(reservations[2].id));

  if (!secondActuallyBoarded) {
    // 第一位从 CAR-14 出发；第二位用原号在接续车办妥
    const moved = departure.confirmConnectingRide(SITE, expectedShift, next.id, r2.id);
    check('第二位可用原搭乘号在接续车办妥', moved.id === r2.id && moved.movedFromPlanId === original.id);
    const counter2b = departure.findRideConfirmation(SITE, r2.id);
    check('柜台按原号查到第二位现在归属接续车 CAR-21',
      counter2b.plan.vehicle === 'CAR-21' && counter2b.movedFromPlanId === original.id && !counter2b.departure);
    check('接续车尚未发车，第一位仍只在原车',
      actualDepartureIds(next.id).length === 0 &&
      JSON.stringify(actualDepartureIds(original.id)) === JSON.stringify([reservations[0].id]));
  }

  // 第三位到达司机处：窗口已结束，司机端无法再出原车回执（上面已验），应到接续车。
  // 先在接续车入口验证：原号能被核销到接续车。
  const moved3 = departure.confirmConnectingRide(SITE, expectedShift, next.id, r3.id);
  check('第三位可用原搭乘号在接续车办理', moved3.id === r3.id);
  const counter3 = departure.findRideConfirmation(SITE, r3.id);
  check('柜台按原号查到第三位归属接续车 CAR-21，与发车台核销一致',
    counter3.plan.vehicle === 'CAR-21' && counter3.movedFromPlanId === original.id);

  // 结束等待后到达的第三位，再拿旧交班单回执（登车时间晚于关闭）到发车台也必须被拒
  let lateRejected = false;
  try {
    departure.receiveBoardingReceipt(
      SITE, boardingReceiptAt(order, r3, '2026-12-12T09:30:00.000Z'));
  } catch { lateRejected = true; }
  check('第三位窗口结束后的旧交班单回执在发车台被拒，不能产生原车发车效力', lateRejected);
  check('第三位未被错误计入原车发车名单',
    !actualDepartureIds(original.id).includes(reservations[2].id));

  // 接续车完整办理：发交班单、逐人回执、确认发车
  const nextOrder = issueAndAcknowledge(next);
  const nextRiders = departure.stationRidePlans(SITE).find(plan => plan.id === next.id).riders;
  for (const rider of nextRiders) {
    departure.receiveBoardingReceipt(SITE, boardingReceiptAt(nextOrder, rider, '2026-12-12T10:10:00.000Z'));
  }
  departure.departPlannedRide(SITE, expectedShift, next.id);
  check('接续车按其实际名单发车', actualDepartureIds(next.id).length === nextRiders.length);

  // 最终核对两辆车实际发车人员与柜台原号
  const originalFinal = actualDepartureIds(original.id);
  const nextFinal = actualDepartureIds(next.id);
  if (secondActuallyBoarded) {
    check('验收二最终：CAR-14 含前两位，CAR-21 仅含第三位',
      JSON.stringify(originalFinal.sort()) === JSON.stringify([reservations[0].id, reservations[1].id].sort()) &&
      JSON.stringify(nextFinal) === JSON.stringify([reservations[2].id]));
  } else {
    check('验收一最终：CAR-14 仅含第一位，CAR-21 含第二、三位',
      JSON.stringify(originalFinal) === JSON.stringify([reservations[0].id]) &&
      JSON.stringify(nextFinal.sort()) === JSON.stringify([reservations[1].id, reservations[2].id].sort()));
  }
  for (const rider of [r1, r2, r3]) {
    const counter = departure.findRideConfirmation(SITE, rider.id);
    const inOriginal = originalFinal.includes(counter.rider.reservationId);
    const inNext = nextFinal.includes(counter.rider.reservationId);
    const expectedVehicle = rider === r1 || (secondActuallyBoarded && rider === r2) ? 'CAR-14' : 'CAR-21';
    check(`柜台原号 ${rider.id.slice(0, 8)} 查到的车辆 ${counter.plan.vehicle} 与实际核销车次一致`,
      counter.plan.vehicle === expectedVehicle &&
      ((expectedVehicle === 'CAR-14' && inOriginal && !inNext) ||
       (expectedVehicle === 'CAR-21' && inNext && !inOriginal)));
  }
}

async function runFullReceiptFlow() {
  console.log('\n=== 已收到全部原车回执的车次继续沿原动作发车 ===');
  const { original, riders, reservations } = setupPlans();
  const order = issueAndAcknowledge(original);
  riders.forEach((rider, index) => {
    departure.receiveBoardingReceipt(SITE, boardingReceiptAt(order, rider, `2026-12-12T09:2${index}:00.000Z`));
  });
  let stopBlocked = false;
  // 全员回执齐全时直接沿原动作发车
  departure.departPlannedRide(SITE, expectedShift, original.id);
  check('全员回执齐全时原确认发车成功',
    JSON.stringify(actualDepartureIds(original.id).sort()) ===
    JSON.stringify(reservations.map(r => r.id).sort()));
  check('全员发车后登车窗口不被标记为结束等待', !handoff.boardingWindowClosedAt(original.id));
  return stopBlocked;
}

async function runGuardChecks() {
  console.log('\n=== 守卫规则 ===');
  const { original, next, riders } = setupPlans();
  // 未发交班单不能结束等待
  let noOrder = false;
  try { departure.stopWaitingAndDepart(SITE, expectedShift, original.id); } catch { noOrder = true; }
  check('未发司机交班单时结束等待被拒', noOrder);
  issueAndAcknowledge(original);
  // 没有任何登车回执不能结束等待
  let noBoarding = false;
  try { departure.stopWaitingAndDepart(SITE, expectedShift, original.id); } catch { noBoarding = true; }
  check('没有任何登车回执时结束等待被拒', noBoarding);
  // 原车未结束等待时不能提前转接续车
  let earlyDivert = false;
  try { departure.confirmConnectingRide(SITE, expectedShift, next.id, riders[2].id); }
  catch { earlyDivert = true; }
  check('原车仍可登车时接续车入口拒绝提前接人', earlyDivert);
  // 普通（无座位数）行程不允许结束等待
  const plain = departure.prepareRidePlan(SITE, expectedShift, 'CAR-31', '11:00');
  let plainBlocked = false;
  try { departure.stopWaitingAndDepart(SITE, expectedShift, plain.id); } catch { plainBlocked = true; }
  check('普通交班行程没有结束等待能力', plainBlocked);
  // 接续车满座拒绝
  const tiny = departure.prepareRidePlan(SITE, expectedShift, 'CAR-32', '11:30', 0 + 1);
  const reservation = makeReservation();
  departure.confirmRide(SITE, expectedShift, tiny.id, reservation.id);
  const order = issueAndAcknowledge(original);
  departure.receiveBoardingReceipt(SITE, boardingReceiptAt(order, riders[0], '2026-12-12T09:21:00.000Z'));
  departure.stopWaitingAndDepart(SITE, expectedShift, original.id, '2026-12-12T09:25:00.000Z');
  let full = false;
  try { departure.confirmConnectingRide(SITE, expectedShift, tiny.id, riders[2].id); } catch { full = true; }
  check('接续车满座时拒绝转入', full);
}

await runOne('一', false);
expectedShift = resetWorld();
await runOne('二', true);
expectedShift = resetWorld();
await runFullReceiptFlow();
expectedShift = resetWorld();
await runGuardChecks();
console.log(`\n全部 ${passed} 项断言通过。`);
